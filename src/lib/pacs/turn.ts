import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import type {
  BillSwayOffer,
  PoliticalGroup,
  PoliticalGroupContribution,
  PoliticalCorporationTarget,
  PoliticalGroupHeadVote,
  PoliticalGroupLedgerEntry,
} from "@/lib/db/types/politicalGroup";
import {
  billSwayOffersCollection,
  politicalCorporationTargetsCollection,
  politicalGroupContributionsCollection,
  politicalGroupHeadVotesCollection,
  politicalGroupLedgerCollection,
  politicalGroupMembershipsCollection,
  politicalGroupRelationshipsCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { billsCollection } from "@/lib/db/repositories/bills";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { emitTxBulk, loadTxThresholds } from "@/lib/financialTxLog/emit";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { getGameStateCore } from "@/lib/gameState";
import { syncCountryPoliticalGroups } from "./sync";
import { loadPacPriceContext, pacLocalPerAnchor } from "./pricing";
import { campaignFundsField } from "./access";
import { makePoliticalLedgerEntry } from "./ledger";
import { makePacContributionTx } from "./financialTx";
import { anchorToLocalAmount, pacRulesForCountry } from "./rules/config";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { PAC_CONTRIBUTION_CYCLE_TURNS, resolvePacContributionLaw } from "./rules/contributionLaws";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  clampDisbursementPct,
  disbursementPayouts,
  type ContributionWeight,
} from "./rules/contributions";
import { headVoteTally, totalVotingPower, winningHeadCandidate } from "./rules/governance";
import { decayScrutiny } from "./rules/scrutiny";
import { corporateTargetDonation, nextActionBudget } from "./rules/spending";
import { classifySwayOutcome } from "./rules/sway";
import { billSwayBallotClosed, billSwayVoteForTarget } from "./commands/sway";
import { isSponsoredGroup, partySponsorHead, unionSponsorHead } from "./sponsorControl";

export interface PoliticalGroupsTurnResult {
  groupsProcessed: number;
  autoContributions: number;
  alignedNppIncome: number;
  disbursed: number;
  payoutCount: number;
  offersResolved: number;
  refunded: number;
}

interface ContributionState {
  groupId: ObjectId;
  contributorKind: "character" | "corporation";
  contributorId: ObjectId;
  contributorName: string;
  totalContributed: number;
  delta: number;
  touched: boolean;
}

interface GroupState {
  group: PoliticalGroup;
  treasury: number;
  actionBudget: number;
  scrutiny: number;
  restrictedUntilTurn: number | null;
  unallocatedReceipts: number;
  disbursementPct: number;
  headCharacterId: ObjectId | null;
}

interface RelationshipState {
  groupId: ObjectId;
  countryId: string;
  targetKind: "character" | "npp";
  targetId: ObjectId;
  score: number;
  dirty: boolean;
}

function contributionKey(
  groupId: ObjectId,
  kind: "character" | "corporation",
  id: ObjectId
): string {
  return `${groupId.toHexString()}:${kind}:${id.toHexString()}`;
}

function relationshipKey(groupId: ObjectId, kind: "character" | "npp", id: ObjectId): string {
  return `${groupId.toHexString()}:${kind}:${id.toHexString()}`;
}

