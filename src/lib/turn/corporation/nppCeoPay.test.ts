import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation, CorporationCeoPay } from "@/lib/db/types/corporation";
import type { NPP } from "@/lib/db/types/npp";
import type { CorporationLookups } from "./types";
import {
  CEO_PAY_DEMAND_OPEN_TURNS,
  CEO_PAY_REVIEW_TURNS,
} from "@/lib/corporations/rules/nppCeoCareer";
import { processNppCeoPay, runNppCeoCareerPasses } from "./nppCeoPay";

/**
 * The turn pass seats replacements through corporations/caretakerCeo. The pick
 * is mocked to a fixed free NPP so the replacement path is deterministic, and
 * the lane is fixed so levels come from the NPP's record in that lane.
 */
const { NEW_CEO_ID } = vi.hoisted(() => ({ NEW_CEO_ID: "64b0000000000000000000aa" }));

vi.mock("@/lib/corporations/caretakerCeo", () => ({
  corporationLane: () => "technology",
  gatherCaretakerAffiliations: async () => [
    {
      party: "independent",
      corpCount: 0,
      freeNpps: [{ id: NEW_CEO_ID, influence: 40, seq: 1 }],
    },
  ],
  pickCaretakerNpp: () => NEW_CEO_ID,
}));

/** One corporation write as the pass emitted it, read loosely in assertions. */
interface WrittenOp {
  updateOne?: {
    filter?: { _id?: ObjectId };
    update?: {
      $set?: Record<string, unknown>;
      $unset?: Record<string, unknown>;
      $inc?: Record<string, number>;
      $push?: Record<string, unknown>;
    };
  };
}

interface FakeWorld {
  /** One row per corporation for the trailing-result aggregate. */
  trailing?: Map<string, { revenue: number; profit: number; priorProfit: number }>;
  npps?: Array<Pick<NPP, "_id" | "ceoTrackRecord" | "personality">>;
  subhourCompleted?: number;
}

interface FakeDb {
  db: Db;
  /** Every corporation write the pass emitted, in order. */
  ops: WrittenOp[];
  /** Every NPP write the pass emitted (KPI outcomes and bonus payouts). */
  nppOps: WrittenOp[];
  reads: { npps: number; corporationHistory: number };
  writes: number;
}

function fakeDb(world: FakeWorld = {}): FakeDb {
  const ops: WrittenOp[] = [];
  const nppOps: WrittenOp[] = [];
  const reads = { npps: 0, corporationHistory: 0 };
  let writes = 0;

  const collection = (name: string) => {
    if (name === "gameState") {
      return {
        findOne: async () => ({
          subhourNppTurns: { completed: { nppCeoCareerPasses: world.subhourCompleted } },
        }),
      };
    }
    if (name === "gameConfig") return { findOne: async () => ({ simSandbox: false }) };
    if (name === "npps") {
      return {
        find: () => {
          reads.npps++;
          return { project: () => ({ toArray: async () => world.npps ?? [] }) };
        },
        bulkWrite: async (batch: WrittenOp[]) => {
          nppOps.push(...batch);
          return {};
        },
      };
    }
    if (name === "corporationHistory") {
      return {
        aggregate: () => {
          reads.corporationHistory++;
          const rows = [...(world.trailing ?? new Map())].map(([id, row]) => ({
            _id: new ObjectId(id),
            ...row,
          }));
          return { toArray: async () => rows };
        },
      };
    }
    return {
      bulkWrite: async (batch: WrittenOp[]) => {
        writes++;
        ops.push(...batch);
        return {};
      },
    };
  };

  return {
    db: { collection } as unknown as Db,
    ops,
    nppOps,
    reads,
    get writes() {
      return writes;
    },
  };
}

function npp(id: ObjectId): Pick<NPP, "_id" | "ceoTrackRecord" | "personality"> {
  return {
    _id: id,
    ceoTrackRecord: { technology: { turns: 96, relMarginPp: 2, lastTurn: 96 } },
    personality: { ambition: 60, loyalty: 40, stubbornness: 50 },
  } as Pick<NPP, "_id" | "ceoTrackRecord" | "personality">;
}

function corp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: new ObjectId(),
    name: "Test Corp",
    type: "technology",
    countryId: "US",
    ceoType: "npp",
    ceoId: new ObjectId(),
    ceoSalary: 0,
    ...overrides,
  } as Corporation;
}

function lookups(
  corporations: Corporation[]
): Pick<CorporationLookups, "corporations" | "sectorsByCorp"> {
  return { corporations, sectorsByCorp: new Map() };
}

const START_TURN = 100;

