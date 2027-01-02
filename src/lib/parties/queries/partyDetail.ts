import { activeIdeologyReaction } from "@/lib/parties/rules/ideologyReaction";
import { hasActiveInterimChair } from "@/lib/parties/interimChair";
import { isCaretakerChairActive } from "@/lib/parties/caretakerChair";
import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { loadCampaignPriceLevel } from "@/lib/campaigns/campaignCurrency";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { ObjectId, type Db } from "mongodb";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { User } from "@/lib/db/types/user";
import {
  canUseProfileBorder,
  isPatreonActive,
  type ProfileBorderKey,
} from "@/lib/db/types/patreon";
import type { PartyData, PartyLeader, PartyMember } from "@/lib/parties/dto/partyView";
import { resolvePartyPsCap, resolvePartyTier } from "@/lib/parties/partyTier";
import { nppActionPointCap, nppActionPointRegen } from "@/lib/npp/actionPoints";
import { getPartyFrontier } from "@/lib/parties/partyFrontier";
import { findPartyBudgetForScope, getEffectivePartyBudgetSpending } from "@/lib/partyBudgetGuards";
import { getTreasuryForecast, getTreasuryReserveSummary } from "@/lib/partyTreasuryPlan";
import {
  computeBonusActions,
  computeClosenessScalar,
  DEFAULT_PARTY_INFLUENCE_MAX_BONUS,
  DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER,
} from "@/lib/turn/partyInfluenceTurn";
import {
  psInvestmentRate,
  PS_INVESTMENT_MAX_TIERS,
  NATIONAL_PASSIVE_PS_PER_TURN,
  nationalCapForCountry,
} from "@/lib/politicalStrength/strengthConstants";
import { effectivePsInvestmentBudget } from "@/lib/parties/rules/nppTreasurySpendDown";
import { getPartyHex } from "@/lib/utils/politics";
import { isDisplayedPartyPlayer } from "@/lib/parties/rules/displayedPlayers";
import {
  calculateTaxAmount,
  projectCharacterGeneration,
  projectNppGeneration,
} from "@/lib/utils/fundGeneration";
import { campaignAnchorToLocal, campaignLocalRate } from "@/lib/campaigns/campaignCurrency";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { DEFAULT_LEGACY_COUNTRY_ID } from "@/lib/constants/countries";
import { countDistinctOfficers } from "@/lib/treasury/payoutCapValues";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateRolesByPerson } from "@/lib/parties/rules/stateRoles";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { resolvePartyPurgeEnabled } from "@/lib/parties/rules/memberExpulsion";
import type { Document } from "mongodb";

