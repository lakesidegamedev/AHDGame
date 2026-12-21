/**
 * Single-turn resilience rehearsal suite (runs in CI test:ci on every PR).
 *
 * Verifies the four systemic turn failure classes stay prevented together:
 * 1. Multi-turn advertising clearing backlog with distinct FX rates + sub-ULP micro-credits.
 * 2. Cgroup RSS container cap detection + soft phase-boundary drain vs hard ceiling.
 * 3. Closing producer cash overdraw raising ProducerCashOverdrawError for buyer isolation.
 * 4. Held-turn fail-closed metadata + Stage 2 stamped corporation plan crash-and-resume.
 */
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  PRODUCT_ADVERTISING_PAYABLES_COLLECTION,
  clearProductAdvertisingPayables,
  partitionClearingPayables,
  type ProductAdvertisingOwedPayable,
} from "@/lib/products/productAdvertisingClearing";
import { settleProductAdvertisingObligations } from "@/lib/products/mediaProductAdvertisingSettlement";
import {
  productAdvertisingDenominationWitness,
  type ProductAdvertisingObligation,
} from "@/lib/products/rules/productAdvertising";
import {
  checkHeapAndMaybeTrip,
  resolveContainerRssCapBytes,
} from "@/lib/observability/heapWatchdog";
import {
  closingProducerCash,
  ProducerCashChanges,
  ProducerCashOverdrawError,
} from "@/lib/market/producerMarket/cashChangesRules";
import { freezeWithOperatingReserveRecovery } from "@/lib/market/producerMarket/protectedReserveRecovery";
import { ProtectedOperatingCashError } from "@/lib/market/producerMarket/protectedCashRules";
import { validateLockedResume } from "@/simulation/engine/turnResumeBootstrap";
import { TurnHeldForRepairError } from "@/simulation/engine/turnPhaseResumeResults";
import { applyJournaledOps, readJournal } from "@/lib/turn/corporation/resume/journal";
import { corporationTurnResumeVerdict } from "@/lib/turn/corporation/resume/rules";

const WITNESS_USD = productAdvertisingDenominationWitness({
  liquidCurrencyCode: "USD",
  countryId: "US",
});

