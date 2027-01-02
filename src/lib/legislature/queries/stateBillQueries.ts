import { billVotePositions } from "@/lib/legislature/votePositions";
import { resolveResetLawProvision } from "@/lib/legislature/provisionEnrichment/resetLaw";
import { ObjectId, type Db } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import {
  getCountryConfig,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import { subNationalChamberSeats } from "@/lib/constants/states";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { buildVotesByParty, type ScopedVoteOfficial } from "@/lib/congress/billVoting";
import { resolveBillCardTally, scopeStateBillVotes } from "@/lib/legislature/stateBillVoteScope";
import { snapshotWeightMap } from "@/lib/legislature/voteSnapshot";
import type { AxisPositions, UnionLawProvision } from "@/lib/db/types/legislation";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { buildVoteShiftPreview } from "@/lib/legislature/voteShiftPreview";

import type { StateBillDetail } from "@/lib/legislature/dto/stateBillDetail";
import type { StateBillDisplay } from "@/lib/legislature/dto/stateLegislature";
import { STATE_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import { formatSubsidyProvisionLabel } from "@/lib/congress/billEnrichment";
import {
  canonicalizeLegislationTypeId,
  getLegislationTypeById,
  humanizeLegislationTypeId,
} from "@/lib/legislationTypeAliases";
import {
  loadLiveCurrentPolicies,
  resolveProposedLabel,
  type SnapshottedProvision,
} from "@/lib/legislature/provisionEnrichment/currentLaw";
import { resolvePolicyProvision } from "@/lib/legislature/provisionEnrichment/resolvePolicyProvision";
import { directionLabel as directionFromEffect } from "@/lib/legislature/provisionEnrichment/optionLabel";
import type { ProvisionDisplay } from "@/lib/legislature/provisionEnrichment/types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { getGovernorOutreachOptions } from "@/lib/governorOffice/legislation/outreach";

export interface StateLegislatureBillsPage {
  blockedProvisions: { legislationTypeId: string; policyOptionId: string }[];
  hasActiveBill: boolean;
  bills: StateBillDisplay[];
  budget: {
    totalBudget: number;
    enactedBillCosts: number;
    surplus: number;
    isOverBudget: boolean;
    turnsOverBudget: number;
  } | null;
}

export async function listStateLegislatureBills(
  db: Db,
  {
    countryId,
    stateId,
    authUser,
  }: {
    countryId: CountryId;
    stateId: string;
    authUser: AuthUser | null;
  }
): Promise<StateLegislatureBillsPage> {
  const [bills, parties] = await Promise.all([
    stateBillsCollection(db)
      .find({ stateId }, { projection: { supplyStatement: 0 } })
      .sort({ proposedAt: -1 })
      .limit(100)
      .toArray(),
    politicalPartiesCollection(db).find({ countryId }).toArray(),
  ]);
  const partyMap = new Map(parties.map((party) => [String(party.sequentialId), party]));

  // Load the chamber's CURRENT seat holders once so every bill card can scope
  // its displayed tally to who actually sits now — same treatment the bill
  // detail page uses (scopeStateBillVotes). Without this, votes cast before a
  // sub-national election are added to votes cast after it and the card totals
  // exceed the chamber size (: 48 votes shown in a
  // 31-seat chamber). Detail/resolution already scope; only the list card did not.
  const subNationalOffice = getSubNationalLegislatureKey(countryId);
  const chamberOfficials = subNationalOffice
    ? await electedOfficialsCollection(db)
        .find({
          state: stateId,
          officeType: subNationalOffice,
          countryId: countryId as ElectedOfficial["countryId"],
        })
        .project<ScopedVoteOfficial>({
          characterId: 1,
          countryId: 1,
          nppId: 1,
          officeType: 1,
          seatsHeld: 1,
        })
        .toArray()
    : [];

  // Provision legislation types as well as each bill's headline one: a bill's
  // provisions can name a different law, and fetching only the headline type
  // left those provisions unresolved on the card. The detail query has always
  // fetched both.
  const legislationTypeIds = [
    ...new Set(
      [
        ...bills.map((bill) => bill.legislationTypeId),
        ...bills.flatMap((bill) =>
          (bill.provisions ?? []).map((provision) =>
            "legislationTypeId" in provision ? provision.legislationTypeId : null
          )
        ),
      ].filter(Boolean)
    ),
  ] as string[];
  const legislationTypes =
    legislationTypeIds.length > 0
      ? await legislationTypesCollection(db)
          .find({ _id: { $in: legislationTypeIds } })
          .toArray()
      : [];
  const legislationTypeMap = new Map(legislationTypes.map((type) => [type._id, type]));

  let myCharacterId: string | null = null;
  let myPolicies: AxisPositions | undefined;
  let hasActiveBill = false;
  if (authUser) {
    const character = await getCharacterByUserId(db, authUser.userId);
    myCharacterId = character?._id.toString() ?? null;
    myPolicies = character?.policies;
    if (character?._id) {
      // Mirrors proposeStateBill's one-active-bill-per-sponsor gate so the
      // regional proposal form can warn and disable submit before a 403.
      const activeBill = await stateBillsCollection(db).findOne({
        $or: [{ sponsorId: character._id }, { proposalPayerId: character._id }],
        stateId,
        status: { $nin: STATE_TERMINAL_STATUSES },
      });
      hasActiveBill = !!activeBill;
    }
  }
  // The viewer may vote on this chamber's bills only while they hold a seat in it.
  const viewerHoldsSeat =
    myCharacterId != null &&
    chamberOfficials.some((official) => official.characterId?.toString() === myCharacterId);

  const countryConfig = getCountryConfig(countryId);
  let budget: StateLegislatureBillsPage["budget"] = null;
  if (countryConfig.subNationalChamber?.regionalModel) {
    const budgetDoc = await regionalBudgetsCollection(db).findOne({ _id: stateId });
    if (budgetDoc) {
      budget = {
        totalBudget: budgetDoc.totalBudget,
        enactedBillCosts: budgetDoc.enactedBillCosts,
        surplus: budgetDoc.surplus,
        isOverBudget: budgetDoc.isOverBudget,
        turnsOverBudget: budgetDoc.turnsOverBudget,
      };
    }
  }

  const sponsorObjectIds = [
    ...new Set(bills.map((bill) => bill.sponsorId).filter((id): id is ObjectId => id != null)),
  ];
  const sponsorChars =
    sponsorObjectIds.length > 0
      ? await charactersCollection(db)
          .find({ _id: { $in: sponsorObjectIds } }, { projection: { _id: 1, sequentialId: 1 } })
          .toArray()
      : [];
  const sponsorSeqMap = new Map(
    sponsorChars.map((c) => [c._id.toString(), c.sequentialId] as const)
  );

  const activeStateBills = bills.filter(
    (bill) => !(STATE_TERMINAL_STATUSES as string[]).includes(bill.status)
  );
  const blockedProvisions: { legislationTypeId: string; policyOptionId: string }[] = [];
  for (const bill of activeStateBills) {
    if (!bill.provisions) continue;
    for (const provision of bill.provisions) {
      if (
        provision.type === "subsidy" ||
        provision.type === "end_subsidy" ||
        provision.type === "reset_law"
      )
        continue;
      const policyProvision = provision as { legislationTypeId?: string; policyOptionId?: string };
      if (policyProvision.legislationTypeId && policyProvision.policyOptionId) {
        blockedProvisions.push({
          legislationTypeId: policyProvision.legislationTypeId,
          policyOptionId: policyProvision.policyOptionId,
        });
      }
    }
  }

  // Scope each bill card's headline tally to the current chamber. Falls back to
  // the stored aggregate only when there are no current-holder votes to scope
  // (e.g. no sub-national chamber, or every voter has since left the seat) —
  // matching the bill detail page's `hasScopedVotes` guard.
  const scopedTallyByBill = new Map<string, { for: number; against: number; abstain: number }>();
  for (const bill of bills) {
    scopedTallyByBill.set(
      bill._id.toString(),
      resolveBillCardTally(
        bill.votes,
        { for: bill.votesFor, against: bill.votesAgainst, abstain: bill.votesAbstain },
        bill.voteSnapshot,
        chamberOfficials,
        subNationalOffice ? { countryId, officeType: subNationalOffice } : null
      )
    );
  }

  return {
    blockedProvisions,
    hasActiveBill,
    bills: bills.map((bill) => ({
      id: bill._id.toString(),
      title: bill.title,
      summary: bill.summary,
      ...(bill.adminProposed ? { adminProposed: true } : {}),
      sponsorId: bill.sponsorId?.toString() ?? null,
      ...(bill.sponsorId && sponsorSeqMap.has(bill.sponsorId.toString())
        ? { sponsorSequentialId: sponsorSeqMap.get(bill.sponsorId.toString()) }
        : {}),
      sponsorName: bill.sponsorName,
      sponsorParty: partyMap.get(bill.sponsorParty ?? "")?.abbreviation ?? bill.sponsorParty,
      sponsorPartyColor: partyMap.get(bill.sponsorParty ?? "")?.color,
      status: bill.status,
      votesFor: scopedTallyByBill.get(bill._id.toString())!.for,
      votesAgainst: scopedTallyByBill.get(bill._id.toString())!.against,
      votesAbstain: scopedTallyByBill.get(bill._id.toString())!.abstain,
      legislationTypeName: bill.legislationTypeId
        ? legislationTypeMap.get(bill.legislationTypeId)?.name
        : null,
      proposedAt: bill.proposedAt.toISOString(),
      passedAt: bill.passedAt?.toISOString(),
      enactedAt: bill.enactedAt?.toISOString(),
      failedAt: bill.failedAt?.toISOString(),

      votingEndsAt: bill.votingEndsAt?.toISOString(),
      votingEndsOnTurn: bill.votingEndsOnTurn,
      governorActionDeadline: bill.governorActionDeadline?.toISOString(),
      governorActionDeadlineOnTurn: bill.governorActionDeadlineOnTurn,
      overrideVotingEndsAt: bill.overrideVotingEndsAt?.toISOString(),
      overrideVotingEndsOnTurn: bill.overrideVotingEndsOnTurn,
      myVote: myCharacterId ? (bill.votes[myCharacterId] ?? null) : null,
      voteShiftPreview: buildVoteShiftPreview({
        provisions: billVotePositions(bill.provisions ?? []),
        ledger: bill.policyShiftLedger,
        characterId: myCharacterId,
        policies: myPolicies,
        previousVote: myCharacterId ? bill.votes[myCharacterId] : undefined,
        canVote: viewerHoldsSeat && bill.status === "active",
      }),
      ...(bill.vetoMessage ? { hasVetoMessage: true } : {}),
      // The card row needs only the legislation name and the proposed option's
      // label. Resolved snapshot-first through the shared helper: matching on
      // effectDirection alone (as this did) picks the wrong option whenever a
      // ladder has more than one option pushing the same way.
      provisions: (bill.provisions ?? []).map((provision): ProvisionDisplay => {
        if (provision.type === "subsidy" || provision.type === "end_subsidy") {
          const { legislationTypeName, proposed } = formatSubsidyProvisionLabel(provision);
          return {
            legislationTypeName,
            proposed,
            effectDirection: 0,
            directionLabel: "Center",
            effectTargetsWeighted: [],
            annualCostPerCapita: null,
            gdpPerCapitaMultiplier: null,
            type: provision.type,
            scopeType: provision.scopeType,
            targetSectorType: provision.targetSectorType ?? null,
          };
        }
        if (provision.type === "reset_law") {
          return resolveResetLawProvision(provision);
        }
        if (provision.type === "union_law") {
          return formatStateUnionLawProvision(provision);
        }
        const legislationType = getLegislationTypeById(
          legislationTypeMap,
          provision.legislationTypeId
        );
        const snapshotted = provision as SnapshottedProvision & { legislationTypeId: string };
        const directionText = directionFromEffect(provision.effectDirection);
        const { label, index } = resolveProposedLabel(
          legislationType,
          snapshotted,
          `${directionText} policy`
        );
        const option = index !== undefined ? legislationType?.policyOptions?.[index] : undefined;
        return {
          legislationTypeId: provision.legislationTypeId,
          legislationTypeName:
            legislationType?.name ??
            humanizeLegislationTypeId(provision.legislationTypeId) ??
            provision.legislationTypeId,
          proposed: label,
          ...(index !== undefined ? { proposedPolicyIndex: index } : {}),
          effectDirection: provision.effectDirection,
          directionLabel: directionText,
          effectTargetsWeighted: legislationType?.effectTargetsWeighted ?? [],
          ...(option?.bucketApprovals ? { bucketApprovals: option.bucketApprovals } : {}),
          annualCostPerCapita: option?.annualCostPerCapita ?? null,
          gdpPerCapitaMultiplier: option?.gdpPerCapitaMultiplier ?? null,
        };
      }),
    })),
    budget,
  };
}

export async function getStateLegislatureBillDetail(
  db: Db,
  {
    countryId,
    stateId,
    billId,
    authUser,
  }: {
    countryId: CountryId;
    stateId: string;
    billId: string;
    authUser: AuthUser | null;
  }
): Promise<StateBillDetail | null> {
  const bill = await stateBillsCollection(db).findOne({
    _id: new ObjectId(billId),
    stateId,
  });
  if (!bill) return null;

  // Chamber size for the vote-seating hero — same source the composition uses
  // (CN's elected People's Congress is sized separately from `stateSenateSeats`).
  const stateDoc = await statesCollection(db).findOne(
    { _id: stateId, countryId },
    { projection: { stateSenateSeats: 1 } }
  );
  const eligibleSeats = stateDoc
    ? subNationalChamberSeats(
        countryId,
        { _id: stateId, stateSenateSeats: stateDoc.stateSenateSeats },
        await getGameStatePreset(db)
      )
    : 0;

  const parties = await politicalPartiesCollection(db).find({ countryId }).toArray();
  const partyMap = new Map(parties.map((party) => [String(party.sequentialId), party]));

  const legislationTypeIds = bill.legislationTypeId ? [bill.legislationTypeId] : [];
  const provisionTypeIds = [
    ...new Set(
      (bill.provisions ?? [])
        .map((provision) => ("legislationTypeId" in provision ? provision.legislationTypeId : null))
        .filter(Boolean) as string[]
    ),
  ];
  const allLegislationTypeIds = [...new Set([...legislationTypeIds, ...provisionTypeIds])];
  const legislationTypes =
    allLegislationTypeIds.length > 0
      ? await legislationTypesCollection(db)
          .find({ _id: { $in: allLegislationTypeIds } })
          .toArray()
      : [];
  const legislationTypeMap = new Map(legislationTypes.map((type) => [type._id, type]));

  const viewerCharacter = authUser
    ? await charactersCollection(db).findOne(
        {
          userId: new ObjectId(authUser.userId),
          ...(authUser.activeCharacterId && ObjectId.isValid(authUser.activeCharacterId)
            ? { _id: new ObjectId(authUser.activeCharacterId) }
            : {}),
        },
        { projection: { _id: 1, policies: 1, party: 1 } }
      )
    : null;
  const myCharacterId = viewerCharacter?._id.toString() ?? null;
  const myPolicies: AxisPositions | undefined = viewerCharacter?.policies;
  const governorOutreachOptions = await getGovernorOutreachOptions(
    db,
    countryId,
    bill,
    viewerCharacter
  );

  const subNationalOffice = getSubNationalLegislatureKey(countryId);

  let canVote = false;
  if (myCharacterId) {
    const official = await electedOfficialsCollection(db).findOne({
      officeType: subNationalOffice,
      state: stateId,
      characterId: new ObjectId(myCharacterId),
      countryId,
    });
    canVote = !!official;
  }

  let canGovernorAction = false;
  if (myCharacterId && bill.status === "passed") {
    // Country-aware + delegation-aware: the regional chief executive (resolved
    // per country, not hardcoded "governor") OR an authorized party officer of
    // an NPP-held office may sign/veto. Mirrors takeStateBillGovernorAction.
    const { canManageOffice } = await import("@/lib/governorOffice/access");
    canGovernorAction = await canManageOffice(db, countryId, stateId, new ObjectId(myCharacterId));
  }

  const voteKeys = Object.keys(bill.votes ?? {});
  const characterIds = voteKeys.filter((key) => ObjectId.isValid(key));
  // NPP votes are keyed `npp_<objectId>`; extract the inner id.
  const nppKeyToId = new Map<string, string>();
  for (const key of voteKeys) {
    if (key.startsWith("npp_")) {
      const id = key.slice(4);
      if (ObjectId.isValid(id)) nppKeyToId.set(key, id);
    }
  }
  const nppObjectIds = [...nppKeyToId.values()].map((id) => new ObjectId(id));

  const characters =
    characterIds.length > 0
      ? await charactersCollection(db)
          .find({ _id: { $in: characterIds.map((id) => new ObjectId(id)) } })
          .project({ _id: 1, party: 1 })
          .toArray()
      : [];
  const npps =
    nppObjectIds.length > 0
      ? await nppsCollection(db)
          .find({ _id: { $in: nppObjectIds } })
          .project<{ _id: ObjectId; party?: string }>({ _id: 1, party: 1 })
          .toArray()
      : [];
  const voterPartyMap = new Map<string, string>();
  for (const character of characters) {
    voterPartyMap.set(character._id.toString(), character.party ?? "independent");
  }
  for (const [nppKey, nppIdStr] of nppKeyToId) {
    const npp = npps.find((n) => n._id.toString() === nppIdStr);
    voterPartyMap.set(nppKey, npp?.party ?? "independent");
  }

  // Scope the displayed tally to the chamber's CURRENT seat holders and weight
  // each vote by their current seatsHeld — same treatment the national bill page
  // uses (buildScopedVoteInputs). Without this, votes cast before a sub-national
  // election are added to votes cast after it, so the totals can exceed the
  // chamber size (: 35 votes shown in a 31-seat chamber).
  // A concluded phase has a frozen snapshot — derive both the headline and the
  // per-party breakdown from it so a post-election chamber turnover cannot
  // recompute (and collapse) the historical tally. Only an in-progress
  // vote (no snapshot yet) live-scopes to the current chamber.
  const originSnapshot = bill.voteSnapshot;
  const scopedVotes = originSnapshot
    ? null
    : await scopeStateBillVotes(db, bill.votes, {
        stateId: bill.stateId,
        countryId,
        officeType: subNationalOffice,
      });
  const voteByParty = originSnapshot
    ? buildVotesByParty(
        originSnapshot.votes,
        voterPartyMap,
        partyMap,
        snapshotWeightMap(originSnapshot)
      )
    : buildVotesByParty(scopedVotes!.votes, voterPartyMap, partyMap, scopedVotes!.weightMap);

  let voteByPartyOverride: ReturnType<typeof buildVotesByParty> = [];
  let scopedOverrideVotes: Awaited<ReturnType<typeof scopeStateBillVotes>> | null = null;
  if (bill.overrideVotes && Object.keys(bill.overrideVotes).length > 0) {
    const overrideKeys = Object.keys(bill.overrideVotes);
    const overrideCharacterIds = overrideKeys.filter((key) => ObjectId.isValid(key));
    const overrideCharacters =
      overrideCharacterIds.length > 0
        ? await charactersCollection(db)
            .find({ _id: { $in: overrideCharacterIds.map((id) => new ObjectId(id)) } })
            .project({ _id: 1, party: 1 })
            .toArray()
        : [];
    const overrideVoterPartyMap = new Map(
      overrideCharacters.map((character) => [
        character._id.toString(),
        character.party ?? "independent",
      ])
    );
    if (bill.overrideVoteSnapshot) {
      // Frozen override result, same treatment as the origin vote.
      voteByPartyOverride = buildVotesByParty(
        bill.overrideVoteSnapshot.votes,
        overrideVoterPartyMap,
        partyMap,
        snapshotWeightMap(bill.overrideVoteSnapshot)
      );
    } else {
      const normalizedOverrideVotes: Record<string, "for" | "against" | "abstain"> = {};
      for (const [key, vote] of Object.entries(bill.overrideVotes)) {
        normalizedOverrideVotes[key] = vote === "for" ? "for" : "against";
      }
      scopedOverrideVotes = await scopeStateBillVotes(db, normalizedOverrideVotes, {
        stateId: bill.stateId,
        countryId,
        officeType: subNationalOffice,
      });
      voteByPartyOverride = buildVotesByParty(
        scopedOverrideVotes.votes,
        overrideVoterPartyMap,
        partyMap,
        scopedOverrideVotes.weightMap
      );
    }
  }

  // The region's live current law per legislation type, used only as a fallback:
  // the provision's own snapshot wins. Reading live unconditionally is what made
  // an enacted bill render its own outcome as "Current law".
  const provisionLegTypeIds = [
    ...new Set(
      (bill.provisions ?? [])
        .map((p) => ("legislationTypeId" in p ? p.legislationTypeId : null))
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const regionScope = {
    scope: "region" as const,
    countryId,
    regionId: bill.stateId,
  };
  const livePolicies = await loadLiveCurrentPolicies(db, regionScope, provisionLegTypeIds);

  const provisions: ProvisionDisplay[] = await Promise.all(
    (bill.provisions ?? []).map(async (provision): Promise<ProvisionDisplay> => {
      if (provision.type === "subsidy" || provision.type === "end_subsidy") {
        // Subsidies have no policy option and no current law, so they render as a
        // proposed-only box. Same label builder the national page uses.
        const { legislationTypeName, proposed } = formatSubsidyProvisionLabel(provision);
        return {
          legislationTypeName,
          proposed,
          effectDirection: 0,
          directionLabel: "Center",
          effectTargetsWeighted: [],
          annualCostPerCapita: null,
          gdpPerCapitaMultiplier: null,
          type: provision.type,
          scopeType: provision.scopeType,
          targetSectorType: provision.targetSectorType ?? null,
        };
      }
      if (provision.type === "reset_law") {
        return resolveResetLawProvision(provision);
      }
      if (provision.type === "union_law") {
        return formatStateUnionLawProvision(provision);
      }

      const legislationType = getLegislationTypeById(
        legislationTypeMap,
        provision.legislationTypeId
      );
      const canonicalId =
        canonicalizeLegislationTypeId(provision.legislationTypeId) ?? provision.legislationTypeId;
      return resolvePolicyProvision(db, {
        scope: regionScope,
        lt: legislationType,
        provision: provision as SnapshottedProvision & {
          legislationTypeId: string;
          proposedRate?: number;
        },
        live: livePolicies.get(canonicalId),
        legislationTypeName:
          legislationType?.name ??
          humanizeLegislationTypeId(provision.legislationTypeId) ??
          provision.legislationTypeId,
        directionLabel: directionFromEffect(provision.effectDirection),
      });
    })
  );

  // Headline tallies come from the scoped (current-chamber) votes so they match
  // the per-party breakdown and never cross an election boundary. Fall back to
  // the stored aggregate only when there are no current-holder votes to scope.
  const hasScopedVotes = !originSnapshot && Object.keys(scopedVotes?.votes ?? {}).length > 0;
  const headlineVotesFor = originSnapshot
    ? originSnapshot.totals.for
    : hasScopedVotes
      ? scopedVotes!.totals.for
      : bill.votesFor;
  const headlineVotesAgainst = originSnapshot
    ? originSnapshot.totals.against
    : hasScopedVotes
      ? scopedVotes!.totals.against
      : bill.votesAgainst;
  const headlineVotesAbstain = originSnapshot
    ? originSnapshot.totals.abstain
    : hasScopedVotes
      ? scopedVotes!.totals.abstain
      : bill.votesAbstain;
  const overrideSnapshot = bill.overrideVoteSnapshot;
  const hasScopedOverrideVotes =
    scopedOverrideVotes != null && Object.keys(scopedOverrideVotes.votes ?? {}).length > 0;
  const headlineOverrideVotesFor = overrideSnapshot
    ? overrideSnapshot.totals.for
    : hasScopedOverrideVotes
      ? scopedOverrideVotes!.totals.for
      : (bill.overrideVotesFor ?? 0);
  const headlineOverrideVotesAgainst = overrideSnapshot
    ? overrideSnapshot.totals.against
    : hasScopedOverrideVotes
      ? scopedOverrideVotes!.totals.against
      : (bill.overrideVotesAgainst ?? 0);

  let sponsorSequentialId: number | undefined;
  if (bill.sponsorId) {
    const sponsorChar = await charactersCollection(db).findOne(
      { _id: bill.sponsorId },
      { projection: { sequentialId: 1 } }
    );
    sponsorSequentialId = sponsorChar?.sequentialId;
  }

  return {
    id: bill._id.toString(),
    stateId: bill.stateId,
    countryId,
    title: bill.title,
    summary: bill.summary,
    ...(bill.supplyPlan ? { supplyPlan: bill.supplyPlan, supplyOutcome: bill.supplyOutcome } : {}),
    ...(bill.supplyStatement ? { supplyStatement: bill.supplyStatement } : {}),
    ...(bill.redistricting
      ? {
          redistricting: {
            censusYear: bill.redistricting.censusYear,
            before: bill.redistricting.before,
            proposed: bill.redistricting.proposed,
            caps: bill.redistricting.caps,
            outcome: bill.redistricting.outcome,
          },
        }
      : {}),
    ...(bill.adminProposed ? { adminProposed: true } : {}),
    sponsorId: bill.sponsorId?.toString() ?? null,
    ...(sponsorSequentialId != null ? { sponsorSequentialId } : {}),
    sponsorName: bill.sponsorName,
    sponsorParty: partyMap.get(bill.sponsorParty ?? "")?.abbreviation ?? bill.sponsorParty,
    sponsorPartyColor: partyMap.get(bill.sponsorParty ?? "")?.color,
    status: bill.status,
    votesFor: headlineVotesFor,
    votesAgainst: headlineVotesAgainst,
    votesAbstain: headlineVotesAbstain,
    eligibleSeats,
    legislationTypeName: bill.legislationTypeId
      ? (legislationTypeMap.get(bill.legislationTypeId)?.name ?? null)
      : null,
    proposedAt: bill.proposedAt.toISOString(),
    passedAt: bill.passedAt?.toISOString(),
    enactedAt: bill.enactedAt?.toISOString(),
    failedAt: bill.failedAt?.toISOString(),
    votingEndsAt: bill.votingEndsAt?.toISOString(),
    votingEndsOnTurn: bill.votingEndsOnTurn,
    governorActionDeadline: bill.governorActionDeadline?.toISOString(),
    governorActionDeadlineOnTurn: bill.governorActionDeadlineOnTurn,
    overrideVotingEndsAt: bill.overrideVotingEndsAt?.toISOString(),
    overrideVotingEndsOnTurn: bill.overrideVotingEndsOnTurn,
    myVote: myCharacterId ? (bill.votes[myCharacterId] ?? null) : null,
    myOverrideVote:
      myCharacterId && bill.overrideVotes ? (bill.overrideVotes[myCharacterId] ?? null) : null,
    provisions,
    voteByParty,
    voteByPartyOverride,
    overrideVotesFor: headlineOverrideVotesFor,
    overrideVotesAgainst: headlineOverrideVotesAgainst,
    canVote,
    voteShiftPreview: buildVoteShiftPreview({
      provisions: billVotePositions(bill.provisions ?? []),
      ledger: bill.policyShiftLedger,
      characterId: myCharacterId,
      policies: myPolicies,
      previousVote: myCharacterId ? bill.votes[myCharacterId] : undefined,
      canVote: canVote && bill.status === "active",
    }),
    canGovernorAction,
    ...(governorOutreachOptions ? { governorOutreachOptions } : {}),
    ...(bill.governorOutreach
      ? {
          governorOutreach: {
            governorName: bill.governorOutreach.governorName,
            nppName: bill.governorOutreach.nppName,
            direction: bill.governorOutreach.direction,
            persuaded: bill.governorOutreach.persuaded,
          },
        }
      : {}),
    ...(bill.vetoMessage ? { vetoMessage: bill.vetoMessage } : {}),
  };
}

function formatStateUnionLawProvision(provision: UnionLawProvision): ProvisionDisplay {
  const bias = Math.round(provision.bias);
  const effectDirection = bias > 0 ? -1 : bias < 0 ? 1 : 0;
  const directionLabel: ProvisionDisplay["directionLabel"] =
    bias > 0 ? "Left" : bias < 0 ? "Right" : "Center";
  const label =
    bias < 0
      ? `Right-to-Work (bias ${bias})`
      : bias > 0
        ? `Collective Bargaining (bias +${bias})`
        : "Balanced Labor Law (bias 0)";
  return {
    legislationTypeName: "State Labor Law",
    proposed: { name: label },
    effectDirection,
    directionLabel,
    effectTargetsWeighted: [],
    annualCostPerCapita: null,
    gdpPerCapitaMultiplier: null,
  };
}
