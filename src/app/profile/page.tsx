import { ProfileVotes } from "./ProfileVotes";
import { Suspense } from "react";
import { CountryCrisisNotice } from "@/components/crises/CountryCrisisNotice";
import { AdvisoryStrip } from "@/components/country/AdvisoryStrip";
import { buildProfileAdvisories } from "./components/profileAdvisories";
import { loadNationalGdpPerCapita } from "@/lib/campaigns/nationalGdpBasis";
import { countImplementedSuggestions } from "@/lib/suggestions/completionAnnouncement";
import { resolveCampaignPriceLevel } from "@/lib/campaigns/rules/priceLevel";
import {
  campaignLocalRate,
  loadCampaignCurrencyRates,
  loadCampaignPriceLevel,
} from "@/lib/campaigns/campaignCurrency";
import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { getLocale, getTranslations } from "next-intl/server";
import { ObjectId, type Filter } from "mongodb";
import { getDb } from "@/lib/mongodb";
import {
  CABINET_OFFICE_TYPES,
  cabinetOfficeTypeForCountry,
  resolveOfficeActionBonus,
} from "@/lib/actions/officeActionBonus";
import { getActionBreakdown } from "@/lib/actions/actionBreakdown";
import { loadCharacterRoleBonuses } from "@/lib/actions/characterRoleBonuses";
import { resolveProfilePositionLabels } from "@/lib/profilePositionLabels";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { resolveGameYear } from "@/lib/era/era";
import { fundraiseYieldLocal, makeFundsFormatter, quoteCampaignAction } from "@/lib/actions";
import { resolveStartingCountryId } from "@/lib/utils/profileDemographics";
import type { CountryId } from "@/lib/constants/countries";
import type { Character } from "@/lib/db/types/character";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import type { CongressLeader } from "@/lib/db/types/leadership";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { SupremeCourtSeat } from "@/lib/db/types/scotus";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { User } from "@/lib/db/types/user";
import { getAuthUser } from "@/lib/auth";
import { isHallOfFameCachedTop10 } from "@/lib/achievements/hallOfFame";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { gameDateAnchorFromState } from "@/lib/utils/gameDate";
import {
  calculateFullFundDistribution,
  getPopulationTier,
  DONOR_BASE_BONUS_PER_LEVEL,
} from "@/lib/utils/fundGeneration";
import {
  calculateNationalInfluenceDecay,
  calculateNationalInfluenceGain,
  calculateNetNationalInfluencePerTurn,
  calculatePoliticalInfluenceDecay,
} from "@shared/constants/formulas";
import {
  DEFAULT_PARTY_INFLUENCE_MAX_BONUS,
  DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER,
  computeClosenessScalar,
  computeLeadershipBonus,
  computeInfamyPenalty,
  computeTurnGain,
  computeBonusActions,
  loadLeadershipBonusOptions,
} from "@/lib/turn/partyInfluenceTurn";
import { PolicyDemographicsCard } from "./components/PolicyDemographicsCard";
import { CharacterStatsPanel } from "./components/CharacterStatsPanel";
import type { CompassMarker } from "@/components/PoliticalCompass";
import { ProfileAchievements } from "@/components/ProfileAchievements";
import { checkPassiveProfileAchievements } from "@/lib/achievements/triggers";
import { ProfileSocial } from "./components/ProfileSocial";
import { ProfileHeader } from "./components/ProfileHeader";
import { businessProfileView } from "@/lib/character/businessProfileView";
import { ProfileTabs } from "@/components/profile/ProfileTabs";
import { loadGeneralPosting, EMPTY_POSTING } from "@/lib/military/generalPosting";
import { getNationalDoctrine } from "@/lib/db/collections/nationalDoctrine";
import { getCharacterCommission } from "@/lib/db/collections/characterGenerals";
import { getMilitaryCommands } from "@/lib/db/collections/militaryCommands";
import { resolveGeneralEra } from "@/lib/military/currentGeneralEra";
import { PoliticalStanding } from "./components/PoliticalStanding";
import { FinancialStrip } from "./components/FinancialStrip";
import { MoneyHistoryPanel } from "./components/MoneyHistoryPanel";
import { CareerHistory } from "./components/CareerHistory";
import {
  fetchPartyHistory,
  fetchPartyNameChanges,
  buildPartyTenures,
  type PartyTenure,
} from "@/lib/parties/historyQuery";
import { ConstituencySelector } from "./components/ConstituencySelector";
import { CeoCorporationCard } from "./components/CeoCorporationCard";
import { ReplayTutorialButton } from "@/components/tutorial/ReplayTutorialButton";
import { OnboardingFlaggedCard } from "./components/OnboardingFlaggedCard";
import { isOnboardingDismissed, loadOnboardingChecklist } from "@/lib/onboarding/checklist";
import { isWithinOnboardingWindow, recordOnboardingProgress } from "@/lib/onboarding/stepStamps";
import { loadFirstDays, type FirstDaysData } from "@/lib/onboarding/firstDays";
import { FirstDaysPanel } from "./components/FirstDaysPanel";
import { partiesUrl } from "@/lib/urls";
import { onboardingRewardAmount } from "@/lib/onboarding/reward";
import { onboardingRewardLocalAmount } from "@/lib/onboarding/rules";
import { CURRENCY_SYMBOLS, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { StatAllocationBanner } from "./components/StatAllocationBanner";
import { SectionHeader } from "./components/ProfileMeters";
import {
  PROFILE_ASIDE_COLUMN_CLASS,
  PROFILE_GRID_CLASS,
  PROFILE_LINK_CLASS,
  PROFILE_MAIN_COLUMN_CLASS,
} from "./components/profileStyles";
import {
  COMPASS_PARTY_MARKER,
  COMPASS_SELF_DOT,
  COMPASS_STATE_MARKER,
} from "./components/compassColors";
import { buildCharacterHref } from "@/lib/utils/profileUrls";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getTotalPersonalLiquidWealth, getHomeCurrency } from "@/lib/currency/characterFunds";
import { getNationalNpiOrdinalRank } from "@/lib/character/nationalNpiOrdinalRank";
import { getFinancialData } from "@/lib/character/financialData";
import { unionContributionIncomePerTurn } from "@/lib/unions/unionContributionIncome";
import { ACTION_HOARDING_THRESHOLD } from "@/lib/actions/recommendationsConstants";
import { isPatreonActive, resolveVisibleProfileBorder } from "@/lib/db/types/patreon";
import { resolveMemberSince } from "@/lib/character/memberSince";
import { resolveCharacterAvatarUrl } from "@/lib/character/avatarUrl";
import { isAdditionalCharacter } from "@/lib/character/additionalCharacter";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";