export async function processPoliticalGroupsTurn(
  db: Db,
  currentTurn: number,
  now: Date,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<PoliticalGroupsTurnResult> {
  try {
    return await withTurnValueSettlement(db, "political-groups", currentTurn, (tx) =>
      settlePoliticalGroupsTurn(tx, currentTurn, now, lawLeversByCountry)
    );
  } catch (error) {
    throw new TurnMustStopError("politicalGroupsTurn", error);
  }
}

async function settlePoliticalGroupsTurn(
  db: Db,
  currentTurn: number,
  now: Date,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<PoliticalGroupsTurnResult> {
  const stateRead = getGameStateCore(db);
  const syncRead = syncCountryPoliticalGroups(db, "US", now, { includeSponsored: false });
  const pricingRead = loadPacPriceContext(db);
  const forexRead = isForexEnabled();
  void stateRead.catch(() => undefined);
  void pricingRead.catch(() => undefined);
  void forexRead.catch(() => undefined);
  await syncRead;
  const groups = await politicalGroupsCollection(db).find({}).toArray();
  if (groups.length === 0) {
    return {
      groupsProcessed: 0,
      autoContributions: 0,
      alignedNppIncome: 0,
      disbursed: 0,
      payoutCount: 0,
      offersResolved: 0,
      refunded: 0,
    };
  }
  const groupIds = groups.map((group) => group._id);
  const groupStates = new Map<string, GroupState>(
    groups.map((group) => [
      group._id.toString(),
      {
        group,
        treasury: group.treasury,
        actionBudget: group.actionBudget,
        scrutiny: group.scrutiny,
        restrictedUntilTurn: group.restrictedUntilTurn ?? null,
        unallocatedReceipts: group.unallocatedReceipts,
        disbursementPct: group.disbursementPct,
        headCharacterId: group.headCharacterId ?? null,
      },
    ])
  );

  const sponsoredGroups = groups.filter((group) => isSponsoredGroup(group.kind));
  const partyGroups = sponsoredGroups.filter((group) => group.kind === "party");
  const unionGroups = sponsoredGroups.filter((group) => group.kind === "union");
  const partyCountries = [...new Set(partyGroups.map((group) => group.countryId))];
  const partySequentialIds = [
    ...new Set(
      partyGroups.map((group) => Number(group.sponsorPartyId)).filter((id) => Number.isFinite(id))
    ),
  ];
  const unionIds = unionGroups
    .map((group) => group.sponsorUnionId)
    .filter((id): id is ObjectId => Boolean(id));
  const partiesRead =
    partyGroups.length > 0
      ? politicalPartiesCollection(db)
          .find(
            {
              countryId: { $in: partyCountries },
              sequentialId: { $in: partySequentialIds },
            },
            {
              projection: {
                _id: 1,
                countryId: 1,
                sequentialId: 1,
                chairId: 1,
                viceChairId: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]);
  const unionsRead =
    unionIds.length > 0
      ? unionsCollection(db)
          .find({ _id: { $in: unionIds } }, { projection: { _id: 1, ownerId: 1, ownerType: 1 } })
          .toArray()
      : Promise.resolve([]);
  const offersRead = billSwayOffersCollection(db)
    .find(
      { groupId: { $in: groupIds }, status: { $in: ["pending", "active"] } },
      {
        projection: {
          _id: 1,
          groupId: 1,
          countryId: 1,
          billId: 1,
          targetKind: 1,
          targetId: 1,
          targetName: 1,
          ballotField: 1,
          mode: 1,
          direction: 1,
          status: 1,
          amount: 1,
        },
      }
    )
    .toArray();
  const headVotesRead = politicalGroupHeadVotesCollection(db)
    .find(
      { groupId: { $in: groupIds } },
      {
        projection: {
          groupId: 1,
          voterKind: 1,
          voterId: 1,
          candidateCharacterId: 1,
        },
      }
    )
    .toArray();
  const membershipsRead = headVotesRead.then((headVotes) => {
    const headVoteGroupIds = [...new Set(headVotes.map((vote) => vote.groupId))];
    return headVoteGroupIds.length > 0
      ? politicalGroupMembershipsCollection(db)
          .find(
            { groupId: { $in: headVoteGroupIds } },
            { projection: { groupId: 1, characterId: 1 } }
          )
          .toArray()
      : Promise.resolve([]);
  });
  const relationshipsRead = offersRead.then((offers) => {
    const offerGroupIds = [...new Set(offers.map((offer) => offer.groupId))];
    return offerGroupIds.length > 0
      ? politicalGroupRelationshipsCollection(db)
          .find(
            { groupId: { $in: offerGroupIds } },
            { projection: { groupId: 1, countryId: 1, targetKind: 1, targetId: 1, score: 1 } }
          )
          .toArray()
      : Promise.resolve([]);
  });
  const contributionsRead = politicalGroupContributionsCollection(db)
    .find(
      { groupId: { $in: groupIds } },
      {
        projection: {
          groupId: 1,
          contributorKind: 1,
          contributorId: 1,
          contributorName: 1,
          totalContributed: 1,
        },
      }
    )
    .toArray();
  const corporationTargetsRead = politicalCorporationTargetsCollection(db)
    .find(
      { groupId: { $in: groupIds } },
      { projection: { groupId: 1, corporationId: 1, mode: 1, amount: 1, percent: 1 } }
    )
    .toArray();
  const [
    state,
    parties,
    unions,
    contributions,
    memberships,
    corporationTargets,
    headVotes,
    offers,
    relationships,
    pricing,
    forex,
  ] = await Promise.all([
    stateRead,
    partiesRead,
    unionsRead,
    contributionsRead,
    membershipsRead,
    corporationTargetsRead,
    headVotesRead,
    offersRead,
    relationshipsRead,
    pricingRead,
    forexRead,
  ]);

  if (sponsoredGroups.length > 0) {
    const partyByKey = new Map(
      parties.map((party) => [`${party.countryId}:${party.sequentialId}`, party])
    );
    const unionById = new Map(unions.map((union) => [union._id.toString(), union]));
    for (const groupState of groupStates.values()) {
      if (!isSponsoredGroup(groupState.group.kind)) continue;
      const group = groupState.group;
      if (group.kind === "party") {
        const party = group.sponsorPartyId
          ? partyByKey.get(`${group.countryId}:${group.sponsorPartyId}`)
          : undefined;
        groupState.headCharacterId = party ? partySponsorHead(party) : null;
      } else if (group.kind === "union") {
        const union = group.sponsorUnionId
          ? unionById.get(group.sponsorUnionId.toString())
          : undefined;
        groupState.headCharacterId = union ? unionSponsorHead(union) : null;
      }
    }
  }

  const preset = state?.preset;
  const fundsField = campaignFundsField(forex);

  const contributionStates = new Map<string, ContributionState>();
  for (const entry of contributions as PoliticalGroupContribution[]) {
    const key = contributionKey(entry.groupId, entry.contributorKind, entry.contributorId);
    contributionStates.set(key, {
      groupId: entry.groupId,
      contributorKind: entry.contributorKind,
      contributorId: entry.contributorId,
      contributorName: entry.contributorName,
      totalContributed: entry.totalContributed,
      delta: 0,
      touched: false,
    });
  }

  const relationshipStates = new Map<string, RelationshipState>();
  for (const entry of relationships) {
    relationshipStates.set(relationshipKey(entry.groupId, entry.targetKind, entry.targetId), {
      groupId: entry.groupId,
      countryId: entry.countryId,
      targetKind: entry.targetKind,
      targetId: entry.targetId,
      score: entry.score,
      dirty: false,
    });
  }

  const establishmentGroups = groups.filter(
    (group) => group.kind === "established" && (group.alignedSectorTypes?.length ?? 0) > 0
  );
  const nppCountries = [...new Set(establishmentGroups.map((group) => group.countryId))];
  const targetCorpIds = [
    ...new Set(corporationTargets.map((target) => target.corporationId.toHexString())),
  ].map((id) => new ObjectId(id));
  const corporationQuery: Record<string, unknown> = {
    $or: [
      ...(targetCorpIds.length > 0 ? [{ _id: { $in: targetCorpIds } }] : []),
      ...(nppCountries.length > 0 ? [{ ceoType: "npp", countryId: { $in: nppCountries } }] : []),
    ],
  };
  const billIds = [...new Set(offers.map((offer) => offer.billId.toHexString()))].map(
    (id) => new ObjectId(id)
  );
  const billsRead =
    billIds.length > 0
      ? billsCollection(db)
          .find(
            { _id: { $in: billIds } },
            {
              projection: {
                _id: 1,
                title: 1,
                status: 1,
                countryId: 1,
                stateId: 1,
                currentChamber: 1,
                votingEndsAt: 1,
                votingEndsOnTurn: 1,
                otherChamberVotingEndsAt: 1,
                otherChamberVotingEndsOnTurn: 1,
                overrideVotingEndsAt: 1,
                overrideVotingEndsOnTurn: 1,
                votes: 1,
                otherChamberVotes: 1,
                vetoOverrideVotes: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]);
  const corporationsRead =
    targetCorpIds.length > 0 || nppCountries.length > 0
      ? corporationsCollection(db)
          .find(corporationQuery, {
            projection: {
              _id: 1,
              name: 1,
              liquidCapital: 1,
              countryId: 1,
              ceoId: 1,
              ceoType: 1,
            },
          })
          .toArray()
      : Promise.resolve([]);
  const [corporations, bills] = await Promise.all([corporationsRead, billsRead]);
  const corporationsById = new Map(corporations.map((corp) => [corp._id.toString(), corp]));
  const nppCorpIds = corporations.filter((corp) => corp.ceoType === "npp").map((corp) => corp._id);
  const sectorRows =
    nppCorpIds.length > 0
      ? await corporateSectorsCollection(db)
          .aggregate<{ _id: { corporationId: ObjectId; sectorType: string } }>([
            { $match: { corporationId: { $in: nppCorpIds } } },
            {
              $group: {
                _id: { corporationId: "$corporationId", sectorType: "$sectorType" },
              },
            },
          ])
          .toArray()
      : [];
  const sectorsByCorp = new Map<string, Set<string>>();
  for (const row of sectorRows) {
    const key = row._id.corporationId.toString();
    const set = sectorsByCorp.get(key) ?? new Set<string>();
    set.add(row._id.sectorType);
    sectorsByCorp.set(key, set);
  }
  const billById = new Map(bills.map((bill) => [bill._id.toString(), bill]));

  const membersByGroup = new Map<string, Set<string>>();
  for (const membership of memberships) {
    const key = membership.groupId.toString();
    const set = membersByGroup.get(key) ?? new Set<string>();
    set.add(membership.characterId.toString());
    membersByGroup.set(key, set);
  }
  const headVotesByGroup = new Map<string, PoliticalGroupHeadVote[]>();
  for (const vote of headVotes) {
    const key = vote.groupId.toString();
    const list = headVotesByGroup.get(key) ?? [];
    list.push(vote);
    headVotesByGroup.set(key, list);
  }

  let autoContributions = 0;
  let alignedNppIncomeCount = 0;
  let disbursed = 0;
  let payoutCount = 0;
  let offersResolved = 0;
  let refunded = 0;
  const ledgerEntries: PoliticalGroupLedgerEntry[] = [];
  const contributionTx: Omit<FinancialTxLogEntry, "_id" | "expiresAt" | "flagged">[] = [];
  const corpDeltas = new Map<string, { id: ObjectId; delta: number }>();
  const characterCredits = new Map<string, { id: ObjectId; amount: number }>();
  const nppCredits = new Map<string, { id: ObjectId; amount: number }>();
  const offerUpdates: Array<{ offer: BillSwayOffer; set: Record<string, unknown> }> = [];
  const touchedContributions = new Set<string>();

  const addContribution = (
    groupId: ObjectId,
    kind: "character" | "corporation",
    id: ObjectId,
    name: string,
    amount: number
  ) => {
    const key = contributionKey(groupId, kind, id);
    const existing = contributionStates.get(key);
    if (existing) {
      existing.totalContributed += amount;
      existing.delta += amount;
      existing.contributorName = name;
      existing.touched = true;
    } else {
      contributionStates.set(key, {
        groupId,
        contributorKind: kind,
        contributorId: id,
        contributorName: name,
        totalContributed: amount,
        delta: amount,
        touched: true,
      });
    }
    touchedContributions.add(key);
  };

  const addCorpDelta = (corpId: ObjectId, delta: number) => {
    const key = corpId.toString();
    const existing = corpDeltas.get(key);
    if (existing) existing.delta += delta;
    else corpDeltas.set(key, { id: corpId, delta });
  };

  const addCharacterCredit = (id: ObjectId, amount: number) => {
    const key = id.toString();
    const existing = characterCredits.get(key);
    if (existing) existing.amount += amount;
    else characterCredits.set(key, { id, amount });
  };

  const addNppCredit = (id: ObjectId, amount: number) => {
    const key = id.toString();
    const existing = nppCredits.get(key);
    if (existing) existing.amount += amount;
    else nppCredits.set(key, { id, amount });
  };

  const updateRelationship = (
    groupId: ObjectId,
    countryId: string,
    kind: "character" | "npp",
    targetId: ObjectId,
    delta: number,
    defaultScore: number
  ) => {
    const key = relationshipKey(groupId, kind, targetId);
    const existing = relationshipStates.get(key);
    if (existing) {
      existing.score = Math.max(0, Math.min(100, existing.score + delta));
      existing.dirty = true;
    } else {
      relationshipStates.set(key, {
        groupId,
        countryId,
        targetKind: kind,
        targetId,
        score: Math.max(0, Math.min(100, defaultScore + delta)),
        dirty: true,
      });
    }
  };

  const pacLawState = await gameStateCollection(db)
    .findOne({ _id: "current" }, { projection: { pacContributionLawsByCountry: 1 } })
    .catch(() => null);
  const pacLawsByCountry = pacLawState?.pacContributionLawsByCountry ?? null;

  const corpCycleCapCountries = new Set<PoliticalGroup["countryId"]>();
  const corpCycleCapActorIds = new Set<string>();
  for (const target of corporationTargets as PoliticalCorporationTarget[]) {
    const groupState = groupStates.get(target.groupId.toString());
    const corp = corporationsById.get(target.corporationId.toString());
    if (!groupState || !corp) continue;
    const law = resolvePacContributionLaw(groupState.group.countryId, pacLawsByCountry);
    if (law.allowCorporatePacContributions && law.perCycleContributionCapAnchor != null) {
      corpCycleCapCountries.add(groupState.group.countryId);
      corpCycleCapActorIds.add(corp._id.toString());
    }
  }
  const corpCycleUsedByKey = new Map<string, number>();
  if (corpCycleCapCountries.size > 0 && corpCycleCapActorIds.size > 0) {
    const recentCorpContributions = await politicalGroupLedgerCollection(db)
      .find(
        {
          countryId: { $in: [...corpCycleCapCountries] },
          type: "contribution",
          actorKind: "corporation",
          actorId: { $in: [...corpCycleCapActorIds].map((id) => new ObjectId(id)) },
          turn: { $gte: Math.max(0, currentTurn - PAC_CONTRIBUTION_CYCLE_TURNS + 1) },
        },
        { projection: { countryId: 1, actorId: 1, amount: 1 } }
      )
      .toArray();
    for (const row of recentCorpContributions) {
      if (!row.actorId || !row.countryId) continue;
      const key = `${row.countryId}:${row.actorId.toString()}`;
      corpCycleUsedByKey.set(key, (corpCycleUsedByKey.get(key) ?? 0) + (row.amount ?? 0));
    }
  }

  for (const target of corporationTargets as PoliticalCorporationTarget[]) {
    const groupState = groupStates.get(target.groupId.toString());
    const corp = corporationsById.get(target.corporationId.toString());
    if (!groupState || !corp) continue;
    const contributionLaw = resolvePacContributionLaw(groupState.group.countryId, pacLawsByCountry);
    if (!contributionLaw.allowCorporatePacContributions) continue;
    const rules = pacRulesForCountry(
      groupState.group.countryId,
      lawLeversByCountry?.get(groupState.group.countryId)
    );
    const localPerAnchor = pacLocalPerAnchor(
      { rates: pricing.rates, preset, priceLevel: pricing.priceLevel },
      groupState.group.countryId
    );
    const remainingCash = Math.max(0, corp.liquidCapital ?? 0);
    let maxLocal = anchorToLocalAmount(
      Math.min(rules.corpTargetMaxAnchor, contributionLaw.maxContributionAnchor),
      localPerAnchor
    );
    const cycleKey = `${groupState.group.countryId}:${corp._id.toString()}`;
    if (contributionLaw.perCycleContributionCapAnchor != null) {
      const cycleCapLocal = anchorToLocalAmount(
        contributionLaw.perCycleContributionCapAnchor,
        localPerAnchor
      );
      const usedLocal = corpCycleUsedByKey.get(cycleKey) ?? 0;
      maxLocal = Math.min(maxLocal, Math.max(0, cycleCapLocal - usedLocal));
    }
    const amount = corporateTargetDonation({
      liquidCapital: remainingCash,
      mode: target.mode,
      amount: target.amount,
      percent: target.percent,
      percentCap: rules.corpTargetPercentCap,
      maxLocal,
    });
    if (amount <= 0) continue;
    if (contributionLaw.perCycleContributionCapAnchor != null) {
      corpCycleUsedByKey.set(cycleKey, (corpCycleUsedByKey.get(cycleKey) ?? 0) + amount);
    }
    addCorpDelta(corp._id, -amount);
    corp.liquidCapital = remainingCash - amount;
    groupState.treasury += amount;
    groupState.unallocatedReceipts += amount;
    addContribution(groupState.group._id, "corporation", corp._id, corp.name, amount);
    ledgerEntries.push(
      makePoliticalLedgerEntry({
        groupId: groupState.group._id,
        countryId: groupState.group.countryId,
        turn: currentTurn,
        createdAt: now,
        type: "contribution",
        direction: "credit",
        amount,
        actorKind: "corporation",
        actorId: corp._id,
        actorName: corp.name,
        memo: "Recurring corporate lobby contribution",
      })
    );
    autoContributions++;
  }

  if (establishmentGroups.length > 0 && nppCountries.length > 0) {
    for (const corp of corporations) {
      if (corp.ceoType !== "npp") continue;
      const corpSectors = sectorsByCorp.get(corp._id.toString());
      if (!corpSectors || corpSectors.size === 0) continue;
      const countryId = corp.countryId ?? "US";
      let remainingCash = Math.max(0, corp.liquidCapital ?? 0);
      const matchingGroups = establishmentGroups
        .filter(
          (group) =>
            group.countryId === countryId &&
            (group.alignedSectorTypes ?? []).some((sector) => corpSectors.has(sector))
        )
        .sort((a, b) => a._id.toString().localeCompare(b._id.toString()));
      for (const group of matchingGroups) {
        if (remainingCash <= 0) break;
        const groupState = groupStates.get(group._id.toString());
        if (!groupState) continue;
        const contributionLaw = resolvePacContributionLaw(group.countryId, pacLawsByCountry);
        if (!contributionLaw.allowCorporatePacContributions) continue;
        const rules = pacRulesForCountry(group.countryId, lawLeversByCountry?.get(group.countryId));
        const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
        const requested = anchorToLocalAmount(
          Math.min(rules.alignedNppIncomeAnchor, contributionLaw.maxContributionAnchor),
          localPerAnchor
        );
        const amount = Math.max(0, Math.min(requested, Math.floor(remainingCash)));
        if (amount <= 0) continue;
        remainingCash -= amount;
        addCorpDelta(corp._id, -amount);
        groupState.treasury += amount;
        groupState.unallocatedReceipts += amount;
        ledgerEntries.push(
          makePoliticalLedgerEntry({
            groupId: group._id,
            countryId: group.countryId,
            turn: currentTurn,
            createdAt: now,
            type: "npp_affiliate_income",
            direction: "credit",
            amount,
            actorKind: "corporation",
            actorId: corp._id,
            actorName: corp.name,
            memo: `Aligned company support from ${corp.name}`,
          })
        );
        alignedNppIncomeCount++;
      }
      corp.liquidCapital = remainingCash;
    }
  }

  const contributionWeightsByGroup = new Map<string, ContributionWeight[]>();
  for (const entry of contributionStates.values()) {
    const key = entry.groupId.toString();
    const list = contributionWeightsByGroup.get(key) ?? [];
    list.push({
      contributorKind: entry.contributorKind,
      contributorId: entry.contributorId.toString(),
      totalContributed: entry.totalContributed,
    });
    contributionWeightsByGroup.set(key, list);
  }
  const contributionNameById = new Map<string, string>();
  for (const entry of contributionStates.values()) {
    contributionNameById.set(entry.contributorId.toString(), entry.contributorName);
  }

  for (const groupState of groupStates.values()) {
    const groupId = groupState.group._id.toString();
    const rules = pacRulesForCountry(
      groupState.group.countryId,
      lawLeversByCountry?.get(groupState.group.countryId)
    );
    groupState.actionBudget = nextActionBudget(
      groupState.actionBudget,
      rules.actionBudgetRegenPerTurn,
      rules.actionBudgetCap
    );
    groupState.scrutiny = decayScrutiny(groupState.scrutiny, rules.scrutinyDecayPerTurn);
    if (groupState.restrictedUntilTurn != null && currentTurn >= groupState.restrictedUntilTurn) {
      groupState.restrictedUntilTurn = null;
    }
    const receipts = groupState.unallocatedReceipts;
    if (receipts > 0) {
      const pct = clampDisbursementPct(groupState.disbursementPct, rules.maxDisbursementPct);
      if (pct > 0) {
        const weights = contributionWeightsByGroup.get(groupId) ?? [];
        const { payouts } = disbursementPayouts(
          receipts,
          pct,
          rules.maxDisbursementPct,
          weights,
          groupState.treasury
        );
        let paid = 0;
        for (const payout of payouts) {
          const characterId = new ObjectId(payout.characterId);
          const characterName = contributionNameById.get(payout.characterId) ?? "Player donor";
          addCharacterCredit(characterId, payout.amount);
          paid += payout.amount;
          contributionTx.push(
            makePacContributionTx({
              characterId,
              characterName,
              amount: payout.amount,
              countryId: groupState.group.countryId,
              turn: currentTurn,
              createdAt: now,
              groupId: groupState.group._id,
              groupName: groupState.group.name,
              memo: "Lobby campaign fund disbursement",
            })
          );
          ledgerEntries.push(
            makePoliticalLedgerEntry({
              groupId: groupState.group._id,
              countryId: groupState.group.countryId,
              turn: currentTurn,
              createdAt: now,
              type: "disbursement",
              direction: "debit",
              amount: payout.amount,
              targetKind: "character",
              targetId: characterId,
              targetName: characterName,
              memo: "Lobby campaign fund disbursement",
            })
          );
          payoutCount++;
        }
        if (paid > 0) {
          groupState.treasury -= paid;
          disbursed += paid;
        }
      }
      groupState.unallocatedReceipts = 0;
    }
  }

  for (const [groupId, votes] of headVotesByGroup.entries()) {
    const groupState = groupStates.get(groupId);
    if (!groupState) continue;
    if (isSponsoredGroup(groupState.group.kind)) continue;
    const rules = pacRulesForCountry(
      groupState.group.countryId,
      lawLeversByCountry?.get(groupState.group.countryId)
    );
    const eligibleCandidates = membersByGroup.get(groupId) ?? new Set<string>();
    const weights = contributionWeightsByGroup.get(groupId) ?? [];
    const tally = headVoteTally(
      votes.map((vote) => ({
        voterKind: vote.voterKind,
        voterId: vote.voterId.toString(),
        candidateCharacterId: vote.candidateCharacterId.toString(),
      })),
      weights,
      eligibleCandidates
    );
    const total = totalVotingPower(weights);
    const winner = winningHeadCandidate(tally, total, rules.headChangeThreshold);
    if (
      winner &&
      (!groupState.headCharacterId || groupState.headCharacterId.toString() !== winner)
    ) {
      groupState.headCharacterId = new ObjectId(winner);
    }
  }

  for (const offer of offers as BillSwayOffer[]) {
    const bill = billById.get(offer.billId.toString());
    const groupState = groupStates.get(offer.groupId.toString());
    if (!bill || !groupState) continue;
    const vote = billSwayVoteForTarget(bill, offer);
    const ballotClosed = billSwayBallotClosed(bill, offer.ballotField, currentTurn, now);
    const outcome = classifySwayOutcome({
      mode: offer.mode,
      direction: offer.direction,
      status: offer.status,
      vote,
      ballotClosed,
    });
    if (outcome === "pending") continue;
    const rules = pacRulesForCountry(offer.countryId, lawLeversByCountry?.get(offer.countryId));
    if (outcome === "expired_unaccepted") {
      offerUpdates.push({
        offer,
        set: {
          status: "expired",
          resolvedTurn: currentTurn,
          updatedAt: now,
          resolutionNote: "ballot closed before acceptance",
        },
      });
      offersResolved++;
      continue;
    }
    if (outcome === "completed") {
      if (offer.mode === "conditional") {
        if (offer.targetKind === "character") {
          addCharacterCredit(offer.targetId, offer.amount);
          contributionTx.push(
            makePacContributionTx({
              characterId: offer.targetId,
              characterName: offer.targetName,
              amount: offer.amount,
              countryId: offer.countryId,
              turn: currentTurn,
              createdAt: now,
              groupId: offer.groupId,
              groupName: groupState.group.name,
              memo: "Conditional sway payment",
            })
          );
        } else {
          addNppCredit(offer.targetId, offer.amount);
        }
      }
      offerUpdates.push({
        offer,
        set: {
          status: "completed",
          resolvedTurn: currentTurn,
          updatedAt: now,
          resolutionNote: vote ? "voted as offered" : "ballot closed without a vote",
        },
      });
      if (vote) {
        updateRelationship(
          offer.groupId,
          offer.countryId,
          offer.targetKind,
          offer.targetId,
          rules.relationshipCompleteBonus,
          rules.relationshipDefault
        );
      }
      offersResolved++;
      continue;
    }
    if (outcome === "refunded_broken" || outcome === "refunded_expired") {
      if (offer.mode === "conditional") {
        groupState.treasury += offer.amount;
        refunded += offer.amount;
        ledgerEntries.push(
          makePoliticalLedgerEntry({
            groupId: offer.groupId,
            countryId: offer.countryId,
            turn: currentTurn,
            createdAt: now,
            type: "sway_refund",
            direction: "credit",
            amount: offer.amount,
            targetKind: offer.targetKind,
            targetId: offer.targetId,
            targetName: offer.targetName,
            billId: offer.billId,
            memo:
              outcome === "refunded_broken"
                ? "Conditional sway refund (pledge broken)"
                : "Conditional sway refund (bill closed)",
          })
        );
      }
      if (outcome === "refunded_broken") {
        updateRelationship(
          offer.groupId,
          offer.countryId,
          offer.targetKind,
          offer.targetId,
          -rules.relationshipConditionalFailPenalty,
          rules.relationshipDefault
        );
      }
      offerUpdates.push({
        offer,
        set: {
          status: "refunded",
          resolvedTurn: currentTurn,
          updatedAt: now,
          resolutionNote: outcome === "refunded_broken" ? "pledge broken" : "ballot closed",
        },
      });
      offersResolved++;
      continue;
    }
    if (outcome === "broken") {
      updateRelationship(
        offer.groupId,
        offer.countryId,
        offer.targetKind,
        offer.targetId,
        -rules.relationshipBreakPenalty,
        rules.relationshipDefault
      );
      offerUpdates.push({
        offer,
        set: {
          status: "broken",
          resolvedTurn: currentTurn,
          updatedAt: now,
          resolutionNote: "voted against the offer after upfront payment",
        },
      });
      offersResolved++;
    }
  }

  const groupOps: AnyBulkWriteOperation<Document>[] = [];
  for (const groupState of groupStates.values()) {
    const original = groupState.group;
    const delta = groupState.treasury - original.treasury;
    const set: Record<string, unknown> = {
      actionBudget: groupState.actionBudget,
      scrutiny: groupState.scrutiny,
      restrictedUntilTurn: groupState.restrictedUntilTurn,
      unallocatedReceipts: groupState.unallocatedReceipts,
      updatedAt: now,
    };
    if (
      (groupState.headCharacterId?.toString() ?? null) !==
      (original.headCharacterId?.toString() ?? null)
    ) {
      set.headCharacterId = groupState.headCharacterId;
    }
    const update: Record<string, unknown> = { $set: set };
    if (delta !== 0) update.$inc = { treasury: delta };
    groupOps.push({
      updateOne: {
        filter: { _id: original._id },
        update,
      },
    } as AnyBulkWriteOperation<Document>);
  }

  const contributionOps: AnyBulkWriteOperation<Document>[] = [];
  for (const key of touchedContributions) {
    const entry = contributionStates.get(key);
    if (!entry || entry.delta === 0) continue;
    contributionOps.push({
      updateOne: {
        filter: {
          groupId: entry.groupId,
          contributorKind: entry.contributorKind,
          contributorId: entry.contributorId,
        },
        update: {
          $inc: { totalContributed: entry.delta },
          $set: {
            contributorName: entry.contributorName,
            lastContributionTurn: currentTurn,
            lastContributionAt: now,
            updatedAt: now,
          },
          $setOnInsert: {
            _id: new ObjectId(),
            createdAt: now,
          },
        },
        upsert: true,
      },
    } as AnyBulkWriteOperation<Document>);
  }

  const corpOps: AnyBulkWriteOperation<Document>[] = [];
  for (const entry of corpDeltas.values()) {
    if (entry.delta === 0) continue;
    corpOps.push({
      updateOne: {
        filter: { _id: entry.id },
        update: { $inc: { liquidCapital: entry.delta }, $set: { updatedAt: now } },
      },
    } as AnyBulkWriteOperation<Document>);
  }

  const characterOps: AnyBulkWriteOperation<Document>[] = [];
  for (const entry of characterCredits.values()) {
    if (entry.amount === 0) continue;
    characterOps.push({
      updateOne: {
        filter: { _id: entry.id },
        update: { $inc: { [fundsField]: entry.amount }, $set: { updatedAt: now } },
      },
    } as AnyBulkWriteOperation<Document>);
  }

  const nppOps: AnyBulkWriteOperation<Document>[] = [];
  for (const entry of nppCredits.values()) {
    if (entry.amount === 0) continue;
    nppOps.push({
      updateOne: {
        filter: { _id: entry.id },
        update: { $inc: { funds: entry.amount }, $set: { updatedAt: now } },
      },
    } as AnyBulkWriteOperation<Document>);
  }

  const offerOps: AnyBulkWriteOperation<Document>[] = offerUpdates.map(({ offer, set }) => ({
    updateOne: {
      filter: { _id: offer._id, status: { $in: ["pending", "active"] } },
      update: { $set: set },
    },
  })) as AnyBulkWriteOperation<Document>[];

  const relationshipOps: AnyBulkWriteOperation<Document>[] = [];
  for (const entry of relationshipStates.values()) {
    if (!entry.dirty) continue;
    relationshipOps.push({
      updateOne: {
        filter: { groupId: entry.groupId, targetKind: entry.targetKind, targetId: entry.targetId },
        update: {
          $set: { score: entry.score, countryId: entry.countryId, updatedAt: now },
          $setOnInsert: { _id: new ObjectId() },
        },
        upsert: true,
      },
    } as AnyBulkWriteOperation<Document>);
  }

  await Promise.all([
    groupOps.length
      ? politicalGroupsCollection<Document>(db).bulkWrite(groupOps)
      : Promise.resolve(null),
    contributionOps.length
      ? politicalGroupContributionsCollection<Document>(db).bulkWrite(contributionOps)
      : Promise.resolve(null),
    corpOps.length
      ? corporationsCollection<Document>(db).bulkWrite(corpOps)
      : Promise.resolve(null),
    characterOps.length
      ? charactersCollection<Document>(db).bulkWrite(characterOps)
      : Promise.resolve(null),
    nppOps.length ? nppsCollection<Document>(db).bulkWrite(nppOps) : Promise.resolve(null),
    offerOps.length
      ? billSwayOffersCollection<Document>(db).bulkWrite(offerOps)
      : Promise.resolve(null),
    relationshipOps.length
      ? politicalGroupRelationshipsCollection<Document>(db).bulkWrite(relationshipOps)
      : Promise.resolve(null),
    ledgerEntries.length
      ? politicalGroupLedgerCollection(db).insertMany(ledgerEntries)
      : Promise.resolve(null),
    contributionTx.length
      ? loadTxThresholds(db).then((thresholds) => emitTxBulk(db, contributionTx, thresholds))
      : Promise.resolve(null),
  ]);

  return {
    groupsProcessed: groupStates.size,
    autoContributions,
    alignedNppIncome: alignedNppIncomeCount,
    disbursed,
    payoutCount,
    offersResolved,
    refunded,
  };
}
