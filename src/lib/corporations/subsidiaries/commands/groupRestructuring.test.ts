import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: unknown, work: (db: unknown) => unknown) => work(db),
  runWithDbSession: (_db: unknown, work: (session: undefined) => unknown) => work(undefined),
  afterCommit: (_db: unknown, fn: () => unknown) => fn(),
}));
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/corporations/commands/acquisitions/controllerTransferBarrier", () => ({
  controllerTransferBarrierError: vi.fn(async () => null),
}));
vi.mock("@/lib/corporations/commands/acquisitions/referenceValuation", () => ({
  referenceValuation: vi.fn(async (_db: unknown, corp: Corporation) => {
    const val = Math.max(1_000_000, (corp.sharePrice ?? 100) * (corp.totalShares ?? 1000));
    return {
      valuationAnchor: val,
      liquidCapitalAnchor: corp.liquidCapital ?? 0,
      sectorNpvAnchor: 0,
      portfolioAnchor: 0,
      bankEquityAnchor: 0,
      debtAnchor: 0,
      bondDebtAnchor: 0,
      facilityDebtAnchor: 0,
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: val,
    };
  }),
}));
vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCorporations: vi.fn(async () => undefined),
  cleanupShareMarketActivityForCorporationTargets: vi.fn(async () => undefined),
}));
vi.mock("@/lib/corporations/exits/recordCorporationExit", () => ({
  recordCorporationExit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/extraction/assumeExtractionContracts", () => ({
  assumeExtractionContracts: vi.fn(async () => undefined),
}));
vi.mock("@/lib/banking/corporateLoanAssumption", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/banking/corporateLoanAssumption")>()),
  assumeCorporateLoans: vi.fn(async () => []),
}));
vi.mock("@/lib/nationalization/treasury", () => ({
  creditTreasuryProceedsPaired: vi.fn(
    async (_db: unknown, input: { amountLocal: number }) => input.amountLocal
  ),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn(async () => undefined),
  emitTxBulk: vi.fn(async () => undefined),
  loadTxThresholds: vi.fn(async () => ({})),
}));
vi.mock("@/lib/corporations/settlementLock", () => ({
  withCorporationSettlementLock: vi.fn(
    async (
      db: unknown,
      _corpId: unknown,
      _field: unknown,
      _now: unknown,
      run: (db: unknown) => Promise<unknown>
    ) => run(db)
  ),
}));

import { groupManagementView } from "@/lib/corporations/groups/management";
import {
  changeSubsidiaryFocus,
  startGroupMerge,
  startGroupSectorTransfer,
} from "./groupRestructuring";
import {
  cancelGroupSectorTransfer,
  cancelGroupMerge,
  expediteGroupMerge,
} from "./groupMergeLifecycle";
import { settleDueGroupTransitions } from "./groupRestructuringSettle";