const recordedAxis = (value: number | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export async function loadPartyLeaders(
  db: Db,
  leaderIds: readonly (ObjectId | null | undefined)[]
): Promise<Map<string, PartyLeader>> {
  const ids = [
    ...new Map(
      leaderIds
        .filter((id): id is ObjectId => id instanceof ObjectId)
        .map((id) => [id.toString(), id])
    ).values(),
  ];
  if (ids.length === 0) return new Map();

  const characters = await charactersCollection(db)
    .find(
      { _id: { $in: ids } },
      { projection: { _id: 1, userId: 1, sequentialId: 1, name: 1, avatarUrl: 1 } }
    )
    .toArray();
  const users = characters.length
    ? await usersCollection(db)
        .find(
          {
            _id: {
              $in: [
                ...new Map(
                  characters.map((character) => [character.userId.toString(), character.userId])
                ).values(),
              ],
            },
          },
          {
            projection: {
              _id: 1,
              isBanned: 1,
              patreonProfileBorder: 1,
              patreonHighlightColor: 1,
              patreonTier: 1,
              patreonExpiresAt: 1,
              role: 1,
              isAdmin: 1,
              discordId: 1,
              discordAvatar: 1,
            },
          }
        )
        .toArray()
    : [];
  const userById = new Map(users.map((user) => [user._id.toString(), user]));
  return new Map(
    characters
      .filter((character) => userById.get(character.userId.toString())?.isBanned !== true)
      .map((character) => {
        const user = userById.get(character.userId.toString());
        const rawBorder = (user?.patreonProfileBorder as ProfileBorderKey | undefined) ?? null;
        const tier = user?.patreonTier ?? null;
        const isActive = isPatreonActive(tier, user?.patreonExpiresAt ?? null);
        const isAdmin = user?.role === "admin" || user?.isAdmin === true;
        const borderKey =
          rawBorder && canUseProfileBorder(rawBorder, { tier, isActive, isAdmin })
            ? rawBorder
            : null;
        return [
          character._id.toString(),
          {
            id: character._id.toString(),
            sequentialId: character.sequentialId,
            name: character.name,
            avatarUrl: resolveCharacterAvatarUrl(character, user) ?? undefined,
            borderKey,
            tintColor: isActive || isAdmin ? (user?.patreonHighlightColor ?? null) : null,
          },
        ] as const;
      })
  );
}

export async function getPartyDetail(db: Db, party: PoliticalParty): Promise<PartyData> {
  const partyCountry = party.countryId ?? "US";
  // Party rosters were read as whole documents: `Character` and `NPP` both
  // carry fat policy/audit arrays that this page never renders, so a
  // few-hundred-member party decoded megabytes per view. Project the fields the
  // roster, influence math and generation estimate actually consume, and read
  // the roster, the NPP list, the game config and the turnout divisor together
  // instead of one after another.
  // Nothing below depends on the roster except the member user rows and the
  // member home states, so every other read is issued in this same batch; the
  // request then pays for two dependent round trips instead of a long chain.
  const budgetCollectionPromise = getPartyBudgetCollection();
  const [
    leaderById,
    currentTurn,
    allMembers,
    npps,
    gameConfig,
    regionCount,
    stateOrgs,
    preset,
    campaignRates,
    priceLevel,
    nationalBudget,
    nationalGdpPerCapita,
    { presence, frontier },
    purgeGateState,
  ] = await Promise.all([
    loadPartyLeaders(db, [
      party.chairId,
      party.viceChairId,
      party.treasurerId,
      ...(party.campaignerIds ?? []),
    ]),
    getCurrentTurn(db),
    charactersCollection(db)
      .find(
        { party: String(party.sequentialId), countryId: partyCountry },
        {
          projection: {
            sequentialId: 1,
            name: 1,
            homeState: 1,
            currentOffice: 1,
            partyInfluence: 1,
            userId: 1,
            donorBaseLevel: 1,
            politicalInfluence: 1,
            countryId: 1,
            "policies.economic": 1,
            "policies.social": 1,
          },
        }
      )
      .sort({ name: 1 })
      .toArray(),
    nppsCollection(db)
      .find(
        { party: String(party.sequentialId), retiredAt: null, countryId: partyCountry },
        {
          projection: {
            sequentialId: 1,
            name: 1,
            avatarUrl: 1,
            homeState: 1,
            currentOffice: 1,
            donorBaseLevel: 1,
            funds: 1,
            countryId: 1,
            "policies.economic": 1,
            "policies.social": 1,
          },
        }
      )
      .sort({ name: 1 })
      .toArray(),
    gameConfigCollection(db).findOne({ _id: "default" }),
    stateDemographicTurnoutCollection<Document>(db).countDocuments(
      partyCountry === DEFAULT_LEGACY_COUNTRY_ID
        ? {
            $or: [
              { countryId: partyCountry },
              { countryId: null },
              { countryId: { $exists: false } },
            ],
          }
        : { countryId: partyCountry }
    ),
    statePartyOrgCollection(db)
      .find(
        { countryId: partyCountry, partyId: String(party.sequentialId) },
        { projection: { stateId: 1, chairId: 1, viceChairId: 1, treasurerId: 1 } }
      )
      .toArray(),
    getGameStatePresetOrDefault(db),
    loadCampaignCurrencyRates(db),
    loadCampaignPriceLevel(db),
    budgetCollectionPromise.then((collection) =>
      findPartyBudgetForScope(collection, {
        countryId: party.countryId,
        partyId: String(party.sequentialId),
        scope: "national",
      })
    ),
    loadNationalGdpPerCapita(db, partyCountry),
    getPartyFrontier(db, partyCountry, String(party.sequentialId)),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { partyPurgeEnabled: 1 } }),
  ]);

  const leader = (id: ObjectId | null | undefined) =>
    id ? (leaderById.get(id.toString()) ?? null) : null;
  const chair = leader(party.chairId);
  const viceChair = leader(party.viceChairId);
  const treasurer = leader(party.treasurerId);
  const caretakerNpp = isCaretakerChairActive(party)
    ? npps.find((npp) => npp._id.equals(party.caretakerChair!.nppId))
    : undefined;
  const campaigners = (party.campaignerIds ?? [])
    .map((id) => leader(id))
    .filter((c): c is NonNullable<typeof c> => c !== null);

  const uniqueStates = [
    ...new Set([
      ...allMembers.map((member) => member.homeState),
      ...npps.map((npp) => npp.homeState),
    ]),
  ];
  const [memberUsers, states] = await Promise.all([
    allMembers.length > 0
      ? usersCollection(db)
          .find({ _id: { $in: allMembers.map((member) => member.userId) } })
          .project<{ _id: ObjectId; isBanned?: boolean; lastActivity?: Date; createdAt?: Date }>({
            _id: 1,
            isBanned: 1,
            lastActivity: 1,
            createdAt: 1,
          })
          .toArray()
      : Promise.resolve([]),
    uniqueStates.length > 0
      ? statesCollection(db)
          .find({ _id: { $in: uniqueStates } }, { projection: { population: 1, gdp: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const allowedMemberUserIds = new Set(
    memberUsers.filter((user) => user.isBanned !== true).map((user) => user._id.toString())
  );
  // `members` (not-banned) still feeds the party-influence pool math below;
  // only the displayed roster additionally drops players inactive for >96 turns
  // (display-only — inactivity does not change national influence math).
  const members = allMembers.filter((member) => allowedMemberUserIds.has(member.userId.toString()));

  const now = new Date();
  const activeMemberUserIds = new Set(
    memberUsers
      .filter((user) => isDisplayedPartyPlayer(user, now))
      .map((user) => user._id.toString())
  );
  const displayMembers = members.filter((member) =>
    activeMemberUserIds.has(member.userId.toString())
  );

  const stateRoles = stateRolesByPerson(stateOrgs);

  const characterMembers: PartyMember[] = displayMembers.map((member) => ({
    ...(stateRoles.has(member._id.toString())
      ? { stateRoles: stateRoles.get(member._id.toString()) }
      : {}),
    id: member._id.toString(),
    sequentialId: member.sequentialId,
    name: member.name,
    homeState: member.homeState,
    currentOffice: member.currentOffice,
    partyInfluence: member.partyInfluence ?? 0,
    economicPosition: recordedAxis(member.policies?.economic),
    socialPosition: recordedAxis(member.policies?.social),
  }));

  const nppMembers: PartyMember[] = npps.map((npp) => ({
    id: npp._id.toString(),
    sequentialId: npp.sequentialId,
    name: npp.name,
    homeState: npp.homeState,
    currentOffice: npp.currentOffice,
    isNPP: true,
    economicPosition: recordedAxis(npp.policies?.economic),
    socialPosition: recordedAxis(npp.policies?.social),
  }));

  const memberList: PartyMember[] = [...characterMembers, ...nppMembers];

  const statePopMap = new Map(states.map((state) => [state._id, state.population]));
  // Pass raw state.gdp (undefined when absent → country-average scalar 1.0,
  // matching the turn processor; do NOT coalesce to 0, which clamps to 0.9).
  const stateGdpMap = new Map(states.map((state) => [state._id, state.gdp]));

  // NPPs only generate/are taxed when the economy is enabled (mirrors
  // processNppFundGeneration); otherwise they contribute $0 to revenue.
  const nppEconomyEnabled = gameConfig?.nppEconomyEnabled !== false;

  // Income math uses the world's reset preset so historical worlds estimate in
  // their own denomination. Campaign-fund rate is LOCAL, frozen at world seed
  // (mirrors turn processors), never live forex. One rate per country-scoped party.
  const campaignRate = campaignLocalRate(partyCountry, campaignRates, preset);
  const toLocal = (anchor: number) =>
    campaignAnchorToLocal(anchor * priceLevel, partyCountry, campaignRates, preset);

  const nationalTaxRate = party.nationalTaxRate ?? 0;
  let expectedHourlyIncome = 0;
  for (const member of members) {
    const statePop = statePopMap.get(member.homeState) ?? 0;
    const totalFundRate = projectCharacterGeneration({
      population: statePop,
      donorBaseLevel: member.donorBaseLevel,
      currentOffice: member.currentOffice,
      stateGdpMillions: stateGdpMap.get(member.homeState),
      countryId: member.countryId,
      politicalInfluence: member.politicalInfluence ?? 0,
      preset,
      nationalGdpPerCapita,
    });
    expectedHourlyIncome += calculateTaxAmount(toLocal(totalFundRate), nationalTaxRate);
  }
  for (const npp of npps) {
    const statePop = statePopMap.get(npp.homeState) ?? 0;
    // Feed the diminishing curve the anchor-equivalent balance (npp.funds is
    // local), matching processNppFundGeneration, then denominate to local.
    const grossAnchor = projectNppGeneration({
      population: statePop,
      donorBaseLevel: npp.donorBaseLevel ?? 0,
      currentFundsLocal:
        campaignRate > 0 ? (npp.funds ?? 0) / (campaignRate * priceLevel) : (npp.funds ?? 0),
      nppEconomyEnabled,
    });
    expectedHourlyIncome += calculateTaxAmount(toLocal(grossAnchor), nationalTaxRate);
  }

  const poolMultiplier = Math.max(
    gameConfig?.partyInfluencePoolMultiplier ?? 0,
    DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER
  );
  const maxBonus = Math.max(
    gameConfig?.partyInfluenceMaxBonus ?? 0,
    DEFAULT_PARTY_INFLUENCE_MAX_BONUS
  );
  const totalInfluence = members.reduce((sum, member) => sum + (member.partyInfluence ?? 0), 0);
  const totalPool = poolMultiplier * members.length;
  let totalBonusActions = 0;
  if (totalInfluence > 0) {
    for (const member of members) {
      const closeness = computeClosenessScalar(
        member.policies.economic,
        member.policies.social,
        party.economicPosition,
        party.socialPosition
      );
      totalBonusActions += computeBonusActions(
        member.partyInfluence ?? 0,
        totalInfluence,
        totalPool,
        closeness,
        maxBonus
      );
    }
  }

  // Region count backing the national GOTV/suppression/registration per-state
  // estimates. Must match the turn engine's divisor: turnout docs for this
  // country, counting legacy docs without a countryId as US.
  const effectiveBudget = getEffectivePartyBudgetSpending(nationalBudget, party.treasury);
  const gotvBudgetPercent = effectiveBudget.gotvBudgetPercent;
  const gotvEstimatedSpend =
    gotvBudgetPercent > 0
      ? Math.floor(expectedHourlyIncome * (gotvBudgetPercent / 100))
      : effectiveBudget.gotvBudgetPerTurn;
  const gotvTargetCategory = effectiveBudget.gotvTargetCategory;
  const gotvTargetGroup = effectiveBudget.gotvTargetGroup;
  const suppressionBudgetPercent = effectiveBudget.suppressionBudgetPercent;
  const suppressionEstimatedSpend = Math.floor(
    expectedHourlyIncome * (suppressionBudgetPercent / 100)
  );
  const suppressionTargetCategory = effectiveBudget.suppressionTargetCategory;
  const suppressionTargetGroup = effectiveBudget.suppressionTargetGroup;
  // Voter-registration drive (player suggestion #81) — same percent-of-revenue
  // estimate shape as GOTV; a real per-turn treasury debit, so it nets out below.
  const registrationBudgetPercent = effectiveBudget.registrationBudgetPercent;
  const registrationEstimatedSpend = Math.floor(
    expectedHourlyIncome * (registrationBudgetPercent / 100)
  );
  // psInvestmentBudget is debited from treasury each turn in partyActionGeneration
  // but was previously excluded from the net income estimate shown in the UI.
  const psInvestmentBudgetNational = effectivePsInvestmentBudget({
    party,
    chairBudget: party.psInvestmentBudget ?? 0,
    treasury: party.treasury ?? 0,
    ratePerPs: psInvestmentRate(partyCountry, "national"),
    maxPsPerTurn: PS_INVESTMENT_MAX_TIERS,
  });
  // Tier-resolved effective PS cap — Major → full national cap; Minor →
  // 100 + 10×earned-regions (clamped). An explicit `politicalStrengthCap`
  // override wins. Mirrors the cap the turn engine actually enforces, so the
  // header denominator matches a Minor party's real ceiling (not the Major cap).
  const tier = resolvePartyTier(party);
  const effectivePsCap =
    party.politicalStrengthCap ??
    resolvePartyPsCap(
      tier,
      party.psCapEarnedRegions?.length ?? 0,
      nationalCapForCountry(party.countryId)
    );
  // Mirror of computePartyPsGain's spend stream: full-rate conversion bounded by
  // PS_INVESTMENT_MAX_TIERS and by the headroom below the hard cap after passive
  // (no soft-cap bands), so the previewed debit matches what the
  // turn engine will actually charge.
  let estimatedPsInvestmentDebit = 0;
  const headroomAfterPassive = Math.max(
    0,
    effectivePsCap - (party.politicalStrength ?? 0) - NATIONAL_PASSIVE_PS_PER_TURN
  );
  if (psInvestmentBudgetNational > 0 && (party.treasury ?? 0) > 0 && headroomAfterPassive > 0) {
    const ratePerPs = psInvestmentRate(partyCountry, "national");
    const availableBudget = Math.min(psInvestmentBudgetNational, party.treasury ?? 0);
    const requestedPS = availableBudget / Math.max(1, ratePerPs);
    const investment = Math.min(requestedPS, PS_INVESTMENT_MAX_TIERS, headroomAfterPassive);
    estimatedPsInvestmentDebit = investment * ratePerPs;
  }
  const netHourlyTreasuryChange =
    expectedHourlyIncome -
    gotvEstimatedSpend -
    suppressionEstimatedSpend -
    registrationEstimatedSpend -
    estimatedPsInvestmentDebit;
  const psInvestmentEstimatedSpend = estimatedPsInvestmentDebit;
  const reserveSummary = getTreasuryReserveSummary(party.treasury, effectiveBudget);
  const treasuryForecast = getTreasuryForecast(
    party.treasury,
    netHourlyTreasuryChange,
    effectiveBudget
  );

  // Growth frontier for the Join control. `null` means unrestricted: the party
  // has no presence anywhere, so anyone may join and the first joiner re-anchors
  // it. That mirrors `isInFrontier`'s fail-open branch exactly, so the client
  // does not have to re-derive the rule. Public data either way, since member
  // lists, NPP rosters and elected officials are all already visible.
  const frontierRegions = presence.size === 0 ? null : [...frontier].sort();

  return {
    id: String(party.sequentialId),
    name: party.name,
    frontierRegions,
    abbreviation: party.abbreviation,
    color: getPartyHex(String(party.sequentialId), party.color),
    discordInviteUrl: party.discordInviteUrl ?? null,
    economicPosition: party.economicPosition,
    socialPosition: party.socialPosition,
    ideologyReactionTurnsRemaining: activeIdeologyReaction(
      party.ideologyShiftBaseline,
      party,
      currentTurn
    )?.turnsRemaining,
    // The visible leaders already exclude banned holders, so the figure the
    // client shows is the one the server enforces.
    seatedOfficers: countDistinctOfficers([chair?.id, viceChair?.id, treasurer?.id]),
    chair,
    interimChair: hasActiveInterimChair(party) ? leader(party.interimChair?.characterId) : null,
    caretakerChair: caretakerNpp
      ? {
          id: caretakerNpp._id.toString(),
          sequentialId: caretakerNpp.sequentialId,
          name: caretakerNpp.name,
          avatarUrl: caretakerNpp.avatarUrl,
        }
      : null,
    viceChair,
    treasurer,
    leadershipTitles: party.leadershipTitles,
    committeeTitles: party.committeeTitles && {
      ...party.committeeTitles,
      byMember: Object.fromEntries(
        (party.committeeIds ?? []).flatMap((id) => {
          const key = id.toString();
          const title = party.committeeTitles?.byMember?.[key];
          return title ? [[key, title] as const] : [];
        })
      ),
    },
    campaigners,
    committeeIds: (party.committeeIds || []).map((id) => id.toString()),
    treasury: party.treasury ?? 0,
    nationalTaxRate,
    expectedHourlyIncome,
    gotvBudgetPercent,
    gotvEstimatedSpend,
    gotvTargetCategory,
    gotvTargetGroup,
    suppressionBudgetPercent,
    suppressionEstimatedSpend,
    suppressionTargetCategory,
    suppressionTargetGroup,
    registrationBudgetPercent,
    registrationEstimatedSpend,
    psInvestmentEstimatedSpend,
    transferReserveAmount: reserveSummary.transferReserveAmount,
    memberSupportReserveAmount: reserveSummary.memberSupportReserveAmount,
    nppRecruitmentReserveAmount: reserveSummary.nppRecruitmentReserveAmount,
    treasuryPreset: effectiveBudget.treasuryPreset,
    totalReserveTarget: reserveSummary.totalReserveTarget,
    discretionaryTreasury: reserveSummary.discretionaryTreasury,
    netHourlyTreasuryChange: treasuryForecast.netHourlyTreasuryChange,
    turnsUntilZero: treasuryForecast.turnsUntilZero,
    turnsUntilReserveFloor: treasuryForecast.turnsUntilReserveFloor,
    turnsToReachReserveFloor: treasuryForecast.turnsToReachReserveFloor,
    politicalStrength: party.politicalStrength ?? 0,
    politicalStrengthCap: party.politicalStrengthCap ?? null,
    effectivePsCap,
    nppActionPoints: party.nppActionPoints ?? nppActionPointCap("national", tier),
    nppActionPointCap: nppActionPointCap("national", tier),
    nppActionPointRegen: nppActionPointRegen("national", tier),
    psInvestmentBudget: party.psInvestmentBudget ?? 0,
    totalBonusActions,
    memberCount: memberList.length,
    isDefault: party.isDefault,
    tier,
    majorDemotionWarning: party.majorDemotionWarning ?? null,
    regimeStatus: party.regimeStatus ?? null,
    countryId: party.countryId ?? "US",
    regionCount,
    createdAt: party.createdAt.toISOString(),
    members: memberList,
    logoUrl: party.logoUrl,
    lastPurgeAtTurn: party.lastPurgeAtTurn,
    purgeCount: party.purgeCount,
    partyPurgeEnabled: resolvePartyPurgeEnabled(purgeGateState),
    currentTurn,
    membershipMode: party.membershipMode ?? "open",
    legislativeAbstention: party.legislativeAbstention === true,
    pendingJoinRequests: (party.pendingJoinRequests ?? []).map((r) => ({
      characterId: r.characterId.toString(),
      characterName: r.characterName,
      requestedAt: r.requestedAt.toISOString(),
    })),
    expelledMembers: (party.expelledMembers ?? []).map((e) => ({
      characterId: e.characterId.toString(),
      characterName: e.characterName,
      expelledAtTurn: e.expelledAtTurn,
      expelledAt: e.expelledAt instanceof Date ? e.expelledAt.toISOString() : String(e.expelledAt),
      method: e.method,
      ...(e.reason ? { reason: e.reason } : {}),
    })),
  };
}
