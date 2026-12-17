import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import {
  politicalCorporationTargetsCollection,
  politicalGroupContributionsCollection,
  politicalGroupHeadVotesCollection,
  politicalGroupLedgerCollection,
  politicalGroupMembershipsCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { getGameStateCore } from "@/lib/gameState";
import { findPoliticalGroup, isPoliticalGroupHead } from "./access";
import { loadPacPriceContext, pacLocalPerAnchor } from "./pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "./rules/config";
import { votingPowerShares, type ContributionWeight } from "./rules/contributions";
import { headVoteTally, totalVotingPower, winningHeadCandidate } from "./rules/governance";
import { isRestrictedAtTurn } from "./rules/scrutiny";
import { isSponsoredGroup } from "./sponsorControl";

export async function listPoliticalGroupCards(
  db: Db,
  countryId: string,
  viewerCharacterId?: ObjectId | null
) {
  const groups = await politicalGroupsCollection(db)
    .find({ countryId: countryId as CountryId })
    .sort({ createdAt: 1 })
    .limit(200)
    .toArray();
  if (groups.length === 0) return [];
  const groupIds = groups.map((group) => group._id);
  const headIds = groups
    .map((group) => group.headCharacterId)
    .filter((id): id is ObjectId => Boolean(id));
  const [headCharacters, membershipCounts, contributionAgg, viewerMembership] = await Promise.all([
    headIds.length
      ? charactersCollection(db)
          .find({ _id: { $in: headIds } }, { projection: { _id: 1, name: 1 } })
          .toArray()
      : [],
    politicalGroupMembershipsCollection(db)
      .aggregate<{ _id: ObjectId; count: number }>([
        { $match: { groupId: { $in: groupIds } } },
        { $group: { _id: "$groupId", count: { $sum: 1 } } },
      ])
      .toArray(),
    politicalGroupContributionsCollection(db)
      .aggregate<{ _id: ObjectId; total: number; donors: number }>([
        { $match: { groupId: { $in: groupIds } } },
        {
          $group: {
            _id: "$groupId",
            total: { $sum: "$totalContributed" },
            donors: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    viewerCharacterId
      ? politicalGroupMembershipsCollection(db).findOne(
          { characterId: viewerCharacterId },
          { projection: { groupId: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const headById = new Map(headCharacters.map((row) => [row._id.toString(), row.name]));
  const memberCount = new Map(membershipCounts.map((row) => [row._id.toString(), row.count]));
  const contributionByGroup = new Map(contributionAgg.map((row) => [row._id.toString(), row]));
  const currentTurn = (await getGameStateCore(db))?.currentTurn ?? 0;
  return groups.map((group) => {
    const rules = pacRulesForCountry(group.countryId);
    return {
      id: group._id.toString(),
      name: group.name,
      kind: group.kind,
      policyArea: group.policyArea,
      description: group.description ?? null,
      countryId: group.countryId,
      treasury: group.treasury,
      actionBudget: group.actionBudget,
      disbursementPct: group.disbursementPct,
      scrutiny: group.scrutiny,
      restricted: isRestrictedAtTurn(group.restrictedUntilTurn, currentTurn),
      restrictedUntilTurn: group.restrictedUntilTurn ?? null,
      headCharacterId: group.headCharacterId?.toString() ?? null,
      headName: group.headCharacterId
        ? (headById.get(group.headCharacterId.toString()) ?? null)
        : null,
      memberCount: memberCount.get(group._id.toString()) ?? 0,
      donorCount: contributionByGroup.get(group._id.toString())?.donors ?? 0,
      votingPower: contributionByGroup.get(group._id.toString())?.total ?? 0,
      isMember: Boolean(viewerMembership?.groupId.equals(group._id)),
      isHead: viewerCharacterId ? isPoliticalGroupHead(group, viewerCharacterId) : false,
      sponsored: isSponsoredGroup(group.kind),
      rulesEnabled: rules.enabled,
    };
  });
}

export async function getPoliticalGroupDetail(
  db: Db,
  groupId: ObjectId,
  viewerCharacterId?: ObjectId | null
) {
  const group = await findPoliticalGroup(db, groupId);
  const [contributions, memberships, ledger, headVotes, viewerMembership, myCorporations] =
    await Promise.all([
      politicalGroupContributionsCollection(db)
        .find({ groupId: group._id })
        .sort({ totalContributed: -1 })
        .limit(300)
        .toArray(),
      politicalGroupMembershipsCollection(db)
        .find({ groupId: group._id })
        .sort({ joinedAt: 1 })
        .toArray(),
      politicalGroupLedgerCollection(db)
        .find({ groupId: group._id })
        .sort({ createdAt: -1 })
        .limit(120)
        .toArray(),
      politicalGroupHeadVotesCollection(db).find({ groupId: group._id }).toArray(),
      viewerCharacterId
        ? politicalGroupMembershipsCollection(db).findOne({
            groupId: group._id,
            characterId: viewerCharacterId,
          })
        : Promise.resolve(null),
      viewerCharacterId
        ? corporationsCollection(db)
            .find(
              {
                ceoId: viewerCharacterId,
                $or: [{ ceoType: "character" }, { ceoType: { $exists: false } }],
              },
              { projection: { _id: 1, name: 1, liquidCapital: 1, countryId: 1 } }
            )
            .limit(25)
            .toArray()
        : Promise.resolve([]),
    ]);

  const allHeadIds = new Set<string>();
  if (group.headCharacterId) allHeadIds.add(group.headCharacterId.toString());
  for (const member of memberships) allHeadIds.add(member.characterId.toString());
  for (const vote of headVotes) allHeadIds.add(vote.candidateCharacterId.toString());
  const memberHeadIds = [...allHeadIds].map((id) => new ObjectId(id));
  const names = memberHeadIds.length
    ? await charactersCollection(db)
        .find({ _id: { $in: memberHeadIds } }, { projection: { _id: 1, name: 1 } })
        .toArray()
    : [];
  const nameById = new Map(names.map((row) => [row._id.toString(), row.name]));
  const contributionWeights: ContributionWeight[] = contributions.map((entry) => ({
    contributorKind: entry.contributorKind,
    contributorId: entry.contributorId.toString(),
    totalContributed: entry.totalContributed,
  }));
  const shares = votingPowerShares(contributionWeights);
  const shareByKey = new Map<string, number>();
  for (const entry of shares) {
    shareByKey.set(`${entry.contributorKind}:${entry.contributorId}`, entry.share);
  }
  const eligibleCandidates = new Set(
    memberships.map((membership) => membership.characterId.toString())
  );
  const tally = headVoteTally(
    headVotes.map((vote) => ({
      voterKind: vote.voterKind,
      voterId: vote.voterId.toString(),
      candidateCharacterId: vote.candidateCharacterId.toString(),
    })),
    contributionWeights,
    eligibleCandidates
  );
  const totalPower = totalVotingPower(contributionWeights);
  const rules = pacRulesForCountry(group.countryId);
  const winner = winningHeadCandidate(tally, totalPower, rules.headChangeThreshold);
  const pricing = await loadPacPriceContext(db);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const currentTurn = (await getGameStateCore(db))?.currentTurn ?? 0;
  const headVoteRows = [...tally.entries()]
    .map(([candidateCharacterId, weight]) => ({
      candidateCharacterId,
      name: nameById.get(candidateCharacterId) ?? "Member",
      weight,
      share: totalPower > 0 ? weight / totalPower : 0,
    }))
    .sort((a, b) => b.weight - a.weight);

  let myCorporationRows: Array<{
    corporationId: string;
    name: string;
    liquidCapital: number;
    countryId: string;
    targetForGroup: {
      mode: "fixed" | "percent";
      amount: number;
      percent: number;
    } | null;
    contributed: number;
    share: number;
  }> = [];
  if (myCorporations.length > 0) {
    const corpIds = myCorporations.map((corp) => corp._id);
    const [targets, corpContributions] = await Promise.all([
      politicalCorporationTargetsCollection(db)
        .find({ corporationId: { $in: corpIds }, groupId: group._id })
        .toArray(),
      politicalGroupContributionsCollection(db)
        .find({
          groupId: group._id,
          contributorKind: "corporation",
          contributorId: { $in: corpIds },
        })
        .toArray(),
    ]);
    const targetByCorp = new Map(
      targets.map((target) => [target.corporationId.toString(), target])
    );
    const contributionByCorp = new Map<string, number>();
    for (const entry of corpContributions) {
      contributionByCorp.set(entry.contributorId.toString(), entry.totalContributed);
    }
    myCorporationRows = myCorporations.map((corp) => {
      const target = targetByCorp.get(corp._id.toString());
      return {
        corporationId: corp._id.toString(),
        name: corp.name,
        liquidCapital: corp.liquidCapital,
        countryId: corp.countryId,
        targetForGroup: target
          ? { mode: target.mode, amount: target.amount, percent: target.percent }
          : null,
        contributed: contributionByCorp.get(corp._id.toString()) ?? 0,
        share: shareByKey.get(`corporation:${corp._id.toString()}`) ?? 0,
      };
    });
  }

  return {
    group: {
      id: group._id.toString(),
      sourceKey: group.sourceKey,
      name: group.name,
      kind: group.kind,
      policyArea: group.policyArea,
      description: group.description ?? null,
      countryId: group.countryId,
      sponsorPartyId: group.sponsorPartyId ?? null,
      sponsorUnionId: group.sponsorUnionId?.toString() ?? null,
      createdByCharacterId: group.createdByCharacterId?.toString() ?? null,
      headCharacterId: group.headCharacterId?.toString() ?? null,
      headName: group.headCharacterId
        ? (nameById.get(group.headCharacterId.toString()) ?? null)
        : null,
      treasury: group.treasury,
      actionBudget: group.actionBudget,
      disbursementPct: group.disbursementPct,
      scrutiny: group.scrutiny,
      restricted: isRestrictedAtTurn(group.restrictedUntilTurn, currentTurn),
      restrictedUntilTurn: group.restrictedUntilTurn ?? null,
      unallocatedReceipts: group.unallocatedReceipts,
      alignedSectorTypes: group.alignedSectorTypes ?? [],
      sponsored: isSponsoredGroup(group.kind),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    },
    rules: {
      enabled: rules.enabled,
      localPerAnchor,
      minContribution: anchorToLocalAmount(rules.minContributionAnchor, localPerAnchor),
      maxContribution: anchorToLocalAmount(rules.maxContributionAnchor, localPerAnchor),
      perRaceSpendCap: anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor),
      minSwayOffer: anchorToLocalAmount(rules.minSwayOfferAnchor, localPerAnchor),
      maxSwayOffer: anchorToLocalAmount(rules.maxSwayOfferAnchor, localPerAnchor),
      maxSwayOffersPerBill: rules.maxSwayOffersPerBill,
      scrutinyThreshold: rules.scrutinyThreshold,
      relationshipMinForOffer: rules.relationshipMinForOffer,
      headChangeThreshold: rules.headChangeThreshold,
      maxDisbursementPct: rules.maxDisbursementPct,
    },
    currentTurn,
    viewer: viewerCharacterId
      ? {
          characterId: viewerCharacterId.toString(),
          isMember: Boolean(viewerMembership),
          isHead: isPoliticalGroupHead(group, viewerCharacterId),
          contribution: contributions
            .filter(
              (entry) =>
                entry.contributorKind === "character" &&
                entry.contributorId.equals(viewerCharacterId)
            )
            .map((entry) => ({
              amount: entry.totalContributed,
              share: shareByKey.get(`character:${viewerCharacterId.toString()}`) ?? 0,
            }))[0] ?? { amount: 0, share: 0 },
          corporations: myCorporationRows,
        }
      : null,
    contributions: contributions.map((entry) => ({
      kind: entry.contributorKind,
      id: entry.contributorId.toString(),
      name: entry.contributorName,
      amount: entry.totalContributed,
      share: shareByKey.get(`${entry.contributorKind}:${entry.contributorId.toString()}`) ?? 0,
      lastTurn: entry.lastContributionTurn,
    })),
    members: memberships.map((member) => ({
      characterId: member.characterId.toString(),
      name: nameById.get(member.characterId.toString()) ?? member.characterName,
      joinedTurn: member.joinedTurn,
    })),
    ledger: ledger.map((entry) => ({
      id: entry._id.toString(),
      turn: entry.turn,
      createdAt: entry.createdAt,
      type: entry.type,
      direction: entry.direction,
      amount: entry.amount,
      actorKind: entry.actorKind ?? null,
      actorName: entry.actorName ?? null,
      targetKind: entry.targetKind ?? null,
      targetName: entry.targetName ?? null,
      billId: entry.billId?.toString() ?? null,
      electionId: entry.electionId?.toString() ?? null,
      candidateId: entry.candidateId?.toString() ?? null,
      memo: entry.memo ?? null,
    })),
    headVotes: {
      currentHeadCharacterId: group.headCharacterId?.toString() ?? null,
      winnerCharacterId: winner,
      totalVotingPower: totalPower,
      candidates: headVoteRows,
    },
  };
}