describe("subsidiary group restructuring & unformalized visibility", () => {
  let memory: InMemoryDb;
  let db: Db;
  const parentId = new ObjectId();
  const jpmId = new ObjectId();
  const bofaId = new ObjectId();
  const userId = new ObjectId();
  const ceoId = new ObjectId();
  const minorityCharId = new ObjectId();
  const sectorBofaId = new ObjectId();
  const sectorJpmId = new ObjectId();
  const now = new Date("2026-12-07T18:00:00Z");

  beforeEach(() => {
    memory = createInMemoryDb();
    db = memory as unknown as Db;

    memory.seed("gameState", [
      { _id: "current", currentTurn: 482, startingYear: 2027, currentYear: 2036 },
    ]);
    memory.seed("states", [
      { _id: "US-NY", name: "New York", countryId: "US" },
      { _id: "US-NC", name: "North Carolina", countryId: "US" },
    ]);
    memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
    memory.seed("corporations", [
      {
        _id: parentId,
        name: "Ben Harrison Inc",
        countryId: "US",
        type: "manufacturing",
        secondaryType: "technology",
        isPrivate: true,
        userId,
        ceoId,
        ceoType: "character",
        liquidCapital: 300_000_000,
        liquidCurrencyCode: "USD",
        totalShares: 1000,
        sharePrice: 1_000_000,
        shareholders: [{ characterId: ceoId, shares: 1000 }],
        publicFloat: 0,
      },
      {
        _id: jpmId,
        name: "JPMorgan Chase",
        tickerSymbol: "JPM",
        countryId: "US",
        type: "financial",
        isPrivate: false,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        ceoType: "npp",
        liquidCapital: 1_100_000,
        liquidCurrencyCode: "USD",
        totalShares: 10_000,
        sharePrice: 31_000,
        shareholders: [{ corporationId: parentId, shares: 10_000 }],
        publicFloat: 0,
        subsidiaryFormalizedAtTurn: 100,
        bankCharter: {
          type: "universal",
          status: "active",
          currency: "USD",
          charteredTurn: 50,
          postedCapital: 120_000_000,
          depositOffset: 0,
          lendingOffset: 0,
          cashReserves: 195_000_000,
          npcDeposits: 620_000_000,
          playerDeposits: 200_000_000,
          totalDeposits: 820_000_000,
          totalLoans: 640_000_000,
          interbankDebt: 5_000_000,
        },
      },
      {
        _id: bofaId,
        name: "Bank of America",
        tickerSymbol: "BAC",
        countryId: "US",
        type: "financial",
        isPrivate: false,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        ceoType: "npp",
        liquidCapital: 2_900_000,
        liquidCurrencyCode: "USD",
        totalShares: 10_000,
        sharePrice: 42_000,
        shareholders: [
          { corporationId: parentId, shares: 5_520 },
          { characterId: minorityCharId, shares: 2_480 },
        ],
        publicFloat: 2_000,
        bankCharter: {
          type: "retail",
          status: "active",
          currency: "USD",
          charteredTurn: 60,
          postedCapital: 75_000_000,
          depositOffset: 0,
          lendingOffset: 0,
          cashReserves: 130_000_000,
          npcDeposits: 400_000_000,
          playerDeposits: 110_000_000,
          totalDeposits: 510_000_000,
          totalLoans: 390_000_000,
          interbankDebt: 0,
        },
      },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: sectorJpmId,
        corporationId: jpmId,
        countryId: "US",
        stateId: "US-NY",
        sectorType: "financial",
        revenue: 1_000_000,
        capacity: 10,
      },
      {
        _id: sectorBofaId,
        corporationId: bofaId,
        countryId: "US",
        stateId: "US-NC",
        sectorType: "financial",
        revenue: 1_500_000,
        capacity: 12,
      },
    ]);
    memory.seed("bankLoans", [
      { _id: new ObjectId(), bankCorporationId: bofaId, outstanding: 10_000_000, status: "active" },
    ]);
    memory.seed("interbankLoans", [
      {
        _id: new ObjectId(),
        lenderCorporationId: bofaId,
        borrowerCorporationId: jpmId,
        principal: 5_000_000,
        outstanding: 5_000_000,
        status: "current",
      },
    ]);
    memory.seed("savingsAccounts", [
      { _id: new ObjectId(), holder: bofaId.toString(), status: "open", balance: 500_000 },
    ]);
    memory.seed("characters", [
      {
        _id: minorityCharId,
        currencyBalances: { savingsHolder: { USD: bofaId.toString() } },
      },
    ]);
  });

  async function loadCorp(id: ObjectId): Promise<Corporation> {
    return (await memory.collection("corporations").findOne({ _id: id })) as unknown as Corporation;
  }

  it("includes unformalized majority-controlled subsidiaries (like 55.2% BofA) in groupManagementView", async () => {
    const view = await groupManagementView(db, await loadCorp(parentId), userId.toString());
    expect(view).not.toBeNull();
    const bofa = view!.members.find((m) => m.id === bofaId.toString());
    expect(bofa).toBeDefined();
    expect(bofa?.isFormalized).toBe(false);
    expect(bofa?.parentControl?.votingPercent).toBeCloseTo(55.2, 1);
    expect(bofa?.bankCharter?.currency).toBe("USD");
  });

  it("executes a timed stock-for-stock two-bank merger with charter consolidation and custom design", async () => {
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "stock",
      design: {
        name: "Ben Harrison Bank",
        isPrivate: false,
        tickerSymbol: "BHB",
        brandColor: "#10b981",
        primaryType: "financial",
        secondaryType: null,
        ceoSource: "to",
        dividendFloorPct: 15,
        directiveSource: "to",
      },
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(start.endsTurn).toBe(482 + 36);

    const parentMid = await loadCorp(parentId);
    expect(parentMid.pendingGroupTransitions).toHaveLength(1);
    expect(parentMid.groupAdvisorySchedules).toHaveLength(1);
    expect(parentMid.groupAdvisorySchedules![0]!.countryId).toBe("US");
    expect(parentMid.groupAdvisorySchedules![0]!.startTurn).toBe(483);
    expect(parentMid.groupAdvisorySchedules![0]!.endTurn).toBe(518);

    const jpmMid = await loadCorp(jpmId);
    expect(jpmMid.groupRestructuringPenalty?.mergeUntilTurn).toBe(518);

    const settled = await settleDueGroupTransitions(
      db,
      [parentMid, jpmMid, await loadCorp(bofaId)],
      518,
      now
    );
    expect(settled.mergesCompleted).toBe(1);

    const merged = await loadCorp(jpmId);
    expect(merged.name).toBe("Ben Harrison Bank");
    expect(merged.tickerSymbol).toBe("BHB");
    expect(merged.brandColor).toBe("#10b981");
    expect(merged.bankCharter?.type).toBe("universal");
    expect(merged.bankCharter?.postedCapital).toBe(195_000_000);
    expect(merged.bankCharter?.totalDeposits).toBe(1_330_000_000);
    expect(merged.bankCharter?.interbankDebt).toBe(0);
    const holderSum = merged.shareholders.reduce((s, h) => s + h.shares, 0);
    expect(holderSum + (merged.publicFloat ?? 0)).toBe(merged.totalShares);
    expect(merged.publicFloat).toBeGreaterThan(0);

    const bofaAfter = await memory.collection("corporations").findOne({ _id: bofaId });
    expect(bofaAfter).toBeNull();
    const movedSectors = await memory
      .collection("corporateSectors")
      .find({ corporationId: jpmId })
      .toArray();
    expect(movedSectors).toHaveLength(2);
    const rekeyedLoans = await memory
      .collection("bankLoans")
      .find({ bankCorporationId: jpmId })
      .toArray();
    expect(rekeyedLoans).toHaveLength(1);
    const rekeyedSavings = await memory
      .collection("savingsAccounts")
      .find({ holder: jpmId.toString() })
      .toArray();
    expect(rekeyedSavings).toHaveLength(1);
  });

  it("releases the absorbed corporation's ticker before the survivor claims it", async () => {
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "stock",
      design: {
        name: "Ben Harrison Bank",
        isPrivate: false,
        tickerSymbol: "BAC",
        brandColor: "#10b981",
        primaryType: "financial",
        secondaryType: null,
        ceoSource: "to",
        dividendFloorPct: 15,
        directiveSource: "to",
      },
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    // Emulate corporations_tickerSymbol_unique: settlement must never leave
    // two corporations holding the same ticker, even transiently.
    const rawCollection = db.collection.bind(db);
    const guardedDb = {
      collection: (name: string) => {
        const col = rawCollection(name);
        if (name !== "corporations") return col;
        return new Proxy(col, {
          get(target, prop, receiver) {
            if (prop === "updateOne") {
              return async (
                filter: Parameters<typeof target.updateOne>[0],
                update: Parameters<typeof target.updateOne>[1],
                options?: Parameters<typeof target.updateOne>[2]
              ) => {
                const result = await target.updateOne(filter, update, options);
                const docs = (await target.find({}).toArray()) as Array<{
                  tickerSymbol?: unknown;
                }>;
                const seen = new Set<string>();
                for (const doc of docs) {
                  if (typeof doc.tickerSymbol !== "string") continue;
                  if (seen.has(doc.tickerSymbol)) {
                    const err = new Error("E11000 duplicate key error") as Error & {
                      code: number;
                    };
                    err.code = 11000;
                    throw err;
                  }
                  seen.add(doc.tickerSymbol);
                }
                return result;
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    } as unknown as Db;

    const settled = await settleDueGroupTransitions(
      guardedDb,
      [await loadCorp(parentId), await loadCorp(jpmId), await loadCorp(bofaId)],
      518,
      now
    );
    expect(settled.failed).toBe(0);
    expect(settled.mergesCompleted).toBe(1);
    const merged = await loadCorp(jpmId);
    expect(merged.tickerSymbol).toBe("BAC");
    expect(await memory.collection("corporations").findOne({ _id: bofaId })).toBeNull();
  });

  it("cancels a pending handoff once, retaining the fee and cooling down both companies", async () => {
    const site = new ObjectId();
    memory.seed("corporateSectors", [
      {
        _id: site,
        corporationId: jpmId,
        countryId: "US",
        stateId: "US-NY",
        sectorType: "technology",
        revenue: 500000,
        capacity: 5,
      },
    ]);
    const actor = { userId: userId.toString() };
    const start = {
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      sectorIds: [site.toString()],
      actor,
      now,
    };
    const started = await startGroupSectorTransfer(db, {
      ...start,
      parent: await loadCorp(parentId),
      turn: 482,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const parent = await loadCorp(parentId);
    const input = { parent, transitionId: started.transitionId, turn: 484, actor, now };
    await expect(
      cancelGroupSectorTransfer(db, { ...input, actor: { userId: new ObjectId().toString() } })
    ).resolves.toMatchObject({ status: 403 });
    await expect(
      cancelGroupSectorTransfer(db, { ...input, turn: started.endsTurn })
    ).resolves.toMatchObject({ status: 409 });
    await expect(cancelGroupSectorTransfer(db, input)).resolves.toEqual({
      ok: true,
      cooldownUntilTurn: 496,
    });
    await expect(cancelGroupSectorTransfer(db, input)).resolves.toMatchObject({ status: 409 });
    const after = await loadCorp(parentId);
    expect(after.pendingGroupTransitions).toHaveLength(0);
    expect(after.liquidCapital).toBe(parent.liquidCapital);
    expect(after.groupAdvisorySchedules).toEqual(parent.groupAdvisorySchedules);
    for (const corp of [after, await loadCorp(jpmId)]) {
      expect(corp.lastGroupTransferTurn).toBe(484);
      expect(corp.groupRestructuringPenalty?.transferUntilTurn).toBeUndefined();
    }
    await expect(
      startGroupSectorTransfer(db, { ...start, parent: after, turn: 495 })
    ).resolves.toMatchObject({ status: 409 });
    await expect(
      startGroupSectorTransfer(db, { ...start, parent: after, turn: 496 })
    ).resolves.toMatchObject({ ok: true });
  });

  it("supports bidirectional timed sector transfers and blocks non-100%-owned subsidiaries", async () => {
    const blocked = await startGroupSectorTransfer(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: parentId.toString(),
      sectorIds: [sectorBofaId.toString()],
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(blocked.ok).toBe(false);

    // Add a non-financial sector to JPM so we can take it back to parent without emptying bank.
    const techSectorId = new ObjectId();
    memory.seed("corporateSectors", [
      {
        _id: techSectorId,
        corporationId: jpmId,
        countryId: "US",
        stateId: "US-NY",
        sectorType: "technology",
        revenue: 500_000,
        capacity: 5,
      },
    ]);

    const started = await startGroupSectorTransfer(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      sectorIds: [techSectorId.toString()],
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.endsTurn).toBe(482 + 12);

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId)],
      494,
      now
    );
    expect(settled.transfersCompleted).toBe(1);
    const moved = await memory.collection("corporateSectors").findOne({ _id: techSectorId });
    expect((moved as { corporationId: ObjectId }).corporationId.equals(parentId)).toBe(true);
  });

  it("changes a wholly-owned subsidiary's specialization with fee, cooldown, and advisory schedule", async () => {
    const res = await changeSubsidiaryFocus(db, {
      parent: await loadCorp(parentId),
      targetCorpId: jpmId.toString(),
      primaryType: "technology",
      secondaryType: "financial",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(res.ok).toBe(true);
    const updated = await loadCorp(jpmId);
    expect(updated.type).toBe("technology");
    expect(updated.secondaryType).toBe("financial");
    expect(updated.typeSwitchTurn).toBe(482);
    expect(updated.typeSwitchCooldownUntilTurn).toBe(482 + 72);

    const again = await changeSubsidiaryFocus(db, {
      parent: await loadCorp(parentId),
      targetCorpId: jpmId.toString(),
      primaryType: "media",
      secondaryType: null,
      actor: { userId: userId.toString() },
      turn: 490,
      now,
    });
    expect(again.ok).toBe(false);
  });

  it("aborts a cash/wholly-owned merge at settlement if minority shares appeared during the window", async () => {
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    // Simulate JPM issuing shares to a new minority shareholder during the 24-turn merge window.
    await memory.collection("corporations").updateOne(
      { _id: jpmId },
      {
        $set: {
          totalShares: 12_000,
          shareholders: [
            { corporationId: parentId, shares: 10_000 },
            { characterId: minorityCharId, shares: 2_000 },
          ],
        },
      }
    );

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId)],
      start.endsTurn,
      now
    );
    expect(settled.mergesCompleted).toBe(0);
    expect(settled.aborted).toBe(1);
    // Absorbed corp must survive so minority equity is never silently deleted.
    expect(await memory.collection("corporations").findOne({ _id: jpmId })).not.toBeNull();
    const parentAfter = await loadCorp(parentId);
    expect(parentAfter.pendingGroupTransitions ?? []).toHaveLength(0);
    const jpmAfter = await loadCorp(jpmId);
    expect(jpmAfter.groupRestructuringPenalty?.mergeUntilTurn).toBeUndefined();
  });

  it("aborts a stock-for-stock merge at settlement if parent voting control would drop to 50% or below", async () => {
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "stock",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    // Simulate BofA having dual-class voting control (parent holds >50% votes via superShares
    // but only 20% economic equity) while JPM is at 55% parent-owned. Because BofA superShares
    // do not carry over onto JPM, the stock rollover drops combined parent voting control <= 50%.
    await memory.collection("corporations").updateOne(
      { _id: jpmId },
      {
        $set: {
          shareholders: [
            { corporationId: parentId, shares: 5_500 },
            { characterId: minorityCharId, shares: 4_500 },
          ],
        },
      }
    );
    await memory.collection("corporations").updateOne(
      { _id: bofaId },
      {
        $set: {
          superShareMultiplier: 10,
          shareholders: [
            { corporationId: parentId, shares: 2_000, superShares: 2_000 },
            { characterId: minorityCharId, shares: 8_000 },
          ],
        },
      }
    );

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId), await loadCorp(bofaId)],
      start.endsTurn,
      now
    );
    expect(settled.mergesCompleted).toBe(0);
    expect(settled.aborted).toBe(1);
    expect(await memory.collection("corporations").findOne({ _id: bofaId })).not.toBeNull();
    const parentAfter = await loadCorp(parentId);
    expect(parentAfter.pendingGroupTransitions ?? []).toHaveLength(0);
  });

  it("pulls the transition and clears penalties if a counterparty disappears before settlement", async () => {
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "stock",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    // Simulate absorbed corp being dissolved before the merge finishes.
    await memory.collection("corporations").deleteOne({ _id: bofaId });

    expect((await loadCorp(parentId)).groupAdvisorySchedules ?? []).toHaveLength(1);

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId)],
      start.endsTurn,
      now
    );
    expect(settled.mergesCompleted).toBe(0);
    expect(settled.aborted).toBe(1);
    const parentAfter = await loadCorp(parentId);
    expect(parentAfter.pendingGroupTransitions ?? []).toHaveLength(0);
    expect(parentAfter.groupAdvisorySchedules ?? []).toHaveLength(0);
    const jpmAfter = await loadCorp(jpmId);
    expect(jpmAfter.groupRestructuringPenalty?.mergeUntilTurn).toBeUndefined();
  });

  it("enforces the 48-turn merger cooldown on fromCorp as well as toCorp", async () => {
    // Make BofA 100% owned so JPM stays wholly owned after the first merge and can
    // attempt a subsequent wholly-owned absorption into the parent without needing buyout pools.
    await memory.collection("corporations").updateOne(
      { _id: bofaId },
      {
        $set: {
          shareholders: [{ corporationId: parentId, shares: 10_000 }],
          publicFloat: 0,
        },
      }
    );

    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId), await loadCorp(bofaId)],
      start.endsTurn,
      now
    );

    const jpmSettled = await loadCorp(jpmId);
    expect(jpmSettled.lastGroupMergeTurn).toBe(518);

    // Putting JPM in the Absorb (fromCorp) slot must still be blocked for 48 turns.
    const blockedSwap = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 518 + 47,
      now,
    });
    expect(blockedSwap.ok).toBe(false);
    if (!blockedSwap.ok) {
      expect(blockedSwap.status).toBe(409);
      expect(blockedSwap.error).toContain("1 more turn");
    }

    // At turn 518 + 48, cooldown has cleared.
    const allowedAfter = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 518 + 48,
      now,
    });
    expect(allowedAfter.ok).toBe(true);
  });

  it("cancels an in-progress merger, clears penalties, refunds unspent advisory, and prevents double-refund", async () => {
    const cashBefore = (await loadCorp(parentId)).liquidCapital;
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const parentMid = await loadCorp(parentId);
    const feeDebited = cashBefore - parentMid.liquidCapital;
    const viewMid = await groupManagementView(db, parentMid, userId.toString());
    expect(viewMid!.activeAdvisoryPerTurnAnchor).toBe(
      Math.round(parentMid.pendingGroupTransitions![0]!.advisoryPerTurnAnchor)
    );

    // Cancel after 6 turns elapsed (turns 483..488 delivered, 18 turns left).
    const cancelled = await cancelGroupMerge(db, {
      parent: parentMid,
      transitionId: start.transitionId,
      actor: { userId: userId.toString() },
      turn: 488,
      now,
    });
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.elapsedTurns).toBe(6);
    expect(cancelled.unspentTurns).toBe(18);
    expect(cancelled.buyoutRetained).toBe(false);

    const parentAfter = await loadCorp(parentId);
    const jpmAfter = await loadCorp(jpmId);
    expect(parentAfter.pendingGroupTransitions ?? []).toHaveLength(0);
    expect(parentAfter.groupAdvisorySchedules ?? []).toHaveLength(0);
    expect(parentAfter.groupRestructuringPenalty?.mergeUntilTurn).toBeUndefined();
    expect(jpmAfter.groupRestructuringPenalty?.mergeUntilTurn).toBeUndefined();
    expect(parentAfter.lastGroupMergeTurn).toBeUndefined();
    expect(jpmAfter.lastGroupMergeTurn).toBeUndefined();

    // Exact cash conservation: paid = 20% regulatory + 6/24 advisory + refund.
    const expectedRegulatory = Math.round(feeDebited * 0.2);
    const expectedAdvisory = feeDebited - expectedRegulatory;
    const expectedRefund = Math.round((expectedAdvisory * 18) / 24);
    expect(cancelled.refundLocal).toBe(expectedRefund);
    expect(parentAfter.liquidCapital).toBe(parentMid.liquidCapital + expectedRefund);

    // View advisory spend immediately drops to 0.
    const viewAfter = await groupManagementView(db, parentAfter, userId.toString());
    expect(viewAfter!.activeAdvisoryPerTurnAnchor).toBe(0);

    // Repeating cancel on a stale parent snapshot cannot double-refund.
    const repeat = await cancelGroupMerge(db, {
      parent: parentMid,
      transitionId: start.transitionId,
      actor: { userId: userId.toString() },
      turn: 488,
      now,
    });
    expect(repeat.ok).toBe(false);
    expect((await loadCorp(parentId)).liquidCapital).toBe(parentAfter.liquidCapital);
  });

  it("supports speeding up a merger at initiation and mid-flight down to the 12-turn floor", async () => {
    // 1. Initiation speedup: 24t -> 12t costs baseFee + 3x baseFee (100% of speedup -> financial_services).
    const cashStart = (await loadCorp(parentId)).liquidCapital;
    const fastStart = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      targetTurns: 12,
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(fastStart.ok).toBe(true);
    if (!fastStart.ok) return;
    expect(fastStart.endsTurn).toBe(482 + 12);
    const parentFast = await loadCorp(parentId);
    const fastTr = parentFast.pendingGroupTransitions![0]!;
    expect(fastTr.kind).toBe("merge");
    if (fastTr.kind === "merge") {
      expect(fastTr.baseTurns).toBe(24);
      expect(fastTr.speedupFeeAnchor).toBe(fastTr.baseIntegrationFeeAnchor! * 3);
      expect(cashStart - parentFast.liquidCapital).toBe(
        fastTr.baseIntegrationFeeAnchor! + fastTr.speedupFeeAnchor!
      );
    }

    // Cancel immediately so we can test mid-merger speedup cleanly on the same pair.
    const cancelFast = await cancelGroupMerge(db, {
      parent: parentFast,
      transitionId: fastStart.transitionId,
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(cancelFast.ok).toBe(true);

    // 2. Start standard 24t merge at turn 482, then accelerate mid-flight on turn 488 down to 12t.
    const stdStart = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(stdStart.ok).toBe(true);
    if (!stdStart.ok) return;
    expect(stdStart.endsTurn).toBe(506);

    const parentBeforeBoost = await loadCorp(parentId);
    const boost = await expediteGroupMerge(db, {
      parent: parentBeforeBoost,
      transitionId: stdStart.transitionId,
      targetTotalTurns: 12,
      actor: { userId: userId.toString() },
      turn: 488,
      now,
    });
    expect(boost.ok).toBe(true);
    if (!boost.ok) return;
    expect(boost.endsTurn).toBe(494);
    expect(boost.totalTurns).toBe(12);
    expect(boost.turnsSaved).toBe(12);

    const parentAfterBoost = await loadCorp(parentId);
    const jpmAfterBoost = await loadCorp(jpmId);
    expect(parentAfterBoost.liquidCapital).toBe(parentBeforeBoost.liquidCapital - boost.extraLocal);
    expect(parentAfterBoost.groupRestructuringPenalty?.mergeUntilTurn).toBe(494);
    expect(jpmAfterBoost.groupRestructuringPenalty?.mergeUntilTurn).toBe(494);
    expect(parentAfterBoost.groupAdvisorySchedules).toHaveLength(1);
    expect(parentAfterBoost.groupAdvisorySchedules![0]!.startTurn).toBe(489);
    expect(parentAfterBoost.groupAdvisorySchedules![0]!.endTurn).toBe(494);

    // View active advisory spend reconciles with the repacked transition rate on turn 488.
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 488 } });
    const viewBoost = await groupManagementView(db, parentAfterBoost, userId.toString());
    expect(viewBoost!.activeAdvisoryPerTurnAnchor).toBe(Math.round(boost.advisoryPerTurnAnchor));

    // Cannot speed up below the 12-turn floor.
    const belowFloor = await expediteGroupMerge(db, {
      parent: parentAfterBoost,
      transitionId: stdStart.transitionId,
      targetTotalTurns: 10,
      actor: { userId: userId.toString() },
      turn: 488,
      now,
    });
    expect(belowFloor.ok).toBe(false);

    // Settles cleanly on the accelerated turn 494 and prunes the schedule.
    const settled = await settleDueGroupTransitions(
      db,
      [parentAfterBoost, jpmAfterBoost],
      494,
      now
    );
    expect(settled.mergesCompleted).toBe(1);
    expect(settled.schedulesPruned).toBe(1);
  });

  it("allows stock-for-stock merge into a private subsidiary when design lists it publicly", async () => {
    await memory
      .collection("corporations")
      .updateOne({ _id: jpmId }, { $set: { isPrivate: true }, $unset: { tickerSymbol: "" } });
    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: bofaId.toString(),
      toCorpId: jpmId.toString(),
      dealMode: "stock",
      design: {
        name: "Public Combined Bank",
        isPrivate: false,
        tickerSymbol: "PCB",
        primaryType: "financial",
        secondaryType: null,
        ceoSource: "to",
        dividendFloorPct: 10,
        directiveSource: "to",
      },
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId), await loadCorp(jpmId), await loadCorp(bofaId)],
      start.endsTurn,
      now
    );
    expect(settled.mergesCompleted).toBe(1);
    const merged = await loadCorp(jpmId);
    expect(merged.isPrivate).toBe(false);
    expect(merged.tickerSymbol).toBe("PCB");
  });

  it("reconciles funded advisory schedules to the exact debited local cash under non-unit FX", async () => {
    // Use an exotic FX rate where integer local rounding shifts anchor value if not reconciled.
    const fxRate = 0.000137;
    await memory
      .collection("exchangeRates")
      .insertOne({ _id: "EXX", currencyCode: "EXX", rate: fxRate });
    await memory
      .collection("corporations")
      .updateOne(
        { _id: parentId },
        { $set: { liquidCurrencyCode: "EXX", liquidCapital: 500_000_000 } }
      );

    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const parentAfterStart = await loadCorp(parentId);
    const startDebitedLocal = 500_000_000 - parentAfterStart.liquidCapital;
    const startSchedule = parentAfterStart.groupAdvisorySchedules![0]!;
    const startTr = parentAfterStart.pendingGroupTransitions![0]!;
    expect(startTr.kind).toBe("merge");
    if (startTr.kind !== "merge") return;
    const regLocal = Math.round(startTr.baseIntegrationFeeAnchor! * 0.2 * fxRate);
    expect(startSchedule.perTurnAnchor * 24).toBeCloseTo(
      (startDebitedLocal - regLocal) / fxRate,
      6
    );

    const boost = await expediteGroupMerge(db, {
      parent: parentAfterStart,
      transitionId: start.transitionId,
      targetTotalTurns: 18,
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(boost.ok).toBe(true);
    if (!boost.ok) return;

    const parentAfterBoost = await loadCorp(parentId);
    const boostDebitedLocal = parentAfterStart.liquidCapital - parentAfterBoost.liquidCapital;
    expect(boostDebitedLocal).toBe(boost.extraLocal);
    // Funded speedup anchor and repacked schedule match the exact local debit converted to anchor.
    expect(boost.extraAdvisoryAnchor).toBeCloseTo(boostDebitedLocal / fxRate, 6);
    const boostedSchedule = parentAfterBoost.groupAdvisorySchedules![0]!;
    expect(boostedSchedule.perTurnAnchor * 18).toBeCloseTo(
      Math.round(startSchedule.perTurnAnchor * 24) + boostDebitedLocal / fxRate,
      4
    );
  });

  it("distinguishes outstanding bonds, IMF facilities, and negative cash when blocking a merge", async () => {
    const { referenceValuation } =
      await import("@/lib/corporations/commands/acquisitions/referenceValuation");
    const mockVal = vi.mocked(referenceValuation);

    mockVal.mockResolvedValueOnce({
      valuationAnchor: 310_000_000,
      liquidCapitalAnchor: 1_100_000,
      sectorNpvAnchor: 0,
      portfolioAnchor: 0,
      bankEquityAnchor: 0,
      debtAnchor: 5_000_000,
      bondDebtAnchor: 5_000_000,
      facilityDebtAnchor: 0,
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: 305_000_000,
    });
    mockVal.mockResolvedValueOnce({
      valuationAnchor: 1_000_000_000,
      liquidCapitalAnchor: 300_000_000,
      sectorNpvAnchor: 0,
      portfolioAnchor: 0,
      bankEquityAnchor: 0,
      debtAnchor: 0,
      bondDebtAnchor: 0,
      facilityDebtAnchor: 0,
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: 1_000_000_000,
    });

    const bondRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(bondRes.ok).toBe(false);
    if (!bondRes.ok) {
      expect(bondRes.error).toContain("outstanding bonds");
      expect(bondRes.error).not.toContain("negative cash");
    }

    await memory
      .collection("corporations")
      .updateOne({ _id: jpmId }, { $set: { imfFacilityPrincipalOutstanding: 2_000_000 } });
    mockVal.mockResolvedValueOnce({
      valuationAnchor: 310_000_000,
      liquidCapitalAnchor: 1_100_000,
      sectorNpvAnchor: 0,
      portfolioAnchor: 0,
      bankEquityAnchor: 0,
      debtAnchor: 2_000_000,
      bondDebtAnchor: 0,
      facilityDebtAnchor: 2_000_000,
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: 308_000_000,
    });
    mockVal.mockResolvedValueOnce({
      valuationAnchor: 1_000_000_000,
      liquidCapitalAnchor: 300_000_000,
      sectorNpvAnchor: 0,
      portfolioAnchor: 0,
      bankEquityAnchor: 0,
      debtAnchor: 0,
      bondDebtAnchor: 0,
      facilityDebtAnchor: 0,
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: 1_000_000_000,
    });

    const imfRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(imfRes.ok).toBe(false);
    if (!imfRes.ok) {
      expect(imfRes.error).toContain("IMF facility");
    }

    await memory
      .collection("corporations")
      .updateOne(
        { _id: jpmId },
        { $set: { imfFacilityPrincipalOutstanding: 0, liquidCapital: -50_000 } }
      );
    const negRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(negRes.ok).toBe(false);
    if (!negRes.ok) {
      expect(negRes.error).toContain("negative cash");
    }
  });

  it("transfers held bonds, shares, index funds, and IMF receivables on group merge instead of blocking", async () => {
    const { referenceValuation } =
      await import("@/lib/corporations/commands/acquisitions/referenceValuation");
    const { cleanupShareMarketActivityForCorporationTargets } =
      await import("@/lib/corporations/cleanupShareMarketActivity");
    const mockVal = vi.mocked(referenceValuation);

    const thirdCorpId = new ObjectId();
    const sovIssuerId = new ObjectId();
    const sovBondId = new ObjectId();
    const fundId = new ObjectId();
    const posFromId = new ObjectId();
    const imfDebtorId = new ObjectId();

    await memory.collection("corporations").insertMany([
      {
        _id: thirdCorpId,
        name: "Third Corp",
        countryId: "US",
        type: "energy",
        totalShares: 1000,
        publicFloat: 400,
        shareholders: [
          { corporationId: parentId, shares: 100, avgCostPerShare: 10 },
          { corporationId: jpmId, shares: 100, avgCostPerShare: 20 },
        ],
      },
      {
        _id: imfDebtorId,
        name: "Distressed Corp",
        countryId: "US",
        type: "retail",
        totalShares: 1000,
        shareholders: [],
        imfBailoutActive: true,
        imfBailoutImfCorporationId: jpmId,
      },
    ]);
    memory.seed("bonds", [
      {
        _id: sovBondId,
        corporationId: sovIssuerId,
        issuerType: "sovereign",
        issuerName: "Japan",
        currencyCode: "JPY",
        faceValue: 1000,
        totalIssued: 100_000_000,
        matured: false,
        publicFloat: 10_000,
        holders: [{ corporationId: jpmId, units: 53_150, avgCostPerUnit: 1000 }],
      },
    ]);
    memory.seed("indexFundPositions", [
      {
        _id: posFromId,
        fundId,
        holderKind: "corporation",
        corporationId: jpmId,
        units: 25,
        legacyUnits: 0,
        avgNavAnchor: 120,
      },
    ]);

    // Simulate non-zero portfolioAnchor both at start AND at settlement (e.g. NPP treasury buying bonds mid-merge).
    for (let i = 0; i < 4; i++) {
      mockVal.mockResolvedValueOnce({
        valuationAnchor: i % 2 === 0 ? 310_000_000 : 1_000_000_000,
        liquidCapitalAnchor: i % 2 === 0 ? 1_100_000 : 300_000_000,
        sectorNpvAnchor: 0,
        portfolioAnchor: i % 2 === 0 ? 55_000_000 : 0,
        bankEquityAnchor: 0,
        debtAnchor: 0,
        bondDebtAnchor: 0,
        facilityDebtAnchor: 0,
        bankLoanDebtAnchor: 0,
        minimumPriceAnchor: i % 2 === 0 ? 310_000_000 : 1_000_000_000,
      });
    }

    const start = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;

    const settled = await settleDueGroupTransitions(
      db,
      [await loadCorp(parentId)],
      start.endsTurn,
      now
    );
    expect(settled.mergesCompleted).toBe(1);
    expect(settled.aborted).toBe(0);

    // Held sovereign bond moved to parent.
    const bondAfter = (await memory.collection("bonds").findOne({ _id: sovBondId })) as {
      holders: Array<{ corporationId?: ObjectId; units: number }>;
    };
    expect(bondAfter.holders).toEqual([
      expect.objectContaining({ corporationId: parentId, units: 53_150 }),
    ]);

    // Held shares in thirdCorp merged into parent with weighted avgCostPerShare = 15.
    const thirdAfter = await loadCorp(thirdCorpId);
    expect(thirdAfter.shareholders).toEqual([
      expect.objectContaining({ corporationId: parentId, shares: 200, avgCostPerShare: 15 }),
    ]);

    // Index fund position reassigned to parent.
    const fundAfter = (await memory
      .collection("indexFundPositions")
      .findOne({ _id: posFromId })) as { corporationId: ObjectId; units: number };
    expect(fundAfter.corporationId.equals(parentId)).toBe(true);
    expect(fundAfter.units).toBe(25);

    // IMF receivable lender reassigned to parent.
    const debtorAfter = await loadCorp(imfDebtorId);
    expect(debtorAfter.imfBailoutImfCorporationId?.equals(parentId)).toBe(true);

    // Target share-market activity cleaned up before shell deletion.
    expect(cleanupShareMarketActivityForCorporationTargets).toHaveBeenCalledWith(
      db,
      [jpmId],
      now,
      expect.any(Boolean)
    );
  });

  it("rolls subsidiary bond payoff into parent upfront merger cost and retires bonds on start", async () => {
    const bondId1 = new ObjectId();
    const bondId2 = new ObjectId();
    const holderCharId = new ObjectId();
    memory.seed("characters", [
      { _id: holderCharId, name: "Bond Investor", countryId: "US", cashOnHand: 0 },
    ]);
    memory.seed("bonds", [
      {
        _id: bondId1,
        corporationId: jpmId,
        issuerType: "corporation",
        currencyCode: "USD",
        faceValue: 1000,
        totalIssued: 43_000,
        couponRate: 5,
        matured: false,
        publicFloat: 0,
        holders: [{ characterId: holderCharId, units: 43 }],
      },
      {
        _id: bondId2,
        corporationId: jpmId,
        issuerType: "corporation",
        currencyCode: "USD",
        faceValue: 1000,
        totalIssued: 38_000,
        couponRate: 5,
        matured: false,
        publicFloat: 0,
        holders: [{ characterId: holderCharId, units: 38 }],
      },
    ]);

    const parentBefore = await loadCorp(parentId);
    const start = await startGroupMerge(db, {
      parent: parentBefore,
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(start.bondsMatured).toBe(2);
    expect(start.bondPayoffAnchor).toBe(81_000);

    // Bonds are retired and holder received exact face value ($81,000).
    const remainingOpen = await memory
      .collection("bonds")
      .countDocuments({ corporationId: jpmId, matured: false });
    expect(remainingOpen).toBe(0);
    const holderAfter = (await memory.collection("characters").findOne({ _id: holderCharId })) as {
      cashOnHand?: number;
      currencyBalances?: { personal?: { USD?: number } };
    };
    expect((holderAfter.currencyBalances?.personal?.USD ?? 0) + (holderAfter.cashOnHand ?? 0)).toBe(
      81_000
    );

    // Parent paid exact integration fee (2.5M + 5% * 310M = 18M) + bond payoff (81k).
    const parentAfter = await loadCorp(parentId);
    expect(parentBefore.liquidCapital - parentAfter.liquidCapital).toBe(18_000_000 + 81_000);
  });

  it("blocks upfront on IMF-managed bonds, circular ownership loops, and cross-currency bank loans", async () => {
    const imfBondId = new ObjectId();
    await memory
      .collection("corporations")
      .updateOne({ _id: jpmId }, { $set: { imfBailoutActive: true } });
    memory.seed("bonds", [
      {
        _id: imfBondId,
        corporationId: jpmId,
        issuerType: "corporation",
        currencyCode: "USD",
        faceValue: 1000,
        totalIssued: 50_000,
        matured: false,
        publicFloat: 0,
        holders: [],
      },
    ]);

    const imfBondRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(imfBondRes.ok).toBe(false);
    if (!imfBondRes.ok) {
      expect(imfBondRes.error).toContain("IMF restructuring");
    }

    // Clear IMF bailout and bonds, then test cross-currency ordinary bank loan upfront block.
    await memory
      .collection("corporations")
      .updateOne({ _id: jpmId }, { $set: { imfBailoutActive: false } });
    await memory.collection("bonds").deleteMany({});
    memory.seed("bankLoans", [
      {
        _id: new ObjectId(),
        borrowerType: "corporation",
        borrowerId: jpmId,
        currency: "JPY",
        status: "current",
        outstanding: 10_000_000,
      },
    ]);
    const loanRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: parentId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(loanRes.ok).toBe(false);
    if (!loanRes.ok) {
      expect(loanRes.error).toContain("JPY");
    }

    // Clear bank loans, then test circular ownership loop when merging two siblings holding parent shares.
    await memory.collection("bankLoans").deleteMany({});
    await memory.collection("corporations").updateOne(
      { _id: parentId },
      {
        $set: {
          shareholders: [
            { characterId: ceoId, shares: 450 },
            { corporationId: jpmId, shares: 300 },
            { corporationId: bofaId, shares: 250 },
          ],
        },
      }
    );
    const cycleRes = await startGroupMerge(db, {
      parent: await loadCorp(parentId),
      fromCorpId: jpmId.toString(),
      toCorpId: bofaId.toString(),
      dealMode: "cash",
      actor: { userId: userId.toString() },
      turn: 482,
      now,
    });
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) {
      expect(cycleRes.error).toContain("circular ownership loop");
    }
  });
});