describe("processNppCeoPay", () => {
  it("keeps career work in the hourly turn when the subhour stamp is missing", async () => {
    const stamped = fakeDb({ subhourCompleted: START_TURN });
    await runNppCeoCareerPasses(
      stamped.db,
      { ...lookups([corp()]), nppCeoPayStartTurn: START_TURN },
      START_TURN
    );
    expect(stamped.writes).toBe(0);

    const fallback = fakeDb();
    await runNppCeoCareerPasses(
      fallback.db,
      { ...lookups([corp()]), nppCeoPayStartTurn: START_TURN },
      START_TURN
    );
    expect(fallback.writes).toBe(1);
  });
  it("does nothing before the feature has started", async () => {
    const target = corp();
    const world = fakeDb();

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, undefined);

    expect(result).toEqual({ initialised: 0, demands: 0, autoAccepted: 0, replaced: 0 });
    expect(world.ops).toHaveLength(0);
    expect(world.writes).toBe(0);
    expect(world.reads).toEqual({ npps: 0, corporationHistory: 0 });
  });

  it("starts the pay schedule the first time it sees an NPP-run corporation", async () => {
    const target = corp();
    const world = fakeDb();

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result.initialised).toBe(1);
    expect(world.ops).toHaveLength(1);
    const pay = world.ops[0].updateOne!.update!.$set!.ceoPay as CorporationCeoPay;
    expect(pay.ceoId).toBe(target.ceoId!.toString());
    expect(pay.nextReviewTurn).toBeGreaterThanOrEqual(START_TURN + CEO_PAY_REVIEW_TURNS);
    expect(pay.demand).toBeUndefined();
    // A first sighting reads the CEO's record for its level, but prices nothing.
    expect(pay.level).toBeGreaterThanOrEqual(1);
    expect(world.reads).toEqual({ npps: 1, corporationHistory: 0 });
  });

  it("opens a pay demand at a due review for a profitable corporation", async () => {
    const ceoId = new ObjectId();
    const target = corp({
      ceoId,
      ceoPay: { ceoId: ceoId.toString(), appointedTurn: 76, nextReviewTurn: 100 },
    });
    const world = fakeDb({
      trailing: new Map([
        [target._id.toString(), { revenue: 1_000_000, profit: 200_000, priorProfit: 150_000 }],
      ]),
      npps: [npp(ceoId)],
    });

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result.demands).toBe(1);
    expect(world.ops).toHaveLength(1);
    const demand = world.ops[0].updateOne!.update!.$set!["ceoPay.demand"] as {
      amount: number;
      expiresTurn: number;
    };
    expect(demand.amount).toBeGreaterThan(0);
    expect(demand.expiresTurn).toBe(START_TURN + CEO_PAY_DEMAND_OPEN_TURNS);
  });

  it("accepts an expired demand that stays under the policy share of profit", async () => {
    const ceoId = new ObjectId();
    const target = corp({
      ceoId,
      ceoPay: {
        ceoId: ceoId.toString(),
        appointedTurn: 76,
        nextReviewTurn: 100,
        demand: {
          amount: 5_000,
          turn: 90,
          expiresTurn: 100,
          level: 3,
          trailingProfit: 200_000,
        },
      },
    });
    const world = fakeDb({
      trailing: new Map([
        [target._id.toString(), { revenue: 1_000_000, profit: 200_000, priorProfit: 150_000 }],
      ]),
      npps: [npp(ceoId)],
    });

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result.autoAccepted).toBe(1);
    const set = world.ops[0].updateOne!.update!.$set!;
    expect(set.ceoSalary).toBe(5_000);
    const pay = set.ceoPay as CorporationCeoPay;
    expect(pay.demand).toBeUndefined();
    expect(pay.lastDecision).toMatchObject({ outcome: "accepted", bySystem: true });
  });

  it("replaces the CEO for an expired demand above the policy share", async () => {
    const ceoId = new ObjectId();
    const target = corp({
      ceoId,
      operatorPolicy: { ceoPayAutoAcceptShare: 0.03, setTurn: 90 },
      ceoPay: {
        ceoId: ceoId.toString(),
        appointedTurn: 76,
        nextReviewTurn: 100,
        demand: {
          amount: 50_000,
          turn: 90,
          expiresTurn: 100,
          level: 3,
          trailingProfit: 200_000,
        },
      },
    });
    const world = fakeDb({
      trailing: new Map([
        [target._id.toString(), { revenue: 1_000_000, profit: 200_000, priorProfit: 150_000 }],
      ]),
      npps: [npp(ceoId)],
    });

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result.replaced).toBe(1);
    expect(result.autoAccepted).toBe(0);
    const seated = world.ops.find((op) => op.updateOne?.update?.$set?.ceoId != null);
    expect(seated).toBeDefined();
    expect(seated!.updateOne!.update!.$set!.ceoId).toEqual(new ObjectId(NEW_CEO_ID));
    const appended = world.ops.some((op) => op.updateOne?.update?.$push?.ceoHistory != null);
    expect(appended).toBe(true);
  });

  it("ignores a state-owned corporation", async () => {
    const target = corp({ countryOwnerId: "US" });
    const world = fakeDb();

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result).toEqual({ initialised: 0, demands: 0, autoAccepted: 0, replaced: 0 });
    expect(world.ops).toHaveLength(0);
    expect(world.writes).toBe(0);
  });

  it("evaluates a met KPI goal, promotes CEO track record, pays profit-capped incentive bonus, and boosts alignment", async () => {
    const ceoId = new ObjectId();
    const target = corp({
      ceoId,
      liquidCapital: 1_000_000,
      subsidiaryFormalizedAtTurn: 50,
      operatorPolicy: { compensationTier: "incentive", setTurn: 76 },
      groupDirection: {
        revision: "rev-kpi",
        rootId: new ObjectId().toString(),
        objective: "profit",
        regions: [],
        allowInvestment: false,
        setTurn: 76,
        response: "pending",
        ceoId: ceoId.toString(),
        kpi: {
          id: "kpi-met-1",
          kind: "margin",
          targetValue: 15,
          baselineValue: 12,
          startTurn: 76,
          endTurn: START_TURN,
          bonusSharePct: 3,
        },
      },
      ceoPay: {
        ceoId: ceoId.toString(),
        appointedTurn: 50,
        nextReviewTurn: START_TURN + 12,
        level: 3,
        alignment: 70,
        alignmentUpdatedTurn: START_TURN,
      },
    });
    const world = fakeDb({
      trailing: new Map([
        [target._id.toString(), { revenue: 1_000_000, profit: 200_000, priorProfit: 180_000 }],
      ]),
      npps: [npp(ceoId)],
    });

    await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    // Corporation records met KPI, boosts alignment (+12 -> 82), deducts 3% bonus (6,000), clears active KPI.
    const kpiOp = world.ops.find(
      (op) => op.updateOne?.update?.$set?.["ceoPay.lastGoalOutcome"] != null
    );
    expect(kpiOp).toBeDefined();
    expect(kpiOp!.updateOne!.update!.$set!["ceoPay.lastGoalOutcome"]).toMatchObject({
      id: "kpi-met-1",
      status: "met",
      bonusPaidLocal: 6_000,
    });
    expect(kpiOp!.updateOne!.update!.$set!["ceoPay.alignment"]).toBe(82);
    expect(kpiOp!.updateOne!.update!.$inc).toEqual({ liquidCapital: -6_000 });
    expect(kpiOp!.updateOne!.update!.$unset).toEqual({ "groupDirection.kpi": "" });

    // NPP receives track-record KPI credit and matching bonus funds (money conservation).
    expect(world.nppOps).toHaveLength(1);
    expect(world.nppOps[0]!.updateOne!.update!.$inc).toEqual({ funds: 6_000 });
    const rec = world.nppOps[0]!.updateOne!.update!.$set!["ceoTrackRecord.technology"] as {
      turns: number;
      kpisMet: number;
    };
    expect(rec.turns).toBe(120);
    expect(rec.kpisMet).toBe(1);
  });

  it("evaluates a missed KPI goal, freezes the next pay demand at current salary, and opens a for-cause removal window", async () => {
    const ceoId = new ObjectId();
    const target = corp({
      ceoId,
      ceoSalary: 1_500,
      liquidCapital: 500_000,
      subsidiaryFormalizedAtTurn: 50,
      groupDirection: {
        revision: "rev-miss",
        rootId: new ObjectId().toString(),
        objective: "expansion",
        regions: [],
        allowInvestment: true,
        setTurn: 52,
        response: "pending",
        ceoId: ceoId.toString(),
        kpi: {
          id: "kpi-miss-1",
          kind: "growth",
          targetValue: 3,
          baselineValue: 4,
          startTurn: 52,
          endTurn: START_TURN,
        },
      },
      ceoPay: {
        ceoId: ceoId.toString(),
        appointedTurn: 50,
        nextReviewTurn: START_TURN,
        level: 4,
        alignment: 70,
        alignmentUpdatedTurn: START_TURN,
      },
    });
    const world = fakeDb({
      trailing: new Map([
        [target._id.toString(), { revenue: 5_000_000, profit: 800_000, priorProfit: 700_000 }],
      ]),
      npps: [npp(ceoId)],
    });

    const result = await processNppCeoPay(world.db, lookups([target]), START_TURN, START_TURN);

    expect(result.demands).toBe(1);
    const kpiOp = world.ops.find(
      (op) => op.updateOne?.update?.$set?.["ceoPay.lastGoalOutcome"] != null
    );
    expect(kpiOp!.updateOne!.update!.$set!["ceoPay.lastGoalOutcome"]).toMatchObject({
      id: "kpi-miss-1",
      status: "missed",
    });
    expect(kpiOp!.updateOne!.update!.$set!["ceoPay.payDemandFrozenUntilTurn"]).toBe(
      START_TURN + 24
    );
    expect(kpiOp!.updateOne!.update!.$set!["ceoPay.forCauseRemovalUntilTurn"]).toBe(
      START_TURN + 24
    );

    // Same-turn pay demand is frozen at or below current salary (1,500) despite high profit!
    const demandOp = world.ops.find((op) => op.updateOne?.update?.$set?.["ceoPay.demand"] != null);
    const demand = demandOp!.updateOne!.update!.$set!["ceoPay.demand"] as { amount: number };
    expect(demand.amount).toBeLessThanOrEqual(1_500);
  });
});