const MIN_BASE_ACTIONS_PER_TURN = 4;

async function getCharacterData(firstStepsRequested: boolean) {
  const user = await getAuthUser();
  if (!user) return null;

  const db = await getDb();

  // Resolve character by activeCharacterId if set (admin multi-character), fallback to userId
  const userDoc = await usersCollection(db).findOne(
    { _id: new ObjectId(user.userId) },
    {
      projection: {
        activeCharacterType: 1,
        activeImperialCharacterId: 1,
        activeCharacterId: 1,
        patreonTier: 1,
        patreonExpiresAt: 1,
        patreonHighlightColor: 1,
        patreonSince: 1,
        patreonProfileBorder: 1,
        supporterProvider: 1,
        discordId: 1,
        discordUsername: 1,
        discordAvatar: 1,
        avatarUrl: 1,
        lastActivity: 1,
        createdAt: 1,
        role: 1,
        isAdmin: 1,
      },
    }
  );

  // Redirect to imperial profile when in imperial mode
  if (userDoc?.activeCharacterType === "imperial" && userDoc.activeImperialCharacterId) {
    const imperial = await imperialCharactersCollection(db).findOne(
      { _id: userDoc.activeImperialCharacterId, userId: new ObjectId(user.userId) },
      { projection: { sequentialId: 1 } }
    );
    if (imperial) {
      redirect(`/imperial/${imperial.sequentialId}`);
    }
  }

  const characterQuery = userDoc?.activeCharacterId
    ? { _id: userDoc.activeCharacterId, userId: new ObjectId(user.userId) }
    : { userId: new ObjectId(user.userId) };
  const character = await charactersCollection(db).findOne(characterQuery);
  if (!character) return null;

  const hasParty = Boolean(character.party && character.party !== "independent");
  const statePartyKey = `${character.homeState}_${character.party}`;

  const viewerUser = userDoc;
  const supporterActive = isPatreonActive(
    viewerUser?.patreonTier ?? null,
    viewerUser?.patreonExpiresAt ?? null
  );
  const [
    homeState,
    gameConfig,
    party,
    statePartyOrg,
    ceoCorporation,
    forexEnabled,
    gameState,
    partyHistoryEvents,
  ] = await Promise.all([
    statesCollection(db).findOne(
      { _id: character.homeState, countryId: character.countryId },
      {
        projection: {
          _id: 1,
          name: 1,
          population: 1,
          gdp: 1,
          cachedEconomicLean: 1,
          cachedSocialLean: 1,
        },
      }
    ),
    gameConfigCollection(db).findOne({ _id: "default" }),
    hasParty
      ? (async () => {
          const partySeqId = parseInt(character.party as string, 10);
          if (isNaN(partySeqId)) return null;
          const charCountry = character.countryId ?? "US";
          return politicalPartiesCollection(db).findOne(
            {
              sequentialId: partySeqId,
              countryId: charCountry,
            },
            {
              projection: {
                _id: 1,
                sequentialId: 1,
                name: 1,
                abbreviation: 1,
                color: 1,
                economicPosition: 1,
                socialPosition: 1,
                nationalTaxRate: 1,
                chairId: 1,
                viceChairId: 1,
                whipId: 1,
                leaders: 1,
                leadership: 1,
              },
            }
          );
        })()
      : Promise.resolve(null),
    hasParty
      ? statePartyOrgCollection(db).findOne(
          { _id: statePartyKey },
          { projection: { _id: 1, stateTaxRate: 1 } }
        )
      : Promise.resolve(null),
    corporationsCollection(db).findOne(
      {
        ceoId: character._id,
        ceoVacant: { $ne: true },
        imfInstitution: { $ne: true },
      },
      {
        projection: {
          name: 1,
          sequentialId: 1,
          logoUrl: 1,
          brandColor: 1,
          countryOwnerId: 1,
          isNationalized: 1,
        },
      }
    ),
    isForexEnabled(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          currentTurn: 1,
          currentYear: 1,
          startingYear: 1,
          createdAt: 1,
          singleplayerConfig: 1,
          manuallyEnabledSeats: 1,
          iteration: 1,
          nextScheduledTurn: 1,
          turnsPerDay: 1,
        },
      }
    ),
    fetchPartyHistory(db, character._id),
  ]);

  // Record first-completion times for every onboarding step (whether or not
  // the card is shown), after the response so the page never waits on it.
  // No-op once a character is past its onboarding window.
  after(() => recordOnboardingProgress(db, character));

  const firstDaysPromise: Promise<FirstDaysData | null> = loadFirstDays(
    db,
    character,
    new Date(),
    firstStepsRequested ? "requested" : "automatic"
  ).catch(() => null);

  // New-player onboarding checklist: derive step completion only while the
  // card is actually shown (not dismissed, reward not yet claimed).
  type OnboardingChecklistView = {
    steps: Array<{
      id: string;
      title: string;
      body: string;
      link: string;
      done: boolean;
      optional?: boolean;
    }>;
    completedCount: number;
    total: number;
    rewardAmount: number;
    rewardSymbol: string;
  };
  const onboardingChecklistPromise = (async (): Promise<OnboardingChecklistView | null> => {
    if (isOnboardingDismissed(character) || character.onboarding?.rewardGrantedAt !== undefined) {
      return null;
    }
    const checklist = await loadOnboardingChecklist(db, character);
    const homeCurrency = getHomeCurrency(character, gameState?.preset);
    const anchorCountry = getCountryIdForCurrency(homeCurrency);
    const rateDoc = forexEnabled
      ? await exchangeRatesCollection(db).findOne({ _id: anchorCountry })
      : null;
    return {
      steps: checklist.steps,
      completedCount: checklist.completedCount,
      total: checklist.total,
      rewardAmount: onboardingRewardLocalAmount(
        Math.round(
          onboardingRewardAmount(gameConfig?.startingFunds) *
            resolveCampaignPriceLevel(gameConfig?.campaignEraPriceLevelEnabled, gameState?.preset)
        ),
        forexEnabled,
        homeCurrency,
        rateDoc?.rate,
        gameState?.preset
      ),
      rewardSymbol: forexEnabled ? CURRENCY_SYMBOLS[homeCurrency] : "₳",
    };
  })();

  const statePopulation = homeState?.population ?? 0;
  const stateTaxRate = statePartyOrg?.stateTaxRate ?? 0;
  const nationalTaxRate = party?.nationalTaxRate ?? 0;
  // GDP-baseline era for income math: the world's reset preset, so
  // historical worlds project in their own denomination (issue #798).
  const nationalGdpPerCapitaPromise: Promise<number | undefined> =
    homeState?.gdp === undefined
      ? Promise.resolve(undefined)
      : loadNationalGdpPerCapita(db, character.countryId ?? "US");
  const fundDistributionPromise = nationalGdpPerCapitaPromise.then((nationalGdpPerCapita) =>
    calculateFullFundDistribution(
      statePopulation,
      character.donorBaseLevel,
      character.currentOffice,
      stateTaxRate,
      nationalTaxRate,
      homeState?.gdp,
      character.countryId,
      character.politicalInfluence ?? 0,
      gameState?.preset,
      resolveCampaignPriceLevel(gameConfig?.campaignEraPriceLevelEnabled, gameState?.preset),
      nationalGdpPerCapita
    )
  );

  // Determine character's country for country-specific NPI rankings
  const charCountryId = character.countryId;

  const npiCountryMatch: Filter<Character> = { countryId: charCountryId ?? "US" };

  const topPromise = Promise.all([
    charactersCollection(db)
      .find({ isBanned: { $ne: true }, ...npiCountryMatch })
      .sort({ nationalInfluence: -1 })
      .limit(1)
      .project({ nationalInfluence: 1 })
      .toArray(),
    charactersCollection(db)
      .find({ isBanned: { $ne: true } })
      .sort({ donorBaseLevel: -1 })
      .limit(1)
      .project({ donorBaseLevel: 1 })
      .toArray(),
  ]);

  // Resolve party names for career history display using compound "countryId:seqId" keys
  // so the same sequentialId in different countries maps to the right name.
  const careerPartyIds = [
    ...new Set((character.careerHistory ?? []).map((e) => e.party).filter((p): p is string => !!p)),
  ];
  // Conflict-path reads are independent of one another — one round, with the
  // posting load gated on the commission (an uncommissioned character has no
  // order of battle).
  const conflictExtrasPromise = (async () => {
    const [doctrine, commission, generalEra, commands] = await Promise.all([
      getNationalDoctrine(db, charCountryId ?? "US"),
      getCharacterCommission(db, character._id.toString()),
      resolveGeneralEra(db),
      getMilitaryCommands(db, charCountryId ?? "US"),
    ]);
    return {
      doctrineAdopted: doctrine.adopted,
      // Retain former service for the read-only military profile.
      general: commission.general,
      militaryService: {
        commissioned: commission.commissioned,
        commissionedTurn: commission.commissionedTurn,
        dismissedTurn: commission.dismissedTurn,
      },
      generalPosting: commission.commissioned
        ? await loadGeneralPosting(db, character._id.toString(), charCountryId ?? "US")
        : EMPTY_POSTING,
      generalEra,
      isCommandingGeneral: commands.some((c) => c.commandingGeneralId === character._id.toString()),
    };
  })();

  const partyNames: Record<string, string> = {};
  const careerPartiesPromise = (async () => {
    const numericIds = careerPartyIds.map(Number).filter((n) => !isNaN(n));
    if (numericIds.length === 0) return [];
    return politicalPartiesCollection(db)
      .find({ sequentialId: { $in: numericIds } })
      .project({ sequentialId: 1, name: 1, countryId: 1 })
      .toArray();
  })();
  const partyNameChangesPromise = fetchPartyNameChanges(db, partyHistoryEvents);
  const nationalNpiOrdinalRankPromise = getNationalNpiOrdinalRank(db, character);

  const [careerParties, partyNameChanges] = await Promise.all([
    careerPartiesPromise,
    partyNameChangesPromise,
  ]);
  for (const p of careerParties) {
    partyNames[`${p.countryId}:${p.sequentialId}`] = p.name;
  }

  // Extend partyNames with any old/new party ids referenced by membership
  // events but not seen in careerHistory.
  for (const ev of partyHistoryEvents) {
    if (ev.oldPartyId && ev.oldPartyCountryId && ev.oldPartyName) {
      partyNames[`${ev.oldPartyCountryId}:${ev.oldPartyId}`] = ev.oldPartyName;
    }
    if (ev.newPartyId && ev.newPartyCountryId && ev.newPartyName) {
      partyNames[`${ev.newPartyCountryId}:${ev.newPartyId}`] = ev.newPartyName;
    }
  }
  const partyHistory: PartyTenure[] = buildPartyTenures(
    partyHistoryEvents,
    {
      partyId: character.party ?? "independent",
      partyCountryId: character.countryId,
      partyName: party?.name ?? null,
      joinedAt: character.partyJoinedAt ?? null,
      fallbackDate: new Date(),
    },
    partyNameChanges
  );

  const [
    firstDays,
    onboardingChecklist,
    fundDistribution,
    nationalGdpPerCapita,
    [topNPI, topDonor],
    nationalNpiOrdinalRank,
    conflictExtras,
  ] = await Promise.all([
    firstDaysPromise,
    onboardingChecklistPromise,
    fundDistributionPromise,
    nationalGdpPerCapitaPromise,
    topPromise,
    nationalNpiOrdinalRankPromise,
    conflictExtrasPromise,
  ]);
  const maxNPI = Math.max(1, topNPI[0]?.nationalInfluence ?? 1);
  const maxDonorLevel = Math.max(1, topDonor[0]?.donorBaseLevel ?? 1);

  return {
    character,
    homeState,
    party,
    hasParty,
    user: { username: user.username, isAdmin: user.isAdmin, isModerator: user.isModerator },
    fundDistribution,
    stateTaxRate,
    nationalTaxRate,
    statePopulation,
    gameConfig,
    maxNPI,
    maxDonorLevel,
    discordId: viewerUser?.discordId ?? null,
    discordUsername: viewerUser?.discordUsername ?? null,
    discordAvatar: viewerUser?.discordAvatar ?? null,
    portraitUrl: resolveCharacterAvatarUrl(character, viewerUser),
    lastActivity: viewerUser?.lastActivity ?? null,
    membership: resolveMemberSince({
      accountCreatedAt: userDoc?.createdAt,
      profileCreatedAt: character.createdAt,
      historyStartedAt: gameState?.singleplayerConfig ? null : gameState?.createdAt,
      additionalCharacter: await isAdditionalCharacter(db, character),
    }),
    // Gate on active status exactly as the public profile does, or the owner
    // keeps badges and colors after the pledge lapses that others cannot see.
    patreonHighlightColor: supporterActive ? (viewerUser?.patreonHighlightColor ?? null) : null,
    patreonTier: supporterActive ? (viewerUser?.patreonTier ?? null) : null,
    patreonExpiresAt: supporterActive ? (viewerUser?.patreonExpiresAt ?? null) : null,
    patreonSince: supporterActive ? (viewerUser?.patreonSince ?? null) : null,
    patreonProfileBorder: resolveVisibleProfileBorder(viewerUser?.patreonProfileBorder, {
      tier: viewerUser?.patreonTier ?? null,
      isActive: supporterActive,
      isAdmin: Boolean(viewerUser?.role === "admin" || viewerUser?.isAdmin),
    }),
    supporterProvider: supporterActive ? (viewerUser?.supporterProvider ?? null) : null,
    countrySlug: charCountryId?.toLowerCase() ?? "us",
    partyNames,
    partyHistory,
    ceoCorporation,
    forexEnabled,
    nationalGdpPerCapita,
    onboardingChecklist,
    firstDays,
    nationalNpiOrdinalRank,
    ...conflictExtras,
    gameDateAnchor: gameState ? gameDateAnchorFromState(gameState) : undefined,
    preset: gameState?.preset,
    gameYear: gameState ? resolveGameYear(gameState) : null,
    enabledCabinetSeats: gameState?.manuallyEnabledSeats,
    iteration: gameState?.iteration ?? null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────

export default async function ProfilePage({
  searchParams,
}: {
  searchParams?: Promise<{ firstSteps?: string | string[] }>;
} = {}) {
  const [t, locale, query] = await Promise.all([
    getTranslations("profile"),
    getLocale(),
    searchParams,
  ]);
  const data = await getCharacterData(query?.firstSteps === "1");
  if (!data) {
    // `getCharacterData` returns null for both "not authenticated" and
    // "authenticated but no character". Disambiguate so an authenticated
    // user (e.g. an admin who just ran a Game Reset) doesn't bounce back
    // to /login in a loop.
    const user = await getAuthUser();
    if (!user) redirect("/login");
    redirect("/create-character");
  }

  const db = await getDb();
  const character = data.character;
  const charCountry = character.countryId ?? "US";
  const hasPartyAndDoc = data.hasParty && data.party != null;
  const needsElectedSeat = Boolean(
    character.currentOffice && CABINET_OFFICE_TYPES.has(character.currentOffice.type)
  );
  const [
    financialData,
    unionContribution,
    campaignRates,
    campaignPriceLevel,
    chairBankRow,
    cabinetSeats,
    congressLeadershipRows,
    justiceSeat,
    electedSeat,
    leadershipBonusOptions,
    partyPoolAgg,
  ] = await Promise.all([
    getFinancialData(character._id),
    unionContributionIncomePerTurn(db, character._id),
    loadCampaignCurrencyRates(db),
    loadCampaignPriceLevel(db),
    centralBanksCollection(db).findOne(
      { chairCharacterId: character._id },
      { projection: { _id: 1 } }
    ),
    getCabinetMembersCollection(db)
      .find(
        { characterId: character._id },
        { projection: { countryId: 1, positionId: 1, acting: 1 } }
      )
      .toArray(),
    congressLeadersCollection(db)
      .find({ characterId: character._id }, { projection: { role: 1 } })
      .toArray(),
    supremeCourtSeatsCollection(db).findOne(
      { justiceCharacterId: character._id },
      { projection: { _id: 1 } }
    ),
    needsElectedSeat
      ? electedOfficialsCollection(db).findOne(
          { characterId: character._id },
          {
            projection: {
              officeType: 1,
              state: 1,
              seatsHeld: 1,
              senateClass: 1,
              constituency: 1,
              constituencyId: 1,
            },
          }
        )
      : Promise.resolve(null),
    hasPartyAndDoc ? loadLeadershipBonusOptions(db, character._id) : Promise.resolve(undefined),
    hasPartyAndDoc
      ? charactersCollection(db)
          .aggregate<{ totalInfluence: number; memberCount: number }>([
            {
              $match: {
                party: character.party,
                countryId: charCountry,
                isBanned: { $ne: true },
              },
            },
            {
              $group: {
                _id: null,
                totalInfluence: { $sum: "$partyInfluence" },
                memberCount: { $sum: 1 },
              },
            },
          ])
          .toArray()
      : Promise.resolve([]),
  ]);
  const {
    corporation,
    bondIncomePerTurn,
    dividendIncomePerTurn,
    dividendsReceived,
    fxRatesRecord,
  } = financialData;

  const {
    homeState,
    party,
    hasParty,
    user,
    fundDistribution,
    statePopulation,
    gameConfig,
    maxNPI,
    maxDonorLevel,
    discordId,
    discordUsername,
    discordAvatar,
    portraitUrl,
    lastActivity,
    patreonHighlightColor,
    patreonTier,
    patreonExpiresAt,
    patreonSince,
    patreonProfileBorder,
    supporterProvider,
    countrySlug,
    partyNames,
    partyHistory,
    ceoCorporation,
    forexEnabled,
    nationalGdpPerCapita,
    onboardingChecklist,
    firstDays,
    nationalNpiOrdinalRank,
    gameDateAnchor,
    preset,
    gameYear,
    enabledCabinetSeats,
    doctrineAdopted,
    general,
    militaryService,
    generalEra,
    generalPosting,
    isCommandingGeneral,
    iteration,
  } = data;

  const econ = character.policies.economic ?? 0;
  const social = character.policies.social ?? 0;

  // The compass stays neutral: the party colour already appears once, in the
  // header swatch. A supporter's chosen highlight still marks their own dot.
  const compassMarkers: CompassMarker[] = [];
  if (hasParty && party?.economicPosition !== undefined && party?.socialPosition !== undefined) {
    compassMarkers.push({
      economic: party.economicPosition,
      social: party.socialPosition,
      label: t("positions.markerParty"),
      kind: "party",
      color: COMPASS_PARTY_MARKER,
    });
  }
  if (homeState?.cachedEconomicLean !== undefined && homeState?.cachedSocialLean !== undefined) {
    compassMarkers.push({
      economic: homeState.cachedEconomicLean,
      social: homeState.cachedSocialLean,
      label: t("positions.markerState"),
      kind: "state",
      color: COMPASS_STATE_MARKER,
    });
  }

  const influence = character.politicalInfluence ?? 0;
  const nationalInfluence = character.nationalInfluence ?? 0;
  const influenceDecay = calculatePoliticalInfluenceDecay(
    influence,
    character.politicalInfluenceDecayMultiplier ?? 1
  ).toFixed(2);
  const favorability = character.favorability ?? 50;
  const infamy = character.infamy ?? 0;
  const infamyPenalty = infamy > 20 ? ((infamy - 20) * 0.05).toFixed(2) : null;

  const baseActionsPerTurn = Math.max(
    gameConfig?.baseActionsPerTurn ?? 0,
    MIN_BASE_ACTIONS_PER_TURN
  );
  const cabinetSeat = cabinetSeats[0] ?? null;
  const officeActionBonus = resolveOfficeActionBonus({
    currentOfficeType: character.currentOffice?.type,
    electedSeatOfficeType: electedSeat?.officeType,
    isCabinetMember: cabinetSeat != null,
    cabinetOfficeType: cabinetSeat
      ? cabinetOfficeTypeForCountry((cabinetSeat.countryId ?? character.countryId) as CountryId)
      : undefined,
    officeActionBonus: gameConfig?.officeActionBonus,
    countryId: (character.countryId ?? "US") as CountryId,
  });
  const chairActionBonus = chairBankRow ? (gameConfig?.chairActionBonus ?? 3) : 0;
  const roleBonuses = await loadCharacterRoleBonuses(db, {
    character,
    congressLeadershipRoles: congressLeadershipRows.map((row) => row.role),
    isSeatedJustice: justiceSeat != null,
    isCentralBankChair: chairBankRow != null,
    cabinetSeats,
  });
  const nationalGainPerTurn = calculateNetNationalInfluencePerTurn(
    character.nationalInfluence ?? 0,
    influence,
    roleBonuses.positionNiBonus
  ).toFixed(2);
  const nationalBreakdown = {
    fromStateInfluence: calculateNationalInfluenceGain(influence),
    fromPosition: roleBonuses.positionNiBonus,
    decay: calculateNationalInfluenceDecay(character.nationalInfluence ?? 0),
  };

  const profileBaseOffice =
    character.currentOffice && CABINET_OFFICE_TYPES.has(character.currentOffice.type)
      ? electedSeat
        ? {
            type: electedSeat.officeType,
            state: electedSeat.state ?? character.homeState,
            seatsHeld: electedSeat.seatsHeld,
            senateClass: electedSeat.senateClass,
            constituency: electedSeat.constituency,
            constituencyId: electedSeat.constituencyId,
          }
        : null
      : character.currentOffice;
  const profileOfficeLabels = resolveProfilePositionLabels({
    baseOfficeLabel: getOfficeLabel(profileBaseOffice, character.countryId),
    hasBaseOffice: profileBaseOffice != null,
    congressLeadershipRoles: congressLeadershipRows.map((row) => row.role),
    cabinetPositions: cabinetSeats.map((seat) => ({
      countryId: seat.countryId,
      positionId: seat.positionId,
      acting: seat.acting === true,
    })),
    gameYear,
    enabledCabinetSeats,
  });
  // Chamber leadership and the Court are positions too; the itemised
  // breakdown below lists them separately.
  const positionActionBonus =
    officeActionBonus + roleBonuses.leadershipActionBonus + roleBonuses.justiceActionBonus;
  const totalActionsPerTurn = baseActionsPerTurn + positionActionBonus + chairActionBonus;
  const actionHoarding = character.actions > ACTION_HOARDING_THRESHOLD;

  const profileCampaignRate = campaignLocalRate(character.countryId ?? "US", campaignRates, preset);
  const profileCampaignLocal = character.currencyBalances?.campaign ?? character.funds ?? 0;
  const profileCampaignAnchor =
    forexEnabled && profileCampaignRate > 0
      ? profileCampaignLocal / profileCampaignRate
      : profileCampaignLocal;

  void checkPassiveProfileAchievements(character.userId, character._id, {
    iteration,
    hasCeoCorp: ceoCorporation != null,
    hasCabinetSeat: cabinetSeat != null,
    hasCentralBankChair: chairBankRow != null,
    isPartyChair: hasParty && party?.chairId?.toString() === character._id.toString(),
    hasElectedOffice: character.currentOffice != null,
    bondIncomePerTurn: bondIncomePerTurn ?? 0,
    dividendIncomePerTurn: dividendIncomePerTurn ?? 0,
    characterCreatedAt: new Date(character.createdAt),
    statsAllocated: character.statsAllocated === true,
    onboardingComplete: character.onboarding?.rewardGrantedAt !== undefined,
    hallOfFameTop10: isHallOfFameCachedTop10(character.userId.toString()),
    officeType: character.currentOffice?.type ?? null,
    hasChamberLeadership: congressLeadershipRows.length > 0,
    campaignFundsAnchor: profileCampaignAnchor,
  }).catch(() => {});

  // Party influence per-turn stats
  const partyInfluenceMaxBonus = Math.max(
    gameConfig?.partyInfluenceMaxBonus ?? 0,
    DEFAULT_PARTY_INFLUENCE_MAX_BONUS
  );
  let partyInfluenceNetGain: number | undefined;
  let partyInfluenceBreakdown:
    | { fromAlignment: number; fromLeadership: number; infamyPenalty: number; decay: number }
    | undefined;
  let bonusActionsFromParty: number | undefined;
  let partyInfluenceShare: number | undefined;
  if (hasParty && party) {
    const closeness = computeClosenessScalar(
      character.policies.economic,
      character.policies.social,
      party.economicPosition,
      party.socialPosition
    );
    const lBonus = computeLeadershipBonus(character._id, party, leadershipBonusOptions);
    const piMaxPenalty = gameConfig?.partyInfluenceMaxPenalty ?? 4;
    const piPenalty = computeInfamyPenalty(infamy, piMaxPenalty);
    const piBaseRate = gameConfig?.partyInfluenceBaseRate ?? 3;
    const tGain = computeTurnGain(closeness, lBonus, piPenalty, piBaseRate);
    const decayRate = gameConfig?.partyInfluenceDecayRate ?? 0.04;
    partyInfluenceNetGain = tGain - (character.partyInfluence ?? 0) * decayRate;
    partyInfluenceBreakdown = {
      fromAlignment: piBaseRate * closeness,
      fromLeadership: lBonus,
      infamyPenalty: piPenalty,
      decay: (character.partyInfluence ?? 0) * decayRate,
    };

    const totalInfluence = partyPoolAgg[0]?.totalInfluence ?? 0;
    const memberCount = partyPoolAgg[0]?.memberCount ?? 1;
    const poolMultiplier = Math.max(
      gameConfig?.partyInfluencePoolMultiplier ?? 0,
      DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER
    );
    bonusActionsFromParty = computeBonusActions(
      character.partyInfluence ?? 0,
      totalInfluence,
      poolMultiplier * memberCount,
      closeness,
      partyInfluenceMaxBonus
    );
    partyInfluenceShare =
      totalInfluence > 0
        ? Math.round(((character.partyInfluence ?? 0) / totalInfluence) * 1000) / 10
        : 0;
  }

  const actionBreakdown = getActionBreakdown({
    currentOfficeType: character.currentOffice?.type,
    electedSeatOfficeType: electedSeat?.officeType,
    isCabinetMember: cabinetSeat != null,
    cabinetPositionId: cabinetSeat?.positionId,
    countryId: (character.countryId ?? "US") as CountryId,
    officeActionBonus: gameConfig?.officeActionBonus,
    baseActionsPerTurn,
    chairActionBonus,
    justiceActionBonus: roleBonuses.justiceActionBonus,
    leadershipActionBonus: roleBonuses.leadershipActionBonus,
    bonusActionsFromParty: bonusActionsFromParty ?? 0,
  });

  const populationTier = getPopulationTier(statePopulation);

  const memberSince = data.membership.date.toLocaleDateString(locale, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const stateLabel = homeState?.name ?? character.homeState;

  // Resolved server-side where the country registry is loaded, so the career card does not ship cabinet tables to the browser.
  const careerHistory = (character.careerHistory ?? []).map((event) =>
    event.office
      ? { ...event, officeLabel: getOfficeLabel(event.office, character.countryId) }
      : event
  );
  const currentOfficeLabel = getOfficeLabel(character.currentOffice, character.countryId);
  const profileAdvisories = buildProfileAdvisories({
    actions: character.actions,
    actionHoarding,
    infamy,
    favorability,
    hasParty,
    partiesHref: partiesUrl(character.countryId),
  });

  const firstCampaign =
    firstDays && firstDays.campaigns < firstDays.campaignGoal
      ? quoteCampaignAction(
          {
            politicalInfluence: character.politicalInfluence,
            charisma: character.stats?.charisma,
            intellect: character.stats?.intellect,
          },
          homeState && nationalGdpPerCapita !== undefined
            ? {
                gdpMillions: homeState.gdp,
                population: homeState.population,
                countryId: character.countryId,
                preset,
                nationalGdpPerCapita,
              }
            : undefined,
          campaignPriceLevel
        )
      : null;
  const campaignCost = firstCampaign?.ok
    ? {
        actions: firstCampaign.apCost,
        funds: makeFundsFormatter(
          getHomeCurrency(character, preset),
          campaignLocalRate(character.countryId ?? "US", campaignRates, preset),
          forexEnabled
        )(firstCampaign.fundCostAnchor),
      }
    : null;

  return (
    <div className="min-h-screen overflow-x-hidden bg-background pb-16" data-replay-block>
      <ProfileTabs
        adopted={doctrineAdopted}
        general={general}
        militaryService={militaryService}
        business={businessProfileView(financialData, true)}
        editable={true}
        curEra={generalEra}
        posting={generalPosting}
        isCommandingGeneral={isCommandingGeneral}
        subject={{
          id: character._id.toString(),
          name: character.name,
          countryCode: (character.countryId ?? "US").toLowerCase(),
        }}
        header={
          <ProfileHeader
            character={character}
            portraitUrl={portraitUrl}
            party={party}
            user={user}
            memberSince={memberSince}
            memberSinceIsApproximate={data.membership.isApproximate}
            officeLabels={profileOfficeLabels}
            stateLabel={stateLabel}
            campaignSongUrl={character.campaignSongUrl}
            countrySlug={countrySlug}
            patreonHighlightColor={patreonHighlightColor}
            patreonTier={patreonTier}
            patreonExpiresAt={patreonExpiresAt}
            patreonSince={patreonSince}
            patreonProfileBorder={patreonProfileBorder}
            supporterProvider={supporterProvider}
            ownProfileHref={buildCharacterHref(character)}
          />
        }
        notices={
          <>
            <ConstituencySelector />
            <Suspense fallback={null}>
              <ProfileVotes userId={character.userId} characterId={character._id} />
            </Suspense>
            <Suspense fallback={null}>
              <CountryCrisisNotice
                countryId={character.countryId ?? "US"}
                regionId={character.homeState}
              />
            </Suspense>
            <AdvisoryStrip
              items={profileAdvisories}
              title="Character signals"
              subtitle="Detected from live state — optional depending on strategy"
            />
            {firstDays ? (
              <FirstDaysPanel
                key={character._id.toString()}
                data={firstDays}
                year={gameYear}
                campaignCost={campaignCost}
                partiesHref={partiesUrl(character.countryId)}
              />
            ) : (
              <Link href="/profile?firstSteps=1#first-steps" className={PROFILE_LINK_CLASS}>
                {t("firstDays.link")}
              </Link>
            )}
            <OnboardingFlaggedCard
              checklist={isWithinOnboardingWindow(character) ? onboardingChecklist : null}
              bannerDismissed={
                !!character.onboardingDismissed || !isWithinOnboardingWindow(character)
              }
            />
            {/* Persistent reminder when the one-time stat allocation was set aside */}
            {!character.statsAllocated && character.statAllocationDismissed && (
              <StatAllocationBanner />
            )}
          </>
        }
        actions={<ReplayTutorialButton className={`text-body-sm ${PROFILE_LINK_CLASS}`} />}
      >
        <div className={PROFILE_GRID_CLASS}>
          {/* Main: standing, stats, finances and achievements (2/3) */}
          <div className={PROFILE_MAIN_COLUMN_CLASS}>
            <PoliticalStanding
              isOwnProfile={true}
              nationalRank={nationalNpiOrdinalRank}
              character={character}
              homeState={homeState}
              influence={influence}
              nationalInfluence={nationalInfluence}
              influenceDecay={influenceDecay}
              nationalGainPerTurn={nationalGainPerTurn}
              favorability={favorability}
              infamy={infamy}
              infamyPenalty={infamyPenalty}
              maxNPI={maxNPI}
              baseActionsPerTurn={baseActionsPerTurn}
              officeActionBonus={positionActionBonus}
              chairActionBonus={chairActionBonus}
              actionBreakdown={actionBreakdown}
              totalActionsPerTurn={totalActionsPerTurn}
              actionHoarding={actionHoarding}
              bonusActionsFromParty={bonusActionsFromParty}
              partyInfluenceMaxBonus={partyInfluenceMaxBonus}
              partyInfluenceNetGain={partyInfluenceNetGain}
              partyInfluenceBreakdown={partyInfluenceBreakdown}
              nationalBreakdown={nationalBreakdown}
              partyInfluenceShare={partyInfluenceShare}
            />

            {character.stats && (
              <CharacterStatsPanel
                stats={character.stats}
                canReallocate={!!character.statsAllocated && !character.statsReallocationUsed}
              />
            )}

            <section>
              <SectionHeader>{t("finances.title")}</SectionHeader>
              <p className="-mt-2 mb-4 text-body-sm text-muted">{t("finances.subtitle")}</p>
              <FinancialStrip
                donorLevel={character.donorBaseLevel}
                maxDonorLevel={maxDonorLevel}
                campaignFunds={character.currencyBalances?.campaign ?? character.funds ?? 0}
                cashOnHand={getTotalPersonalLiquidWealth(character, forexEnabled, fxRatesRecord)}
                currency={getHomeCurrency(character, preset)}
                donorIncome={{
                  passivePerHour: fundDistribution.donorBaseBonus,
                  perLevelRate: DONOR_BASE_BONUS_PER_LEVEL[populationTier],
                  fundraiseYield: fundraiseYieldLocal(
                    character,
                    forexEnabled,
                    campaignRates,
                    campaignPriceLevel,
                    preset
                  ),
                  populationTier,
                  influenceMultiplier: 1 + (character.politicalInfluence ?? 0) / 100,
                }}
                campaignIncome={{
                  populationTier,
                  baseGen: fundDistribution.baseGeneration,
                  donorBonus: fundDistribution.donorBaseBonus,
                  officeBonus: fundDistribution.officeBonus,
                  unionContribution,
                  totalTax: fundDistribution.stateTaxAmount + fundDistribution.nationalTaxAmount,
                  netIncome: fundDistribution.characterReceives + unionContribution,
                }}
                personalIncome={{
                  ceoSalaryPerHour: corporation ? corporation.ceoSalary / 24 : undefined,
                  ceoSalaryCurrencyCode: corporation?.liquidCurrencyCode ?? null,
                  bondIncomePerTurn,
                  dividendIncomePerTurn,
                  dividendsReceived,
                  forexBalances: character.currencyBalances
                    ? {
                        personal: character.currencyBalances.personal,
                        savings: character.currencyBalances.savings,
                      }
                    : undefined,
                }}
                portfolioHref="/portfolio"
              />
              <MoneyHistoryPanel />
            </section>

            <ProfileAchievements
              characterId={character._id.toString()}
              characterHref={buildCharacterHref(character)}
              isOwnProfile={true}
            />
          </div>

          {/* Aside: positions, roles and history (1/3) */}
          <div className={PROFILE_ASIDE_COLUMN_CLASS}>
            <PolicyDemographicsCard
              economic={econ}
              social={social}
              dotColor={patreonHighlightColor ?? COMPASS_SELF_DOT}
              markers={compassMarkers.length > 0 ? compassMarkers : undefined}
              demographics={character.demographics}
              startingCountryId={resolveStartingCountryId(character)}
              currentCountryId={character.countryId}
            />

            {ceoCorporation && (
              <CeoCorporationCard
                corporationName={ceoCorporation.name}
                corporationRouteId={String(
                  ceoCorporation.sequentialId ?? ceoCorporation._id.toString()
                )}
                logoUrl={ceoCorporation.logoUrl}
                isNationalEnterprise={
                  Boolean(ceoCorporation.countryOwnerId) || Boolean(ceoCorporation.isNationalized)
                }
              />
            )}

            <ProfileSocial
              discordId={discordId}
              discordUsername={discordUsername}
              discordAvatar={discordAvatar}
              lastActivity={lastActivity}
              implementedSuggestions={await countImplementedSuggestions(db, {
                userId: character.userId ?? null,
              })}
            />

            <CareerHistory
              character={{
                careerHistory,
                currentOffice: character.currentOffice,
                countryId: character.countryId,
              }}
              currentOfficeLabel={currentOfficeLabel}
              partyNames={partyNames}
              gameDateAnchor={gameDateAnchor}
              partyHistory={partyHistory}
            />
          </div>
        </div>
      </ProfileTabs>
    </div>
  );
}
