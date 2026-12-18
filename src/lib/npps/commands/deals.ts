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
  DEFAULT_DEAL_DEADLINE_TURNS,
  MAX_ACTIVE_DEALS_PER_PLAYER,
  computePlayerDealReliability,
  evaluateDealOffer,
  evaluateDealSettlement,
} from "@/lib/nppAutonomy/v7/rules/nppDeals";
import { recordMemoryEvent } from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { billsCollection } from "@/lib/db/repositories/bills";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";

export async function getNppDealsView(db: Db, params: { characterId: ObjectId; nppId: ObjectId }) {
  const relationshipKey = `${params.characterId.toString()}_${params.nppId.toString()}`;
  const [npp, character, relDoc, allPlayerRels, gameStateDoc] = await Promise.all([
    nppsCollection(db).findOne(
      { _id: params.nppId },
      { projection: { _id: 1, name: 1, countryId: 1, party: 1, retiredAt: 1, currentOffice: 1 } }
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

  let totalKept = 0;
  let totalBroken = 0;
  let openDealCount = 0;
  for (const row of allPlayerRels) {
    totalKept += row.dealsKept ?? 0;
    totalBroken += row.dealsBroken ?? 0;
    if (row.activeDeal?.status === "active") openDealCount++;
  }

  const openBills = enabled
    ? await billsCollection(db)
        .find(
          {
            countryId,
            status: { $in: ["active", "active_both", "active_other", "veto_override"] },
          },
          { projection: { _id: 1, title: 1, status: 1 } }
        )
        .limit(12)
        .toArray()
    : [];

  return {
    enabled,
    currentTurn: gameStateDoc?.currentTurn ?? 0,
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
          retiredAt: 1,
          personality: 1,
          policies: 1,
          politicalMemory: 1,
          currentOffice: 1,
        },
      }
    ),
    charactersCollection(db).findOne(
      { _id: params.characterId },
      { projection: { _id: 1, countryId: 1, party: 1, policies: 1 } }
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
  if (params.askKind === "bill_vote") {
    if (!ObjectId.isValid(params.askTargetId)) {
      return { error: "Invalid bill ID", status: 400 as const };
    }
    const bill = await billsCollection(db).findOne(
      { _id: new ObjectId(params.askTargetId), countryId },
      { projection: { _id: 1, title: 1, status: 1, provisions: 1 } }
    );
    if (!bill) return { error: "Bill not found in this country", status: 404 as const };
    const dir = params.askDirection ?? "for";
    askLabel = `Vote ${dir.toUpperCase()} on ${(bill.title ?? "bill").slice(0, 60)}`;
    const econGap = Math.abs((npp.policies?.economic ?? 0) - (character.policies?.economic ?? 0));
    ideologyPain = Math.min(95, Math.round(econGap * 14));
  } else if (params.askKind === "endorsement") {
    askLabel = "Endorse your active campaign";
    const econGap = Math.abs((npp.policies?.economic ?? 0) - (character.policies?.economic ?? 0));
    ideologyPain = Math.min(80, Math.round(econGap * 12));
  } else {
    askLabel = "Withdraw from contested primary";
    ideologyPain = 35;
  }

  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const evaluation = evaluateDealOffer({
    npp,
    characterId: params.characterId.toString(),
    askKind: params.askKind,
    offerKind: params.offerKind,
    ideologyPain,
    offerMatchesInterest:
      params.offerKind === "regional_support" || params.offerKind === "sector_policy",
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
  const deal: NppPoliticalDeal = {
    id: randomUUID(),
    askKind: params.askKind,
    askTargetId: params.askTargetId,
    ...(params.askDirection ? { askDirection: params.askDirection } : {}),
    askLabel,
    offerKind: params.offerKind,
    offerLabel: params.offerLabel.trim().slice(0, 120),
    createdTurn: currentTurn,
    deadlineTurn: currentTurn + DEFAULT_DEAL_DEADLINE_TURNS,
    nppDelivered: false,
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

export async function fulfillNppDeal(db: Db, params: { characterId: ObjectId; nppId: ObjectId }) {
  const relationshipKey = `${params.characterId.toString()}_${params.nppId.toString()}`;
  const [relDoc, npp, gameStateDoc] = await Promise.all([
    nppRelationshipsCollection(db).findOne({ _id: relationshipKey }),
    nppsCollection(db).findOne(
      { _id: params.nppId },
      { projection: { _id: 1, politicalMemory: 1 } }
    ),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
  ]);

  if (!npp) return { error: "NPP not found", status: 404 as const };
  if (!relDoc?.activeDeal || relDoc.activeDeal.status !== "active") {
    return { error: "No active deal with this politician", status: 404 as const };
  }

  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const settlement = evaluateDealSettlement({
    deal: relDoc.activeDeal,
    characterId: params.characterId.toString(),
    currentTurn,
    playerHonored: true,
  });
  const now = new Date();

  const updated = await nppRelationshipsCollection(db).findOneAndUpdate(
    { _id: relationshipKey, "activeDeal.id": relDoc.activeDeal.id, "activeDeal.status": "active" },
    {
      $set: {
        "activeDeal.status": settlement.nextStatus,
        "activeDeal.playerDelivered": true,
        updatedAt: now,
      },
      $inc: {
        dealsKept: 1,
        relationshipScore: settlement.relationshipDelta,
      },
    },
    { returnDocument: "after" }
  );
  if (!updated) {
    return { error: "Deal was already settled", status: 409 as const };
  }

  if (settlement.memoryEvent) {
    const nextMemory = recordMemoryEvent(npp.politicalMemory, settlement.memoryEvent, currentTurn);
    await nppsCollection(db).updateOne(
      { _id: npp._id },
      { $set: { politicalMemory: nextMemory, updatedAt: now } }
    );
  }

  return {
    settled: true as const,
    status: settlement.nextStatus,
    relationshipDelta: settlement.relationshipDelta,
  };
}
