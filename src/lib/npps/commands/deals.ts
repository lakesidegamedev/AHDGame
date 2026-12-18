import { randomUUID } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type {
  NppDealAskKind,
  NppDealOfferKind,
  NppPoliticalDeal,
} from "@/lib/db/types/nppInfluence";
import { isSameCountry } from "@/lib/api/sameCountry";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  DEAL_COOLDOWN_TURNS,
  DEAL_FULFILL_ACTION_COST,
  DEAL_PROPOSE_ACTION_COST,
  DEFAULT_DEAL_DEADLINE_TURNS,
  MAX_ACTIVE_DEALS_PER_PLAYER,
  computePlayerDealReliability,
  evaluateDealOffer,
  evaluateDealSettlement,
} from "@/lib/nppAutonomy/v7/rules/nppDeals";
import { NPP_MEMORY_MAX_EVENTS } from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { billsCollection } from "@/lib/db/repositories/bills";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { cabinetNominationsCollection } from "@/lib/db/repositories/cabinetNominations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";
import {
  getEndorsementDecisionPhase,
  nppCanPlausiblyEndorseElection,
  upsertNppEndorsement,
} from "@/lib/nppEndorsements";

const ACTIVE_BILL_STATUSES = ["active", "active_both", "active_other", "veto_override"] as const;
const EXECUTIVE_OFFICE_TYPES = new Set([
  "president",
  "primeMinister",
  "chancellor",
  "premier",
  "governor",
  "ministerPresident",
]);

function computeOfferMatchesInterest(args: {
  offerKind: NppDealOfferKind;
  character: {
    homeState?: string;
    currentOffice?: { type: string } | null;
    policies?: { economic?: number };
  };
  npp: {
    homeState?: string;
    policies?: { economic?: number };
    personality?: { ambition?: number };
    ceoTrackRecord?: Record<string, unknown>;
  };
}): boolean {
  switch (args.offerKind) {
    case "regional_support":
      return Boolean(
        args.character.homeState &&
        args.npp.homeState &&
        args.character.homeState === args.npp.homeState
      );
    case "sector_policy":
      return (
        Object.keys(args.npp.ceoTrackRecord ?? {}).length > 0 ||
        Math.abs((args.npp.policies?.economic ?? 0) - (args.character.policies?.economic ?? 0)) <=
          1.5
      );
    case "cabinet_consideration":
      return (args.npp.personality?.ambition ?? 50) >= 60;
    case "future_bill_support":
      return Boolean(args.character.currentOffice);
  }
}

