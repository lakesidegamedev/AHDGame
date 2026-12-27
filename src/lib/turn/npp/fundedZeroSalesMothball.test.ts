import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { resolveOperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";
import { AUTOPILOT_MODIFIERS } from "@/lib/corporations/autopilot";
import type { NppCorpDecision, NppCorpDecisionContext } from "./corpDecisionTypes";
import { pushFundedZeroSalesMothballs } from "./fundedZeroSalesMothball";
import { AI_ZERO_SALES_MOTHBALL_TURNS } from "./rules/transitionConversion";

const TURN = 505;
const EPOCH = "world-epoch-505";
const NOW = new Date("2026-12-08T12:00:00Z");

const nppOperator = resolveOperatorPermissions(
  { autopilot: false, caretaker: false, ownedByParent: false },
  undefined
);

function makeCorp(): Corporation {
  return {
    _id: new ObjectId(),
    type: "extraction",
    countryId: "US",
    headquartersState: "WV",
    liquidCurrencyCode: "USD",
    liquidCapital: 1_000_000,
    ceoType: "npp",
    ceoId: new ObjectId(),
  } as unknown as Corporation;
}

function makeSector(corpId: ObjectId, overrides: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: corpId,
    countryId: "US",
    stateId: "WV",
    sectorType: "extraction",
    strategyId: "coal_mining",
    capitalStock: 100,
    mothballed: false,
    producerZeroSalesTurns: 20,
    producerSettlement: {
      worldEpoch: EPOCH,
      turn: TURN - 1,
      soldUnits: 0,
      offeredUnits: 100,
      activeUnits: 100,
      products: [
        {
          commodity: "coal",
          soldUnits: 0,
          offeredUnits: 100,
          internalDeliveredUnits: 80,
        },
      ],
    },
    ...overrides,
  } as unknown as CorporateSector;
}

function runMothballPass(
  sectors: CorporateSector[],
  ctxOverrides: Partial<NppCorpDecisionContext> = {}
) {
  const corp = makeCorp();
  const ctx: NppCorpDecisionContext = {
    corp,
    sectors,
    turn: TURN,
    now: NOW,
    modifiers: AUTOPILOT_MODIFIERS,
    transitionFirstFundedTurn: 100,
    fundedWorldEpoch: EPOCH,
    captiveDeliveryStage: 1,
    ...ctxOverrides,
  };
  const sectorUpdates: NppCorpDecision["sectorUpdates"] = [];
  const newlyMothballedIds = new Set<string>();
  pushFundedZeroSalesMothballs({
    ctx,
    operator: nppOperator,
    sectors,
    divestedSectorIds: [],
    newlyMothballedIds,
    sectorUpdates,
    now: NOW,
  });
  return { sectorUpdates, newlyMothballedIds };
}

describe("pushFundedZeroSalesMothballs with captive deliveries", () => {
  it("spares an AI-owned 100%-captive plant with a stale zero-sales streak on opening docs", () => {
    const corpId = new ObjectId();
    const captiveMine = makeSector(corpId, {
      producerZeroSalesTurns: 20,
      producerSettlement: {
        worldEpoch: EPOCH,
        turn: TURN - 1,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 80 },
        ],
      } as CorporateSector["producerSettlement"],
    });
    const deadMine = makeSector(corpId, {
      producerZeroSalesTurns: AI_ZERO_SALES_MOTHBALL_TURNS,
      producerSettlement: {
        worldEpoch: EPOCH,
        turn: TURN - 1,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 0 },
        ],
      } as CorporateSector["producerSettlement"],
    });

    const { sectorUpdates, newlyMothballedIds } = runMothballPass([captiveMine, deadMine]);

    expect(sectorUpdates).toHaveLength(1);
    expect(sectorUpdates[0].filter).toMatchObject({ _id: deadMine._id });
    expect(sectorUpdates[0].update).toMatchObject({ $set: { mothballed: true } });
    expect(newlyMothballedIds.has(captiveMine._id.toString())).toBe(false);
    expect(newlyMothballedIds.has(deadMine._id.toString())).toBe(true);
  });

  it("also spares a captive plant whose receipt was settled earlier on the same turn", () => {
    const corpId = new ObjectId();
    const captiveMine = makeSector(corpId, {
      producerZeroSalesTurns: 20,
      producerSettlement: {
        worldEpoch: EPOCH,
        turn: TURN,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 60 },
        ],
      } as CorporateSector["producerSettlement"],
    });

    const { sectorUpdates, newlyMothballedIds } = runMothballPass([captiveMine]);

    expect(sectorUpdates).toEqual([]);
    expect(newlyMothballedIds.size).toBe(0);
  });

  it("still mothballs when captive delivery stage is off or omitted", () => {
    const corpId = new ObjectId();
    const captiveMine = makeSector(corpId);

    const stageZero = runMothballPass([captiveMine], { captiveDeliveryStage: 0 });
    expect(stageZero.sectorUpdates).toHaveLength(1);
    expect(stageZero.newlyMothballedIds.has(captiveMine._id.toString())).toBe(true);

    const omitted = runMothballPass([captiveMine], { captiveDeliveryStage: undefined });
    expect(omitted.sectorUpdates).toHaveLength(1);
    expect(omitted.newlyMothballedIds.has(captiveMine._id.toString())).toBe(true);
  });

  it("still mothballs when the receipt is stale or from another world epoch", () => {
    const corpId = new ObjectId();
    const oldReceipt = makeSector(corpId, {
      producerSettlement: {
        worldEpoch: EPOCH,
        turn: TURN - 2,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 80 },
        ],
      } as CorporateSector["producerSettlement"],
    });
    const wrongEpoch = makeSector(corpId, {
      producerSettlement: {
        worldEpoch: "other-epoch",
        turn: TURN - 1,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 80 },
        ],
      } as CorporateSector["producerSettlement"],
    });

    const { sectorUpdates, newlyMothballedIds } = runMothballPass([oldReceipt, wrongEpoch]);

    // Symmetric with glutMothballing's one-plant-per-turn reopening cadence.
    expect(sectorUpdates).toHaveLength(1);
    expect(newlyMothballedIds.has(oldReceipt._id.toString())).toBe(true);
    expect(newlyMothballedIds.has(wrongEpoch._id.toString())).toBe(false);
  });

  it("spares a plant whose zero-sales streak has not reached the threshold", () => {
    const corpId = new ObjectId();
    const briefLull = makeSector(corpId, {
      producerZeroSalesTurns: AI_ZERO_SALES_MOTHBALL_TURNS - 1,
      producerSettlement: {
        worldEpoch: EPOCH,
        turn: TURN - 1,
        soldUnits: 0,
        offeredUnits: 100,
        activeUnits: 100,
        products: [
          { commodity: "coal", soldUnits: 0, offeredUnits: 100, internalDeliveredUnits: 0 },
        ],
      } as CorporateSector["producerSettlement"],
    });

    const { sectorUpdates, newlyMothballedIds } = runMothballPass([briefLull]);
    expect(sectorUpdates).toEqual([]);
    expect(newlyMothballedIds.size).toBe(0);
  });
});
