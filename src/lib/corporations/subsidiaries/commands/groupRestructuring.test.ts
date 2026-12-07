import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: unknown, work: (db: unknown) => unknown) => work(db),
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
      bankLoanDebtAnchor: 0,
      minimumPriceAnchor: val,
    };
  }),
}));
vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCorporations: vi.fn(async () => undefined),
}));
vi.mock("@/lib/corporations/exits/recordCorporationExit", () => ({
  recordCorporationExit: vi.fn(async () => undefined),
}));
vi.mock("@/lib/extraction/assumeExtractionContracts", () => ({
  assumeExtractionContracts: vi.fn(async () => undefined),
}));
vi.mock("@/lib/banking/corporateLoanAssumption", () => ({
  assumeCorporateLoans: vi.fn(async () => undefined),
}));
vi.mock("@/lib/nationalization/treasury", () => ({
  creditTreasuryProceedsPaired: vi.fn(
    async (_db: unknown, input: { amountLocal: number }) => input.amountLocal
  ),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn(async () => undefined),
}));

import { groupManagementView } from "@/lib/corporations/groups/management";
import {
  changeSubsidiaryFocus,
  startGroupMerge,
  startGroupSectorTransfer,
} from "./groupRestructuring";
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
    const jpmAfter = await loadCorp(jpmId);
    expect(jpmAfter.groupRestructuringPenalty?.mergeUntilTurn).toBeUndefined();
  });
});