export async function getMyActiveNppDeals(
  db: Db,
  params: { characterId: ObjectId; countryId: CountryId }
) {
  const [enabled, gameStateDoc, allPlayerRels] = await Promise.all([
    nppAutonomyAtLeast(db, params.countryId, NPP_ENGINE_LEVEL),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    nppRelationshipsCollection(db)
      .find(
        { characterId: params.characterId },
        { projection: { nppId: 1, activeDeal: 1, dealsKept: 1, dealsBroken: 1 } }
      )
      .toArray(),
  ]);

  let totalKept = 0;
  let totalBroken = 0;
  const activeRows = [];
  for (const row of allPlayerRels) {
    totalKept += row.dealsKept ?? 0;
    totalBroken += row.dealsBroken ?? 0;
    if (row.activeDeal?.status === "active") {
      activeRows.push(row);
    }
  }

  const nppIds = activeRows.map((row) => row.nppId);
  const nppDocs =
    enabled && nppIds.length > 0
      ? await nppsCollection(db)
          .find(
            { _id: { $in: nppIds } },
            { projection: { _id: 1, sequentialId: 1, name: 1, party: 1, homeState: 1 } }
          )
          .toArray()
      : [];
  const nppById = new Map(nppDocs.map((doc) => [doc._id.toString(), doc]));

  const deals = enabled
    ? activeRows
        .map((row) => {
          const npp = nppById.get(row.nppId.toString());
          if (!npp || !row.activeDeal) return null;
          return {
            nppId: npp._id.toString(),
            nppSequentialId: npp.sequentialId ?? null,
            nppName: npp.name,
            nppParty: npp.party,
            nppHomeState: npp.homeState,
            deal: row.activeDeal,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
    : [];

  return {
    enabled,
    currentTurn: gameStateDoc?.currentTurn ?? 0,
    maxActiveDeals: MAX_ACTIVE_DEALS_PER_PLAYER,
    reliability: {
      score: computePlayerDealReliability(totalKept, totalBroken),
      kept: totalKept,
      broken: totalBroken,
    },
    deals,
  };
}

function formatElectionLabel(election: {
  electionType: string;
  state: string;
  electionYear?: number;
}): string {
  const yearPrefix = election.electionYear ? `${election.electionYear} ` : "";
  return `${yearPrefix}${election.state} ${election.electionType}`.trim();
}

export async function getNppDealsView(db: Db, params: { characterId: ObjectId; nppId: ObjectId }) {
  const relationshipKey = `${params.characterId.toString()}_${params.nppId.toString()}`;
  const [npp, character, relDoc, allPlayerRels, gameStateDoc] = await Promise.all([
    nppsCollection(db).findOne(
      { _id: params.nppId },
      {
        projection: {
          _id: 1,
          name: 1,
          countryId: 1,
          party: 1,
          homeState: 1,
          retiredAt: 1,
          currentOffice: 1,
        },
      }
    ),
    charactersCollection(db).findOne(
      { _id: params.characterId },
      { projection: { _id: 1, countryId: 1, party: 1 } }
    ),
    nppRelationshipsCollection(db).findOne({ _id: relationshipKey }),
    nppRelationshipsCollection(db)
      .find(
        { characterId: params.characterId },
        { projection: { activeDeal: 1, dealsKept: 1, dealsBroken: 1 } }
      )
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
  ]);

  if (!npp) return { error: "NPP not found", status: 404 as const };
  if (!character) return { error: "Character not found", status: 404 as const };
  if (!isSameCountry(character, npp)) {
    return { error: "Cannot negotiate deals across countries", status: 400 as const };
  }

  const countryId = (npp.countryId ?? "US") as CountryId;
  const enabled = await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL);
  const currentTurn = gameStateDoc?.currentTurn ?? 0;

  let totalKept = 0;
  let totalBroken = 0;
  let openDealCount = 0;
  for (const row of allPlayerRels) {
    totalKept += row.dealsKept ?? 0;
    totalBroken += row.dealsBroken ?? 0;
    if (row.activeDeal?.status === "active") openDealCount++;
  }

  const [openBills, playerCandidacies, nppCandidacies] = enabled
    ? await Promise.all([
        billsCollection(db)
          .find(
            {
              countryId,
              status: { $in: [...ACTIVE_BILL_STATUSES] },
            },
            { projection: { _id: 1, title: 1, status: 1 } }
          )
          .limit(12)
          .toArray(),
        !npp.retiredAt
          ? electionCandidatesCollection(db)
              .find(
                { characterId: params.characterId, status: "active" },
                { projection: { _id: 1, electionId: 1, party: 1 } }
              )
              .toArray()
          : Promise.resolve([]),
        !npp.retiredAt && !npp.currentOffice
          ? electionCandidatesCollection(db)
              .find(
                { nppId: params.nppId, status: "active" },
                { projection: { _id: 1, electionId: 1, party: 1 } }
              )
              .toArray()
          : Promise.resolve([]),
      ])
    : [[], [], []];

  const candidateElectionIds = [
    ...new Map(playerCandidacies.map((c) => [c.electionId.toString(), c.electionId])).values(),
  ];
  const activeElections =
    candidateElectionIds.length > 0
      ? await electionsCollection(db)
          .find(
            {
              _id: { $in: candidateElectionIds },
              countryId,
              status: { $in: ["upcoming", "active"] },
            },
            {
              projection: {
                _id: 1,
                countryId: 1,
                electionType: 1,
                state: 1,
                electionYear: 1,
                status: 1,
                primaryEndTurn: 1,
              },
            }
          )
          .toArray()
      : [];
  const electionById = new Map(activeElections.map((e) => [e._id.toString(), e]));
  const nppCandByElection = new Map(nppCandidacies.map((c) => [c.electionId.toString(), c]));

  const eligibleEndorsements: Array<{ id: string; label: string }> = [];
  const eligiblePrimaryWithdrawals: Array<{ id: string; label: string }> = [];
  for (const cand of playerCandidacies) {
    const election = electionById.get(cand.electionId.toString());
    if (!election) continue;
    const label = formatElectionLabel(election);
    if (nppCanPlausiblyEndorseElection(npp, election)) {
      eligibleEndorsements.push({ id: cand._id.toString(), label });
    }
    const rival = nppCandByElection.get(cand.electionId.toString());
    const inPrimaryWindow =
      typeof election.primaryEndTurn !== "number" || currentTurn < election.primaryEndTurn;
    if (rival && rival.party === cand.party && inPrimaryWindow) {
      eligiblePrimaryWithdrawals.push({ id: election._id.toString(), label });
    }
  }

  return {
    enabled,
    currentTurn,
    activeDeal: relDoc?.activeDeal?.status === "active" ? relDoc.activeDeal : null,
    openDealCount,
    maxActiveDeals: MAX_ACTIVE_DEALS_PER_PLAYER,
    reliability: {
      score: computePlayerDealReliability(totalKept, totalBroken),
      kept: totalKept,
      broken: totalBroken,
    },
    eligibleBills: openBills.map((b) => ({
      id: b._id.toString(),
      title: b.title ?? "Untitled bill",
    })),
    eligibleEndorsements,
    eligiblePrimaryWithdrawals,
  };
}

export async function proposeNppDeal(
  db: Db,
  params: {
    characterId: ObjectId;
    nppId: ObjectId;
    askKind: NppDealAskKind;
    askTargetId: string;
    askDirection?: "for" | "against";
    offerKind: NppDealOfferKind;
    offerLabel: string;
  }
) {
  const relationshipKey = `${params.characterId.toString()}_${params.nppId.toString()}`;
  const [npp, character, relDoc, allPlayerRels, gameStateDoc] = await Promise.all([
    nppsCollection(db).findOne(
      { _id: params.nppId },
      {
        projection: {
          _id: 1,
          name: 1,
          countryId: 1,
          party: 1,
          homeState: 1,
          retiredAt: 1,
          personality: 1,
          policies: 1,
          politicalMemory: 1,
          currentOffice: 1,
          ceoTrackRecord: 1,
        },
      }
    ),
    charactersCollection(db).findOne(
      { _id: params.characterId },
      {
        projection: {
          _id: 1,
          countryId: 1,
          party: 1,
          homeState: 1,
          currentOffice: 1,
          policies: 1,
          actions: 1,
        },
      }
    ),
    nppRelationshipsCollection(db).findOne({ _id: relationshipKey }),
    nppRelationshipsCollection(db)
      .find(
        { characterId: params.characterId },
        { projection: { activeDeal: 1, dealsKept: 1, dealsBroken: 1 } }
      )
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
  ]);

  if (!npp) return { error: "NPP not found", status: 404 as const };
  if (!character) return { error: "Character not found", status: 404 as const };
  if (npp.retiredAt)
    return { error: "Cannot negotiate with a retired politician", status: 400 as const };
  if (!isSameCountry(character, npp)) {
    return { error: "Cannot negotiate deals across countries", status: 400 as const };
  }

  const countryId = (npp.countryId ?? "US") as CountryId;
  if (!(await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL))) {
    return {
      error: "Reciprocal political deals require NPP autonomy v7 in this world",
      status: 400 as const,
    };
  }

  if (relDoc?.activeDeal?.status === "active") {
    return {
      error: "You already have an active deal with this politician",
      status: 409 as const,
    };
  }

  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  if (
    typeof relDoc?.lastDealSettledTurn === "number" &&
    currentTurn - relDoc.lastDealSettledTurn < DEAL_COOLDOWN_TURNS
  ) {
    const remaining = DEAL_COOLDOWN_TURNS - (currentTurn - relDoc.lastDealSettledTurn);
    return {
      error: `Wait ${remaining} more turn${remaining === 1 ? "" : "s"} before negotiating another deal with this politician`,
      status: 400 as const,
    };
  }

  if (
    params.offerKind === "cabinet_consideration" &&
    (!character.currentOffice || !EXECUTIVE_OFFICE_TYPES.has(character.currentOffice.type))
  ) {
    return {
      error: "Only a sitting executive can offer cabinet consideration",
      status: 400 as const,
    };
  }

  let totalKept = 0;
  let totalBroken = 0;
  let openDealCount = 0;
  for (const row of allPlayerRels) {
    totalKept += row.dealsKept ?? 0;
    totalBroken += row.dealsBroken ?? 0;
    if (row.activeDeal?.status === "active") openDealCount++;
  }
  if (openDealCount >= MAX_ACTIVE_DEALS_PER_PLAYER) {
    return {
      error: `You can hold at most ${MAX_ACTIVE_DEALS_PER_PLAYER} active political deals at once`,
      status: 400 as const,
    };
  }

  let askLabel = "Political commitment";
  let ideologyPain = 20;
  let endorsementTarget: {
    candidacy: Awaited<ReturnType<ReturnType<typeof electionCandidatesCollection>["findOne"]>>;
    election: Awaited<ReturnType<ReturnType<typeof electionsCollection>["findOne"]>>;
  } | null = null;
  let withdrawCandidateId: ObjectId | null = null;

  if (params.askKind === "bill_vote") {
    if (!ObjectId.isValid(params.askTargetId)) {
      return { error: "Invalid bill ID", status: 400 as const };
    }
    const [bill, seatedOfficial] = await Promise.all([
      billsCollection(db).findOne(
        {
          _id: new ObjectId(params.askTargetId),
          countryId,
          status: { $in: [...ACTIVE_BILL_STATUSES] },
        },
        { projection: { _id: 1, title: 1, status: 1, provisions: 1 } }
      ),
      electedOfficialsCollection(db).findOne(
        { nppId: params.nppId, countryId },
        { projection: { _id: 1 } }
      ),
    ]);
    if (!bill) return { error: "Active bill not found in this country", status: 404 as const };
    if (!seatedOfficial) {
      return {
        error: "This politician does not currently hold a legislative seat to vote on bills",
        status: 400 as const,
      };
    }
    const dir = params.askDirection ?? "for";
    askLabel = `Vote ${dir.toUpperCase()} on ${(bill.title ?? "bill").slice(0, 60)}`;
    const econGap = Math.abs((npp.policies?.economic ?? 0) - (character.policies?.economic ?? 0));
    ideologyPain = Math.min(95, Math.round(econGap * 14));
  } else if (params.askKind === "endorsement") {
    if (!ObjectId.isValid(params.askTargetId)) {
      return { error: "Invalid candidacy ID", status: 400 as const };
    }
    const candidacy = await electionCandidatesCollection(db).findOne({
      _id: new ObjectId(params.askTargetId),
      characterId: params.characterId,
      status: "active",
    });
    if (!candidacy || candidacy.isNPP) {
      return { error: "Active player candidacy not found", status: 404 as const };
    }
    const election = await electionsCollection(db).findOne({
      _id: candidacy.electionId,
      countryId,
      status: { $in: ["upcoming", "active"] },
    });
    if (!election || !nppCanPlausiblyEndorseElection(npp, election)) {
      return {
        error: "This politician cannot endorse the selected election",
        status: 400 as const,
      };
    }
    endorsementTarget = { candidacy, election };
    askLabel = `Endorse your campaign in ${formatElectionLabel(election)}`.slice(0, 80);
    const econGap = Math.abs((npp.policies?.economic ?? 0) - (character.policies?.economic ?? 0));
    ideologyPain = Math.min(80, Math.round(econGap * 12));
  } else {
    if (!ObjectId.isValid(params.askTargetId)) {
      return { error: "Invalid election ID", status: 400 as const };
    }
    const electionOid = new ObjectId(params.askTargetId);
    const [election, playerCand, nppCand] = await Promise.all([
      electionsCollection(db).findOne({
        _id: electionOid,
        countryId,
        status: { $in: ["upcoming", "active"] },
      }),
      electionCandidatesCollection(db).findOne(
        { electionId: electionOid, characterId: params.characterId, status: "active" },
        { projection: { _id: 1, party: 1 } }
      ),
      electionCandidatesCollection(db).findOne(
        { electionId: electionOid, nppId: params.nppId, status: "active" },
        { projection: { _id: 1, party: 1 } }
      ),
    ]);
    if (!election || !playerCand || !nppCand || playerCand.party !== nppCand.party) {
      return {
        error: "No shared contested primary found with this politician",
        status: 400 as const,
      };
    }
    if (typeof election.primaryEndTurn === "number" && currentTurn >= election.primaryEndTurn) {
      return { error: "Primary withdrawal window has closed for this race", status: 400 as const };
    }
    withdrawCandidateId = nppCand._id;
    askLabel = `Withdraw from ${formatElectionLabel(election)} primary`.slice(0, 80);
    ideologyPain = 35;
  }

  // Deduct 1 AP atomically to prevent spam-probing deal acceptance thresholds.
  const charged = await charactersCollection(db).findOneAndUpdate(
    { _id: params.characterId, actions: { $gte: DEAL_PROPOSE_ACTION_COST } },
    { $inc: { actions: -DEAL_PROPOSE_ACTION_COST } },
    { projection: { _id: 1 } }
  );
  if (!charged) {
    return {
      error: `You need at least ${DEAL_PROPOSE_ACTION_COST} Action Point to negotiate a political deal`,
      status: 400 as const,
    };
  }

  const evaluation = evaluateDealOffer({
    npp,
    characterId: params.characterId.toString(),
    askKind: params.askKind,
    offerKind: params.offerKind,
    ideologyPain,
    offerMatchesInterest: computeOfferMatchesInterest({
      offerKind: params.offerKind,
      character,
      npp,
    }),
    relationshipScore: relDoc?.relationshipScore ?? 0,
    playerReliability: computePlayerDealReliability(totalKept, totalBroken),
    currentTurn,
    isDefendingIncumbent: !!npp.currentOffice,
  });

  if (!evaluation.accepted) {
    return {
      accepted: false as const,
      reason: evaluation.reason,
      score: evaluation.score,
    };
  }

  const now = new Date();
  let immediateDelivery = false;
  if (
    params.askKind === "endorsement" &&
    endorsementTarget?.candidacy &&
    endorsementTarget.election
  ) {
    const candidateCountAtDecision = await electionCandidatesCollection(db).countDocuments({
      electionId: endorsementTarget.election._id,
      status: "active",
    });
    const fullNpp = await nppsCollection(db).findOne({ _id: params.nppId });
    if (fullNpp) {
      await upsertNppEndorsement(db, {
        npp: fullNpp,
        candidate: endorsementTarget.candidacy,
        source: "arranged",
        now,
        currentTurn,
        candidateCountAtDecision,
        electionPhaseAtDecision: getEndorsementDecisionPhase(
          endorsementTarget.election,
          currentTurn,
          now
        ),
        arrangedBy: params.characterId,
        arrangedByParty: character.party,
      });
      immediateDelivery = true;
    }
  } else if (params.askKind === "primary_withdraw" && withdrawCandidateId) {
    const withdrawn = await electionCandidatesCollection(db).updateOne(
      { _id: withdrawCandidateId, status: "active" },
      { $set: { status: "withdrawn", updatedAt: now } }
    );
    immediateDelivery = withdrawn.modifiedCount > 0;
  }

  const deal: NppPoliticalDeal = {
    id: randomUUID(),
    askKind: params.askKind,
    askTargetId: params.askTargetId,
    ...(params.askDirection ? { askDirection: params.askDirection } : {}),
    askLabel,
    offerKind: params.offerKind,
    offerLabel: params.offerLabel.trim().slice(0, 120),
    createdTurn: currentTurn,
    createdAt: now,
    deadlineTurn: currentTurn + DEFAULT_DEAL_DEADLINE_TURNS,
    nppDelivered: immediateDelivery,
    playerDelivered: false,
    status: "active",
  };

  await nppRelationshipsCollection(db).updateOne(
    { _id: relationshipKey },
    {
      $set: {
        activeDeal: deal,
        updatedAt: now,
      },
      $setOnInsert: {
        characterId: params.characterId,
        nppId: params.nppId,
        relationshipScore: 0,
        totalAttempts: 0,
        successfulAttempts: 0,
        lastAttemptTurn: currentTurn,
        createdAt: now,
      },
    },
    { upsert: true }
  );

  return {
    accepted: true as const,
    reason: evaluation.reason,
    deal,
  };
}

async function verifyPlayerFulfillmentEvidence(
  db: Db,
  args: {
    deal: NppPoliticalDeal;
    characterId: ObjectId;
    nppId: ObjectId;
    nppParty: string;
    countryId: CountryId;
    currentTurn: number;
  }
): Promise<{ ok: true; spentActions: number } | { ok: false; error: string }> {
  const sinceDate = args.deal.createdAt ?? new Date(0);

  if (args.deal.offerKind === "future_bill_support") {
    const charKey = args.characterId.toString();
    const nppKey = `npp_${args.nppId.toString()}`;
    const excludedBillId = ObjectId.isValid(args.deal.askTargetId)
      ? new ObjectId(args.deal.askTargetId)
      : null;
    const matchBill = await billsCollection(db).findOne(
      {
        countryId: args.countryId,
        ...(excludedBillId ? { _id: { $ne: excludedBillId } } : {}),
        updatedAt: { $gte: sinceDate },
        $and: [
          {
            $or: [
              { [`votes.${charKey}`]: "for" },
              { [`otherChamberVotes.${charKey}`]: "for" },
              { [`overrideVotes.${charKey}`]: "for" },
            ],
          },
          {
            $or: [
              { sponsorParty: args.nppParty },
              { [`votes.${nppKey}`]: "for" },
              { [`otherChamberVotes.${nppKey}`]: "for" },
            ],
          },
        ],
      },
      { projection: { _id: 1 } }
    );
    if (!matchBill) {
      return {
        ok: false,
        error:
          "Vote FOR another bill alongside this politician or sponsored by their party first to verify your promise",
      };
    }
    return { ok: true, spentActions: 0 };
  }

  if (args.deal.offerKind === "cabinet_consideration") {
    const [nomination, member] = await Promise.all([
      cabinetNominationsCollection(db).findOne(
        {
          countryId: args.countryId,
          nomineeNppId: args.nppId,
          proposedByPresidentId: args.characterId,
          proposedAt: { $gte: sinceDate },
        },
        { projection: { _id: 1 } }
      ),
      cabinetMembersCollection(db).findOne(
        {
          countryId: args.countryId,
          nppId: args.nppId,
          $or: [
            { appointedByCharacterId: args.characterId },
            { appointedByPresidentId: args.characterId },
          ],
        },
        { projection: { _id: 1 } }
      ),
    ]);
    if (!nomination && !member) {
      return {
        ok: false,
        error: "Nominate or appoint this politician to a cabinet post first to verify your promise",
      };
    }
    return { ok: true, spentActions: 0 };
  }

  // regional_support / sector_policy: require a real turn advance and 2 AP commitment.
  if (args.currentTurn <= args.deal.createdTurn) {
    return {
      ok: false,
      error: "Wait until after the politician delivers on the next turn before fulfilling",
    };
  }
  const charged = await charactersCollection(db).findOneAndUpdate(
    { _id: args.characterId, actions: { $gte: DEAL_FULFILL_ACTION_COST } },
    { $inc: { actions: -DEAL_FULFILL_ACTION_COST } },
    { projection: { _id: 1 } }
  );
  if (!charged) {
    return {
      ok: false,
      error: `Executing this commitment requires ${DEAL_FULFILL_ACTION_COST} Action Points`,
    };
  }
  return { ok: true, spentActions: DEAL_FULFILL_ACTION_COST };
}

export async function fulfillNppDeal(db: Db, params: { characterId: ObjectId; nppId: ObjectId }) {
  const relationshipKey = `${params.characterId.toString()}_${params.nppId.toString()}`;
  const [relDoc, npp, gameStateDoc] = await Promise.all([
    nppRelationshipsCollection(db).findOne({ _id: relationshipKey }),
    nppsCollection(db).findOne(
      { _id: params.nppId },
      { projection: { _id: 1, countryId: 1, party: 1 } }
    ),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
  ]);

  if (!npp) return { error: "NPP not found", status: 404 as const };
  if (!relDoc?.activeDeal || relDoc.activeDeal.status !== "active") {
    return { error: "No active deal with this politician", status: 404 as const };
  }
  if (!relDoc.activeDeal.nppDelivered) {
    return {
      error: "Wait for this politician to deliver their promised vote before settling this deal",
      status: 400 as const,
    };
  }

  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const countryId = (npp.countryId ?? "US") as CountryId;
  const evidence = await verifyPlayerFulfillmentEvidence(db, {
    deal: relDoc.activeDeal,
    characterId: params.characterId,
    nppId: params.nppId,
    nppParty: npp.party,
    countryId,
    currentTurn,
  });
  if (!evidence.ok) {
    return { error: evidence.error, status: 400 as const };
  }

  const settlement = evaluateDealSettlement({
    deal: relDoc.activeDeal,
    characterId: params.characterId.toString(),
    currentTurn,
    playerHonored: true,
  });
  const now = new Date();
  const currentScore = relDoc.relationshipScore ?? 0;
  const clampedNext = Math.max(-100, Math.min(100, currentScore + settlement.relationshipDelta));
  const boundedDelta = clampedNext - currentScore;

  const updated = await nppRelationshipsCollection(db).findOneAndUpdate(
    {
      _id: relationshipKey,
      "activeDeal.id": relDoc.activeDeal.id,
      "activeDeal.status": "active",
      "activeDeal.nppDelivered": true,
    },
    {
      $set: {
        "activeDeal.status": settlement.nextStatus,
        "activeDeal.playerDelivered": true,
        lastDealSettledTurn: currentTurn,
        updatedAt: now,
      },
      $inc: {
        dealsKept: 1,
        ...(boundedDelta !== 0 ? { relationshipScore: boundedDelta } : {}),
      },
    },
    { returnDocument: "after" }
  );
  if (!updated) {
    // Refund AP if a concurrent request already settled this deal.
    if (evidence.spentActions > 0) {
      await charactersCollection(db).updateOne(
        { _id: params.characterId },
        { $inc: { actions: evidence.spentActions } }
      );
    }
    return { error: "Deal was already settled", status: 409 as const };
  }

  if (settlement.memoryEvent) {
    await nppsCollection(db).updateOne(
      { _id: params.nppId },
      {
        $push: {
          politicalMemory: {
            $each: [settlement.memoryEvent],
            $slice: -NPP_MEMORY_MAX_EVENTS,
          },
        },
        $set: { updatedAt: now },
      }
    );
  }

  return {
    settled: true as const,
    status: settlement.nextStatus,
    relationshipDelta: boundedDelta,
  };
}