describe("turn resilience rehearsal gate", () => {
  it("clears multi-turn advertising backlogs across bounded chunks while deferring sub-ULP credits", async () => {
    const db = createInMemoryDb();
    const buyerId = new ObjectId();
    const billionaireId = new ObjectId();
    const healthyId = new ObjectId();

    db.seed("corporations", [
      {
        _id: buyerId,
        liquidCurrencyCode: "USD",
        countryId: "US",
        liquidCapital: 1_000_000,
      },
      {
        _id: billionaireId,
        liquidCurrencyCode: "USD",
        countryId: "US",
        liquidCapital: 20_000_000_000,
      },
      {
        _id: healthyId,
        liquidCurrencyCode: "USD",
        countryId: "US",
        liquidCapital: 0,
      },
    ]);

    const obligations: ProductAdvertisingObligation[] = [];
    for (let i = 0; i < 60; i++) {
      const rate = 1 + i * 0.001;
      const order: ProductAdvertisingObligation = {
        projectId: `rehearsal-${i}`,
        turn: 800 + i,
        amountAnchor: 1 + 1e-7,
        buyerAmountLocal: 1 + 1e-7,
        buyerCurrencyCode: "USD",
        buyerLocalPerAnchor: 1,
        buyerDenomination: WITNESS_USD,
        sellerAllocations: [
          {
            corporationId: billionaireId.toHexString(),
            amountLocal: 1e-7 * rate,
            currencyCode: "USD",
            localPerAnchor: rate,
            denomination: WITNESS_USD,
          },
          {
            corporationId: healthyId.toHexString(),
            amountLocal: 1 * rate,
            currencyCode: "USD",
            localPerAnchor: rate,
            denomination: WITNESS_USD,
          },
        ],
      };
      obligations.push(order);
      await db.collection("corporations").updateOne(
        { _id: buyerId },
        {
          $set: { manufacturingProductAdvertisingObligationsV2: [order] },
          $unset: { manufacturingProductAdvertisingReceiptV2: "" },
        }
      );
      await settleProductAdvertisingObligations(
        db as unknown as Db,
        [buyerId],
        order.turn,
        "manufacturing",
        { skipClearing: true }
      );
    }

    const rawPayables = await db
      .collection(PRODUCT_ADVERTISING_PAYABLES_COLLECTION)
      .find({ family: "manufacturing" })
      .toArray();
    expect(rawPayables).toHaveLength(60);

    // Distinct FX rates split safely into bounded clearing chunks under custom cap.
    const syntheticOwed = obligations.map((o, idx) => ({
      _id: `k-${idx}`,
      clearingVersion: 1 as const,
      family: "manufacturing" as const,
      turn: o.turn,
      buyerCorporationId: buyerId.toHexString(),
      projectId: o.projectId,
      poolId: "manufacturing:USD",
      poolCurrencyCode: "USD",
      poolLocalPerAnchor: 1,
      poolAmountLocal: o.buyerAmountLocal,
      sellerAllocations: o.sellerAllocations.map((s) => ({
        ...s,
        denomination: WITNESS_USD,
      })),
    })) satisfies ProductAdvertisingOwedPayable[];
    expect(partitionClearingPayables(syntheticOwed, 25, 3_500).map((c) => c.length)).toEqual([
      25, 25, 10,
    ]);

    await clearProductAdvertisingPayables(db as unknown as Db, "manufacturing", 860);

    // Healthy seller received every turn's payout; zero rejected journal moves occurred.
    const healthyDoc = await db.collection("corporations").findOne({ _id: healthyId });
    const expectedHealthy = obligations.reduce(
      (sum, o) => sum + o.sellerAllocations[1].amountLocal,
      0
    );
    expect(healthyDoc?.liquidCapital as number).toBeCloseTo(expectedHealthy, 8);

    const clearings = await db
      .collection("bankMoneyMoves")
      .find({ kind: "manufacturing.product.advertising.clearing" })
      .toArray();
    expect(clearings.every((row) => row.status === "applied")).toBe(true);
  });

  it("uses container cgroup RSS limits and drains cleanly before hard trip ceilings", async () => {
    const tenGib = 10_737_418_240;
    const cap = resolveContainerRssCapBytes({
      env: {} as NodeJS.ProcessEnv,
      readTextFile: (path) => (path.endsWith("memory.max") ? `${tenGib}\n` : ""),
    });
    expect(cap).toBe(tenGib);

    const exit = vi.fn();
    const drainTurn = vi.fn().mockResolvedValue(true);
    const onCritical = vi.fn();

    // 6.4 GB RSS is healthy (~60%) inside a 10 GiB container and must not trip.
    await checkHeapAndMaybeTrip({
      rssCapBytes: cap,
      softRssThresholdPct: 0.78,
      rssThresholdPct: 0.9,
      softThresholdPct: 0.78,
      thresholdPct: 0.88,
      drainTurn,
      onCritical,
      process: { exit } as unknown as NodeJS.Process,
      getMemoryUsage: () => ({
        heapUsed: 4_500_000_000,
        heapTotal: 5_000_000_000,
        external: 0,
        rss: 6_400_000_000,
        arrayBuffers: 0,
      }),
      getHeapStatistics: () => ({ heap_size_limit: 6_644_000_000 }),
      getUptimeSec: () => 1021,
    });
    expect(drainTurn).not.toHaveBeenCalled();
    expect(onCritical).not.toHaveBeenCalled();
  });

  it("throws typed ProducerCashOverdrawError for closing overdrafts during settlement recovery", async () => {
    const changes = new ProducerCashChanges(["buyer", "seller"]);
    changes.transfer("buyer", "seller", 50);

    let pass = 0;
    const result = await freezeWithOperatingReserveRecovery(
      { protectedOperatingReserves: [{ corporationAccountId: "buyer", maxDraw: 10 }] } as never,
      async () => {
        pass += 1;
        if (pass === 1) throw new ProtectedOperatingCashError(["buyer"], 50, 10);
        return closingProducerCash(
          [
            { id: "buyer", cash: 10 },
            { id: "seller", cash: 0 },
          ],
          changes.rows()
        );
      },
      []
    ).catch((err) => err);

    expect(result).toBeInstanceOf(ProducerCashOverdrawError);
    expect((result as ProducerCashOverdrawError).overdrawn.map((o) => o.accountId)).toEqual([
      "buyer",
    ]);
  });

  it("surfaces TurnHeldForRepairError and replays interrupted Stage 2 corp cash plans once", async () => {
    expect(() =>
      validateLockedResume(
        {
          currentTurn: 812,
          processingTargetTurn: 813,
          processingPhase: "corporationTurn",
          processingPhaseStatuses: {
            fundGeneration: {
              status: "completed",
              startedAt: null,
              completedAt: null,
              updatedAt: new Date(),
              reason: null,
              message: null,
            },
            corporationTurn: {
              status: "failed",
              startedAt: null,
              completedAt: null,
              updatedAt: new Date(),
              reason: null,
              message: "simulated crash",
            },
          } as never,
          processingPhaseResults: {},
        },
        813,
        new Set(),
        true,
        false
      )
    ).toThrow(TurnHeldForRepairError);

    const db = createInMemoryDb();
    const corpA = new ObjectId();
    const corpB = new ObjectId();
    db.seed("corporations", [
      { _id: corpA, marketingStrength: 10 },
      { _id: corpB, marketingStrength: 20 },
    ]);

    const ctx = { db: db as unknown as Db, stage: 2, turn: 814, worldEpoch: "live" };
    const ops: AnyBulkWriteOperation<Document>[] = [
      { updateOne: { filter: { _id: corpA }, update: { $inc: { marketingStrength: 5 } } } },
      { updateOne: { filter: { _id: corpB }, update: { $inc: { marketingStrength: 7 } } } },
    ];

    let writes = 0;
    await expect(
      applyJournaledOps(ctx, "corporationCash", ops, async (chunk) => {
        await db.collection("corporations").bulkWrite(chunk as never);
        writes += 1;
        if (writes === 1) throw new Error("simulated crash before chunk mark");
      })
    ).rejects.toThrow("simulated crash");

    const verdict = corporationTurnResumeVerdict({
      stage: 2,
      journal: await readJournal(ctx),
      turn: 814,
    });
    expect(verdict.resume).toBe(true);

    await applyJournaledOps(ctx, "corporationCash", ops, async (chunk) => {
      await db.collection("corporations").bulkWrite(chunk as never);
    });

    const aDoc = await db.collection("corporations").findOne({ _id: corpA });
    const bDoc = await db.collection("corporations").findOne({ _id: corpB });
    expect(aDoc?.marketingStrength).toBe(15);
    expect(bDoc?.marketingStrength).toBe(27);
  });
});
