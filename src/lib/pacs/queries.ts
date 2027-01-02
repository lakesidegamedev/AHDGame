import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { PoliticalGroup } from "@/lib/db/types/politicalGroup";
import {
  billSwayOffersCollection,
  politicalCorporationTargetsCollection,
  politicalGroupContributionsCollection,
  politicalGroupHeadVotesCollection,
  politicalGroupLedgerCollection,
  politicalGroupMembershipsCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { getGameStateCore } from "@/lib/gameState";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { localCampaignBalance } from "@/lib/currency/campaignBalance";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { findPoliticalGroup, isPoliticalGroupHead } from "./access";
import { loadCountryPacContributionLaw } from "./contributionLaws";
import { establishedGroupLogoUrl } from "./logos";
import { loadPacPriceContext, pacLocalPerAnchor } from "./pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "./rules/config";
import { lastOfficeExitTurn } from "@/lib/careerPosts/rules";
import { PAC_CONTRIBUTION_CYCLE_TURNS, pacCoolingOffEndsTurn } from "./rules/contributionLaws";
import { votingPowerShares, type ContributionWeight } from "./rules/contributions";
import { headVoteTally, totalVotingPower, winningHeadCandidate } from "./rules/governance";
import { isRestrictedAtTurn } from "./rules/scrutiny";
import { isSponsoredGroup, partySponsorHead, unionSponsorHead } from "./sponsorControl";
import { listGroupSwayOffers } from "./commands/sway";

export interface PacRecipientRow {
  key: string;
  kind: "character" | "npp" | "candidate";
  id: string | null;
  name: string;
  category: "ad_support" | "ad_oppose" | "lobbying" | "payout";
  amount: number;
  count: number;
  lastTurn: number;
  detail: string | null;
  billId: string | null;
}

export interface PacMoneySummary {
  totalRaised: number;
  totalSpent: number;
  adsSpent: number;
  lobbyingSpent: number;
  payoutsPaid: number;
  pendingOffersTotal: number;
}

const COMMITTED_SWAY_STATUSES = new Set(["active", "completed", "broken"]);

interface LedgerMoneyInput {
  type: string;
  amount: number;
  turn: number;
  targetKind?: string | null;
  targetId?: string | null;
  targetName?: string | null;
  candidateId?: string | null;
  memo?: string | null;
}

interface SwayMoneyInput {
  targetKind: "character" | "npp";
  targetId: string;
  targetName: string;
  amount: number;
  status: string;
  createdTurn: number;
  resolvedTurn: number | null;
  billId: string;
  billTitle: string;
}

function summarizePacMoneyFlow(
  contributionsTotal: number,
  ledgerRows: readonly LedgerMoneyInput[],
  swayOffers: readonly SwayMoneyInput[]
): { summary: PacMoneySummary; recipients: PacRecipientRow[] } {
  let otherIncome = 0;
  let adsSpent = 0;
  let payoutsPaid = 0;
  let lobbyingSpent = 0;
  let pendingOffersTotal = 0;

  const recipientMap = new Map<string, PacRecipientRow>();
  const addRecipient = (entry: Omit<PacRecipientRow, "key"> & { key: string }) => {
    const prev = recipientMap.get(entry.key);
    if (!prev) {
      recipientMap.set(entry.key, { ...entry });
      return;
    }
    prev.amount += entry.amount;
    prev.count += entry.count;
    if (entry.lastTurn > prev.lastTurn) {
      prev.lastTurn = entry.lastTurn;
      if (entry.detail) prev.detail = entry.detail;
      if (entry.billId) prev.billId = entry.billId;
    }
    if (prev.count > 1 && prev.category === "lobbying") {
      prev.detail = `${prev.count} bills`;
    }
  };

  for (const row of ledgerRows) {
    if (row.type === "npp_affiliate_income" || row.type === "sponsor_gift") {
      otherIncome += row.amount;
      continue;
    }
    if (row.type === "ad_spend") {
      adsSpent += row.amount;
      const isOppose = (row.memo ?? "").toLowerCase().startsWith("oppose");
      const category = isOppose ? "ad_oppose" : "ad_support";
      const targetId = row.candidateId ?? row.targetId ?? null;
      const targetName = row.targetName ?? "Candidate";
      addRecipient({
        key: `${category}:${targetId ?? targetName}`,
        kind: "candidate",
        id: targetId,
        name: targetName,
        category,
        amount: row.amount,
        count: 1,
        lastTurn: row.turn,
        detail: isOppose ? "Oppose ads" : "Support ads",
        billId: null,
      });
      continue;
    }
    if (row.type === "disbursement") {
      payoutsPaid += row.amount;
      const targetId = row.targetId ?? null;
      const targetName = row.targetName ?? "Member";
      addRecipient({
        key: `payout:${targetId ?? targetName}`,
        kind: "character",
        id: targetId,
        name: targetName,
        category: "payout",
        amount: row.amount,
        count: 1,
        lastTurn: row.turn,
        detail: "Member payout",
        billId: null,
      });
    }
  }

  for (const offer of swayOffers) {
    if (offer.status === "pending") {
      pendingOffersTotal += offer.amount;
      continue;
    }
    if (!COMMITTED_SWAY_STATUSES.has(offer.status)) continue;
    lobbyingSpent += offer.amount;
    addRecipient({
      key: `lobbying:${offer.targetKind}:${offer.targetId}`,
      kind: offer.targetKind,
      id: offer.targetId,
      name: offer.targetName,
      category: "lobbying",
      amount: offer.amount,
      count: 1,
      lastTurn: offer.resolvedTurn ?? offer.createdTurn,
      detail: offer.billTitle,
      billId: offer.billId,
    });
  }

  const recipients = [...recipientMap.values()].sort(
    (a, b) => b.amount - a.amount || b.lastTurn - a.lastTurn
  );

  return {
    summary: {
      totalRaised: contributionsTotal + otherIncome,
      totalSpent: adsSpent + lobbyingSpent + payoutsPaid,
      adsSpent,
      lobbyingSpent,
      payoutsPaid,
      pendingOffersTotal,
    },
    recipients,
  };
}

export interface PoliticalGroupSponsor {
  kind: "party" | "union";
  id: string;
  name: string;
  href: string;
  color: string | null;
  logoUrl: string | null;
  sectorType: string | null;
}

/** A sponsor's own money, and who may give it to the PAC. Never sent to other viewers. */
interface SponsorFunds {
  treasury: number;
  spenders: ObjectId[];
}

async function loadPoliticalGroupSponsors(
  db: Db,
  groups: readonly PoliticalGroup[]
): Promise<{
  sponsors: Map<string, PoliticalGroupSponsor>;
  sponsorHeads: Map<string, ObjectId | null>;
  sponsorFunds: Map<string, SponsorFunds>;
}> {
  const sponsors = new Map<string, PoliticalGroupSponsor>();
  const sponsorHeads = new Map<string, ObjectId | null>();
  const sponsorFunds = new Map<string, SponsorFunds>();
  const partyGroups = groups.filter(
    (group) => group.kind === "party" && Boolean(group.sponsorPartyId)
  );
  const unionGroups = groups.filter(
    (group) => group.kind === "union" && Boolean(group.sponsorUnionId)
  );
  if (partyGroups.length === 0 && unionGroups.length === 0) {
    return { sponsors, sponsorHeads, sponsorFunds };
  }

  const partyCountries = [...new Set(partyGroups.map((group) => group.countryId))];
  const partySequentialIds = [
    ...new Set(
      partyGroups.map((group) => Number(group.sponsorPartyId)).filter((id) => Number.isFinite(id))
    ),
  ];
  const unionIds = unionGroups
    .map((group) => group.sponsorUnionId)
    .filter((id): id is ObjectId => Boolean(id));
  const [parties, unions] = await Promise.all([
    partySequentialIds.length > 0
      ? politicalPartiesCollection(db)
          .find(
            {
              countryId: { $in: partyCountries },
              sequentialId: { $in: partySequentialIds },
            },
            {
              projection: {
                _id: 1,
                sequentialId: 1,
                countryId: 1,
                name: 1,
                color: 1,
                logoUrl: 1,
                chairId: 1,
                viceChairId: 1,
                treasurerId: 1,
                treasury: 1,
              },
            }
          )
          .toArray()
      : [],
    unionIds.length > 0
      ? unionsCollection(db)
          .find(
            { _id: { $in: unionIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                logoUrl: 1,
                sectorType: 1,
                ownerId: 1,
                ownerType: 1,
                treasury: 1,
              },
            }
          )
          .toArray()
      : [],
  ]);
  const partyByKey = new Map(
    parties.map((party) => [`${party.countryId}:${party.sequentialId}`, party])
  );
  const unionById = new Map(unions.map((union) => [union._id.toString(), union]));

  for (const group of groups) {
    if (group.kind === "party" && group.sponsorPartyId) {
      const party = partyByKey.get(`${group.countryId}:${Number(group.sponsorPartyId)}`);
      if (!party) continue;
      sponsors.set(group._id.toString(), {
        kind: "party",
        id: String(party.sequentialId),
        name: party.name,
        href: `/country/${group.countryId.toLowerCase()}/parties/${party.sequentialId}`,
        color: party.color ?? null,
        logoUrl: party.logoUrl ?? null,
        sectorType: null,
      });
      sponsorHeads.set(group._id.toString(), partySponsorHead(party));
      sponsorFunds.set(group._id.toString(), {
        treasury: party.treasury ?? 0,
        spenders: [party.chairId, party.viceChairId, party.treasurerId].filter((seat) => !!seat),
      });
    } else if (group.kind === "union" && group.sponsorUnionId) {
      const union = unionById.get(group.sponsorUnionId.toString());
      if (!union) continue;
      sponsors.set(group._id.toString(), {
        kind: "union",
        id: union._id.toString(),
        name: union.name,
        href: `/unions/${union._id.toString()}`,
        color: null,
        logoUrl: union.logoUrl ?? null,
        sectorType: union.sectorType ?? null,
      });
      sponsorHeads.set(group._id.toString(), unionSponsorHead(union));
      const leader = unionSponsorHead(union);
      sponsorFunds.set(group._id.toString(), {
        treasury: union.treasury ?? 0,
        spenders: leader ? [leader] : [],
      });
    }
  }
  return { sponsors, sponsorHeads, sponsorFunds };
}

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
  const [
    headCharacters,
    membershipCounts,
    contributionRows,
    ledgerFlowRows,
    swayOfferRows,
    viewerMembership,
  ] = await Promise.all([
    headIds.length
      ? charactersCollection(db)
          .find(
            { _id: { $in: headIds } },
            { projection: { _id: 1, name: 1, avatarUrl: 1, borderKey: 1, tintColor: 1 } }
          )
          .toArray()
      : [],
    politicalGroupMembershipsCollection(db)
      .aggregate<{ _id: ObjectId; count: number }>([
        { $match: { groupId: { $in: groupIds } } },
        { $group: { _id: "$groupId", count: { $sum: 1 } } },
      ])
      .toArray(),
    politicalGroupContributionsCollection(db)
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
      .sort({ totalContributed: -1 })
      .toArray(),
    politicalGroupLedgerCollection(db)
      .find(
        {
          groupId: { $in: groupIds },
          type: { $in: ["ad_spend", "disbursement", "npp_affiliate_income", "sponsor_gift"] },
        },
        {
          projection: {
            groupId: 1,
            type: 1,
            amount: 1,
            turn: 1,
            targetKind: 1,
            targetId: 1,
            targetName: 1,
            candidateId: 1,
            memo: 1,
          },
        }
      )
      .toArray(),
    billSwayOffersCollection(db)
      .find(
        {
          groupId: { $in: groupIds },
          status: { $in: ["active", "completed", "broken", "pending"] },
        },
        {
          projection: {
            groupId: 1,
            targetKind: 1,
            targetId: 1,
            targetName: 1,
            amount: 1,
            status: 1,
            createdTurn: 1,
            resolvedTurn: 1,
            billId: 1,
          },
        }
      )
      .toArray(),
    viewerCharacterId
      ? politicalGroupMembershipsCollection(db).findOne(
          { characterId: viewerCharacterId },
          { projection: { groupId: 1 } }
        )
      : Promise.resolve(null),
  ]);
  const headById = new Map(headCharacters.map((row) => [row._id.toString(), row]));
  const memberCount = new Map(membershipCounts.map((row) => [row._id.toString(), row.count]));
  const contributionByGroup = new Map<
    string,
    {
      total: number;
      donors: number;
      topDonor: {
        kind: "character" | "corporation";
        id: string;
        name: string;
        amount: number;
      } | null;
    }
  >();
  for (const row of contributionRows) {
    const key = row.groupId.toString();
    const cur = contributionByGroup.get(key) ?? { total: 0, donors: 0, topDonor: null };
    cur.total += row.totalContributed;
    cur.donors += 1;
    if (!cur.topDonor || row.totalContributed > cur.topDonor.amount) {
      cur.topDonor = {
        kind: row.contributorKind,
        id: row.contributorId.toString(),
        name: row.contributorName,
        amount: row.totalContributed,
      };
    }
    contributionByGroup.set(key, cur);
  }
  const ledgerByGroup = new Map<string, LedgerMoneyInput[]>();
  for (const row of ledgerFlowRows) {
    const key = row.groupId.toString();
    const list = ledgerByGroup.get(key) ?? [];
    list.push({
      type: row.type,
      amount: row.amount,
      turn: row.turn,
      targetKind: row.targetKind ?? null,
      targetId: row.targetId?.toString() ?? null,
      targetName: row.targetName ?? null,
      candidateId: row.candidateId?.toString() ?? null,
      memo: row.memo ?? null,
    });
    ledgerByGroup.set(key, list);
  }
  const swayByGroup = new Map<string, SwayMoneyInput[]>();
  for (const offer of swayOfferRows) {
    const key = offer.groupId.toString();
    const list = swayByGroup.get(key) ?? [];
    list.push({
      targetKind: offer.targetKind,
      targetId: offer.targetId.toString(),
      targetName: offer.targetName,
      amount: offer.amount,
      status: offer.status,
      createdTurn: offer.createdTurn,
      resolvedTurn: offer.resolvedTurn ?? null,
      billId: offer.billId.toString(),
      billTitle: "",
    });
    swayByGroup.set(key, list);
  }
  const [currentTurn, sponsorData] = await Promise.all([
    getGameStateCore(db).then((state) => state?.currentTurn ?? 0),
    loadPoliticalGroupSponsors(db, groups),
  ]);
  const sponsorsByGroup = sponsorData.sponsors;
  return groups.map((group) => {
    const rules = pacRulesForCountry(group.countryId);
    const gid = group._id.toString();
    const contribStats = contributionByGroup.get(gid);
    const flow = summarizePacMoneyFlow(
      contribStats?.total ?? 0,
      ledgerByGroup.get(gid) ?? [],
      swayByGroup.get(gid) ?? []
    );
    const topRecipient = flow.recipients[0]
      ? {
          kind: flow.recipients[0].kind,
          id: flow.recipients[0].id,
          name: flow.recipients[0].name,
          category: flow.recipients[0].category,
          amount: flow.recipients[0].amount,
        }
      : null;
    return {
      id: gid,
      sourceKey: group.sourceKey,
      logoUrl: establishedGroupLogoUrl(group.sourceKey, group.name),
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
        ? (headById.get(group.headCharacterId.toString())?.name ?? null)
        : null,
      headAvatarUrl: group.headCharacterId
        ? (headById.get(group.headCharacterId.toString())?.avatarUrl ?? null)
        : null,
      headBorderKey: group.headCharacterId
        ? (headById.get(group.headCharacterId.toString())?.borderKey ?? null)
        : null,
      headTintColor: group.headCharacterId
        ? (headById.get(group.headCharacterId.toString())?.tintColor ?? null)
        : null,
      headHref: group.headCharacterId ? `/character/${group.headCharacterId.toString()}` : null,
      sponsor: sponsorsByGroup.get(gid) ?? null,
      memberCount: memberCount.get(gid) ?? 0,
      donorCount: contribStats?.donors ?? 0,
      votingPower: contribStats?.total ?? 0,
      totalRaised: flow.summary.totalRaised,
      totalSpent: flow.summary.totalSpent,
      topDonor: contribStats?.topDonor ?? null,
      topRecipient,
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
  let group = await findPoliticalGroup(db, groupId);
  const [
    contributions,
    memberships,
    ledger,
    moneyFlowLedger,
    headVotes,
    viewerMembershipAny,
    myCorporations,
    sponsorData,
    swayOffers,
  ] = await Promise.all([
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
    politicalGroupLedgerCollection(db)
      .find(
        {
          groupId: group._id,
          type: { $in: ["ad_spend", "disbursement", "npp_affiliate_income", "sponsor_gift"] },
        },
        {
          projection: {
            type: 1,
            amount: 1,
            turn: 1,
            targetKind: 1,
            targetId: 1,
            targetName: 1,
            candidateId: 1,
            memo: 1,
          },
        }
      )
      .toArray(),
    politicalGroupHeadVotesCollection(db).find({ groupId: group._id }).toArray(),
    viewerCharacterId
      ? politicalGroupMembershipsCollection(db).findOne(
          { characterId: viewerCharacterId },
          { projection: { groupId: 1 } }
        )
      : Promise.resolve(null),
    viewerCharacterId
      ? corporationsCollection(db)
          .find(
            {
              ceoId: viewerCharacterId,
              countryId: group.countryId,
              $or: [{ ceoType: "character" }, { ceoType: { $exists: false } }],
            },
            { projection: { _id: 1, name: 1, liquidCapital: 1, countryId: 1 } }
          )
          .limit(25)
          .toArray()
      : Promise.resolve([]),
    loadPoliticalGroupSponsors(db, [group]),
    listGroupSwayOffers(db, group._id),
  ]);
  const sponsorsByGroup = sponsorData.sponsors;
  if (isSponsoredGroup(group.kind) && sponsorData.sponsorHeads.has(group._id.toString())) {
    const liveHead = sponsorData.sponsorHeads.get(group._id.toString()) ?? null;
    if ((liveHead?.toString() ?? null) !== (group.headCharacterId?.toString() ?? null)) {
      await politicalGroupsCollection(db).updateOne(
        { _id: group._id },
        { $set: { headCharacterId: liveHead, updatedAt: new Date() } }
      );
      group = { ...group, headCharacterId: liveHead };
    }
  }
  const viewerIsMember = Boolean(viewerMembershipAny?.groupId.equals(group._id));
  const sponsorFunds = sponsorData.sponsorFunds.get(group._id.toString());
  const viewerMaySpend =
    viewerCharacterId != null &&
    sponsorFunds?.spenders.some((id) => id.equals(viewerCharacterId)) === true;
  const otherMembershipGroup =
    viewerMembershipAny && !viewerIsMember
      ? await politicalGroupsCollection(db).findOne(
          { _id: viewerMembershipAny.groupId },
          { projection: { _id: 1, name: 1 } }
        )
      : null;

  const allHeadIds = new Set<string>();
  if (group.headCharacterId) allHeadIds.add(group.headCharacterId.toString());
  for (const member of memberships) allHeadIds.add(member.characterId.toString());
  for (const vote of headVotes) allHeadIds.add(vote.candidateCharacterId.toString());
  for (const entry of contributions) {
    if (entry.contributorKind === "character") {
      allHeadIds.add(entry.contributorId.toString());
    }
  }
  const memberHeadIds = [...allHeadIds].map((id) => new ObjectId(id));
  const names = memberHeadIds.length
    ? await charactersCollection(db)
        .find(
          { _id: { $in: memberHeadIds } },
          { projection: { _id: 1, name: 1, avatarUrl: 1, borderKey: 1, tintColor: 1 } }
        )
        .toArray()
    : [];
  const characterById = new Map(names.map((row) => [row._id.toString(), row]));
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
  const [pricing, contributionLaw, gameStateCore, forex] = await Promise.all([
    loadPacPriceContext(db),
    loadCountryPacContributionLaw(db, group.countryId),
    getGameStateCore(db),
    isForexEnabled(),
  ]);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const currentTurn = gameStateCore?.currentTurn ?? 0;
  const minContributionLocal = anchorToLocalAmount(
    contributionLaw.minContributionAnchor,
    localPerAnchor
  );
  const maxContributionLocal = anchorToLocalAmount(
    contributionLaw.maxContributionAnchor,
    localPerAnchor
  );
  const perCycleCapLocal =
    contributionLaw.perCycleContributionCapAnchor != null
      ? anchorToLocalAmount(contributionLaw.perCycleContributionCapAnchor, localPerAnchor)
      : null;

  let viewerCampaignBalance = 0;
  let viewerPersonalBalance = 0;
  let viewerRemainingCycleCap: number | null = perCycleCapLocal;
  let viewerCoolingOffEndsTurn: number | null = null;
  if (viewerCharacterId) {
    const homeCurrency = COUNTRY_CURRENCY_MAP[group.countryId as CountryId] ?? "USD";
    const [viewerChar, usedCycleAgg] = await Promise.all([
      charactersCollection(db).findOne(
        { _id: viewerCharacterId },
        {
          projection: {
            funds: 1,
            cashOnHand: 1,
            currencyBalances: 1,
            currentOffice: 1,
            careerHistory: 1,
          },
        }
      ),
      perCycleCapLocal != null
        ? politicalGroupLedgerCollection(db)
            .aggregate<{ _id: null; used: number }>([
              {
                $match: {
                  countryId: group.countryId,
                  type: "contribution",
                  actorKind: "character",
                  actorId: viewerCharacterId,
                  turn: { $gte: Math.max(0, currentTurn - PAC_CONTRIBUTION_CYCLE_TURNS + 1) },
                },
              },
              {
                $group: {
                  _id: null,
                  used: { $sum: { $ifNull: ["$amount", 0] } },
                },
              },
            ])
            .toArray()
        : Promise.resolve([]),
    ]);
    if (viewerChar) {
      viewerCoolingOffEndsTurn = pacCoolingOffEndsTurn({
        coolingOffTurns: contributionLaw.coolingOffTurns,
        leftOfficeTurn: lastOfficeExitTurn(viewerChar),
        currentTurn,
      });
      viewerCampaignBalance = localCampaignBalance(viewerChar, forex);
      viewerPersonalBalance = forex
        ? (viewerChar.currencyBalances?.personal?.[homeCurrency] ?? 0)
        : (viewerChar.cashOnHand ?? 0);
    }
    if (perCycleCapLocal != null) {
      const used = usedCycleAgg[0]?.used ?? 0;
      viewerRemainingCycleCap = Math.max(0, perCycleCapLocal - used);
    }
  }
  const headVoteRows = [...tally.entries()]
    .map(([candidateCharacterId, weight]) => {
      const char = characterById.get(candidateCharacterId);
      return {
        candidateCharacterId,
        name: char?.name ?? "Member",
        avatarUrl: char?.avatarUrl ?? null,
        borderKey: char?.borderKey ?? null,
        tintColor: char?.tintColor ?? null,
        weight,
        share: totalPower > 0 ? weight / totalPower : 0,
      };
    })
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

  const viewerHeadVotes: Record<string, string> = {};
  if (viewerCharacterId) {
    const corpIdSet = new Set(myCorporationRows.map((corp) => corp.corporationId));
    for (const vote of headVotes) {
      if (vote.voterKind === "character" && vote.voterId.equals(viewerCharacterId)) {
        viewerHeadVotes.character = vote.candidateCharacterId.toString();
      } else if (vote.voterKind === "corporation" && corpIdSet.has(vote.voterId.toString())) {
        viewerHeadVotes[`corp:${vote.voterId.toString()}`] = vote.candidateCharacterId.toString();
      }
    }
  }

  const moneyFlow = summarizePacMoneyFlow(
    totalPower,
    moneyFlowLedger.map((entry) => ({
      type: entry.type,
      amount: entry.amount,
      turn: entry.turn,
      targetKind: entry.targetKind ?? null,
      targetId: entry.targetId?.toString() ?? null,
      targetName: entry.targetName ?? null,
      candidateId: entry.candidateId?.toString() ?? null,
      memo: entry.memo ?? null,
    })),
    swayOffers
  );

  return {
    group: {
      id: group._id.toString(),
      sourceKey: group.sourceKey,
      logoUrl: establishedGroupLogoUrl(group.sourceKey, group.name),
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
      headAvatarUrl: group.headCharacterId
        ? (characterById.get(group.headCharacterId.toString())?.avatarUrl ?? null)
        : null,
      headBorderKey: group.headCharacterId
        ? (characterById.get(group.headCharacterId.toString())?.borderKey ?? null)
        : null,
      headTintColor: group.headCharacterId
        ? (characterById.get(group.headCharacterId.toString())?.tintColor ?? null)
        : null,
      headHref: group.headCharacterId ? `/character/${group.headCharacterId.toString()}` : null,
      sponsor: sponsorsByGroup.get(group._id.toString()) ?? null,
      treasury: group.treasury,
      actionBudget: group.actionBudget,
      disbursementPct: group.disbursementPct,
      scrutiny: group.scrutiny,
      restricted: isRestrictedAtTurn(group.restrictedUntilTurn, currentTurn),
      restrictedUntilTurn: group.restrictedUntilTurn ?? null,
      unallocatedReceipts: group.unallocatedReceipts,
      raceSpend: group.raceSpend ?? {},
      alignedSectorTypes: group.alignedSectorTypes ?? [],
      sponsored: isSponsoredGroup(group.kind),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
    },
    rules: {
      enabled: rules.enabled,
      localPerAnchor,
      actionBudgetCap: rules.actionBudgetCap,
      actionBudgetRegenPerTurn: rules.actionBudgetRegenPerTurn,
      minContribution: minContributionLocal,
      maxContribution: maxContributionLocal,
      perCycleContributionCap: perCycleCapLocal,
      allowPersonalPacContributions: contributionLaw.allowPersonalPacContributions,
      allowCampaignFundPacContributions: contributionLaw.allowCampaignFundPacContributions,
      allowCorporatePacContributions: contributionLaw.allowCorporatePacContributions,
      coolingOffTurns: contributionLaw.coolingOffTurns ?? null,
      perRaceSpendCap: anchorToLocalAmount(rules.perRaceSpendCapAnchor, localPerAnchor),
      minSwayOffer: anchorToLocalAmount(rules.minSwayOfferAnchor, localPerAnchor),
      maxSwayOffer: anchorToLocalAmount(rules.maxSwayOfferAnchor, localPerAnchor),
      swayActionCost: rules.swayActionCost,
      maxSwayOffersPerBill: rules.maxSwayOffersPerBill,
      scrutinyPerAdAction: rules.scrutinyPerAdAction,
      scrutinyPerSwayOffer: rules.scrutinyPerSwayOffer,
      scrutinyThreshold: rules.scrutinyThreshold,
      scrutinyRestrictionTurns: rules.scrutinyRestrictionTurns,
      scrutinyDecayPerTurn: rules.scrutinyDecayPerTurn,
      corpTargetMax: anchorToLocalAmount(rules.corpTargetMaxAnchor, localPerAnchor),
      corpTargetPercentCap: rules.corpTargetPercentCap,
      relationshipMinForOffer: rules.relationshipMinForOffer,
      headChangeThreshold: rules.headChangeThreshold,
      maxDisbursementPct: rules.maxDisbursementPct,
    },
    currentTurn,
    viewer: viewerCharacterId
      ? {
          characterId: viewerCharacterId.toString(),
          isMember: viewerIsMember,
          isHead: isPoliticalGroupHead(group, viewerCharacterId),
          memberOfOtherGroup: otherMembershipGroup
            ? { id: otherMembershipGroup._id.toString(), name: otherMembershipGroup.name }
            : null,
          headVotes: viewerHeadVotes,
          campaignBalance: viewerCampaignBalance,
          personalBalance: viewerPersonalBalance,
          remainingCycleCap: viewerRemainingCycleCap,
          coolingOffEndsTurn: viewerCoolingOffEndsTurn,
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
          sponsorTreasury: viewerMaySpend ? (sponsorFunds?.treasury ?? null) : null,
        }
      : null,
    swayOffers,
    moneySummary: moneyFlow.summary,
    recipients: moneyFlow.recipients,
    contributions: contributions.map((entry) => {
      const char =
        entry.contributorKind === "character"
          ? characterById.get(entry.contributorId.toString())
          : undefined;
      return {
        kind: entry.contributorKind,
        id: entry.contributorId.toString(),
        name: entry.contributorName,
        avatarUrl: char?.avatarUrl ?? null,
        borderKey: char?.borderKey ?? null,
        tintColor: char?.tintColor ?? null,
        amount: entry.totalContributed,
        share: shareByKey.get(`${entry.contributorKind}:${entry.contributorId.toString()}`) ?? 0,
        lastTurn: entry.lastContributionTurn,
      };
    }),
    members: memberships.map((member) => {
      const char = characterById.get(member.characterId.toString());
      return {
        characterId: member.characterId.toString(),
        name: char?.name ?? member.characterName,
        avatarUrl: char?.avatarUrl ?? null,
        borderKey: char?.borderKey ?? null,
        tintColor: char?.tintColor ?? null,
        joinedTurn: member.joinedTurn,
      };
    }),
    ledger: ledger.map((entry) => ({
      id: entry._id.toString(),
      turn: entry.turn,
      createdAt: entry.createdAt,
      type: entry.type,
      direction: entry.direction,
      amount: entry.amount,
      actorKind: entry.actorKind ?? null,
      actorId: entry.actorId?.toString() ?? null,
      actorName: entry.actorName ?? null,
      targetKind: entry.targetKind ?? null,
      targetId: entry.targetId?.toString() ?? null,
      targetName: entry.targetName ?? null,
      billId: entry.billId?.toString() ?? null,
      citedBillId: entry.citedBillId?.toString() ?? null,
      citedBillTitle: entry.citedBillTitle ?? null,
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
