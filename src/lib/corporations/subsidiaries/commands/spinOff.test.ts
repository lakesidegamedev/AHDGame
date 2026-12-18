vi.mock("@/lib/db/withAtomicResult", () => ({
  withAtomicResult: (_db: Db, work: (db: Db) => Promise<unknown>) => work(_db),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { CEO_INITIAL_SHARES } from "@/lib/constants/corporations";
import { AUTOPILOT_MODIFIERS } from "@/lib/corporations/autopilot";
import { makeNppCorpDecision } from "@/lib/turn/npp/makeCorpDecision";

vi.mock("../nppCeoSelection", () => ({
  pickOrCreateNppCeoForNewCorp: vi.fn(async () => new ObjectId()),
}));

vi.mock("@/lib/financialTxLog/emit", () => ({ emitTx: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/nationalization/treasury", () => ({
  creditTreasuryProceedsPaired: vi.fn(async (_db, input: { amountLocal: number }) =>
    Math.round(input.amountLocal)
  ),
}));

import { emitTx } from "@/lib/financialTxLog/emit";
import { creditTreasuryProceedsPaired } from "@/lib/nationalization/treasury";
import { spinOff } from "./spinOff";
import { spinOffCostAnchor } from "../constants";
import { autoGrantedNodeIds, getTreeForType } from "@/lib/techTree/rules/selectors";
import { techTransferMinimumAnchor, techTransferStrengthGrants } from "../techTransfer";

const parentId = new ObjectId();
const callerUserId = new ObjectId(); // parent owner + parent CEO's user
const parentCeoCharId = new ObjectId();
const candidateCharId = new ObjectId();
const candidateUserId = new ObjectId();

function parentCorp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: parentId,
    name: "Parent Co",
    userId: callerUserId,
    ceoId: parentCeoCharId,
    ceoType: "character",
    ceoVacant: false,
    countryId: "US",
    headquartersState: "CA",
    liquidCapital: 100_000_000,
    liquidCurrencyCode: "USD",

    ...overrides,
  } as any as Corporation;
}

function sector(id: ObjectId, revenue: number): CorporateSector {
  return {
    _id: id,
    corporationId: parentId,
    countryId: "US",
    stateId: "CA",
    sectorType: "technology",
    revenue,
    currentGrowthCost: 1000,
  } as any as CorporateSector;
}

let db: MockDb;
const sectorA = new ObjectId();
const sectorB = new ObjectId();

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  // Parent's sectors of the requested type.
  db.collection("corporateSectors").find = vi.fn().mockReturnValue({
    toArray: async () => [sector(sectorA, 5_000_000), sector(sectorB, 2_000_000)],
  });
  // characters.findOne resolves candidate vs parent CEO by _id.
  db.collection("characters").findOne = vi.fn().mockImplementation(async (q: { _id: ObjectId }) => {
    if (q._id.equals(candidateCharId)) return { _id: candidateCharId, userId: candidateUserId };
    if (q._id.equals(parentCeoCharId)) return { _id: parentCeoCharId, userId: callerUserId };
    return null;
  });
  // No sibling formalized subsidiaries.
  db.collection("corporations").find = vi.fn().mockReturnValue({ toArray: async () => [] });
  // Atomic debit succeeds.
  db.collection("corporations").findOneAndUpdate = vi
    .fn()
    .mockResolvedValue({ liquidCapital: 90_000_000 });
  // Sequential id.
  db.collection("counters").findOneAndUpdate = vi.fn().mockResolvedValue({ seq: 42 });
});

const baseInput = {
  callerUserId,
  sectorType: "technology" as const,
  name: "Tech Spinoff",
  tickerSymbol: "TSPN",
  appointedCeoType: "character" as const,
  appointedCeoCharacterId: candidateCharId,
  turn: 1000,
  now: new Date(),
};

describe("spinOff", () => {
  it("happy path: creates a wholly parent-owned private subsidiary", async () => {
    const result = await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    expect(result.ok).toBe(true);

    const insert = db.collection("corporations").insertOne as ReturnType<typeof vi.fn>;
    expect(insert).toHaveBeenCalledTimes(1);

    const doc = insert.mock.calls[0][0] as any;
    // 100% parent ownership, private, no float, marked as spin-off + formalized.
    expect(doc.shareholders).toHaveLength(1);
    expect(doc.shareholders[0].corporationId.equals(parentId)).toBe(true);
    expect(doc.shareholders[0].shares).toBe(CEO_INITIAL_SHARES);
    expect(doc.publicFloat).toBe(0);
    expect(doc.isPrivate).toBe(true);
    expect(doc.isSpinOff).toBe(true);
    expect(doc.spunOffFromCorpId.equals(parentId)).toBe(true);
    expect(doc.subsidiaryFormalizedAtTurn).toBe(1000);
    expect(doc.type).toBe("technology");
    // CEO is the appointed human, userId is that human (not the parent).
    expect(doc.ceoType).toBe("character");
    expect(doc.userId.equals(candidateUserId)).toBe(true);
  });

  it("holds an NPP spin-off's founding budgets until its own first result", async () => {
    const inheritedSector = {
      ...sector(sectorA, 900_000_000),
      realizedRevenue: 500_000_000,
      profitMargin: 30,
    };
    db.collection("corporateSectors").find = vi.fn().mockReturnValue({
      toArray: async () => [inheritedSector],
    });
    const result = await spinOff(db as unknown as Db, {
      ...baseInput,
      parent: parentCorp({ liquidCapital: 10_000_000_000 }),
      appointedCeoType: "npp",
      appointedCeoCharacterId: undefined,
      startingCashLocal: 500_000_000,
    });
    expect(result.ok).toBe(true);
    const insert = vi.mocked(db.collection("corporations").insertOne);
    const subsidiary = insert.mock.calls[0][0] as unknown as Corporation;
    expect(subsidiary).toMatchObject({
      ceoType: "npp",
      marketingBudget: 0,
      logisticsBudget: 0,
      rdBudget: 0,
    });
    const decide = (
      corp: Corporation,
      turn: number,
      settledBudgetBasis?: { revenue: number; incomePreDividends: number }
    ) =>
      makeNppCorpDecision(
        {
          corp,
          sectors: [{ ...inheritedSector, corporationId: subsidiary._id }],
          turn,
          now: baseInput.now,
          modifiers: AUTOPILOT_MODIFIERS,
          settledBudgetBasis,
        },
        new Map(),
        new Set<string>(),
        () => null
      ).updates;

    const before = decide(subsidiary, baseInput.turn + 1);
    expect(before).not.toHaveProperty("marketingBudget");
    expect(before).not.toHaveProperty("logisticsBudget");
    expect(before).not.toHaveProperty("rdBudget");
    expect(decide(subsidiary, baseInput.turn + 5)).not.toHaveProperty("marketingBudget");

    expect(
      decide(subsidiary, baseInput.turn + 5, { revenue: 1_000_000, incomePreDividends: 300_000 })
    ).toMatchObject({ marketingBudget: 960_000, logisticsBudget: 720_000, rdBudget: 384_000 });
    expect(
      decide({ ...subsidiary, earningsHistory: [0] }, baseInput.turn + 5).marketingBudget
    ).toBeGreaterThan(0);
  });

  it("grants the passed-decade baseline tech a newly founded corp gets (S#363)", async () => {
    db.collection("gameState").findOne = vi
      .fn()
      .mockResolvedValue({ _id: "current", sectorTechTreesEnabled: true, currentYear: 1991 });
    const result = await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    expect(result.ok).toBe(true);
    const doc = (db.collection("corporations").insertOne as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as Corporation;
    const expected = autoGrantedNodeIds("technology", 1991);
    expect(expected.length).toBeGreaterThan(0);
    expect(doc.unlockedTechNodeIds).toEqual(expected);
  });

  it("pays the incorporation fee to the treasury and ledgers both legs", async () => {
    const result = await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    expect(result.ok).toBe(true);

    // The fee is government revenue, not destroyed money.
    const credited = vi.mocked(creditTreasuryProceedsPaired).mock.calls[0][1];
    expect(credited.countryId).toBe("US");
    expect(credited.flow).toBe("incorporation_fee");
    const feeToTreasury = credited.amountLocal as number;
    expect(feeToTreasury).toBeGreaterThan(0);

    const legs = vi.mocked(emitTx).mock.calls.map((c) => c[1]);
    const paid = legs.find((l) => l.type === "corp_capital_seed");
    const received = legs.find((l) => l.type === "gov_tax_revenue");
    expect(paid).toBeDefined();
    expect(received).toBeDefined();
    // Debit and credit net to zero: nothing leaks.
    expect((paid?.amount ?? 0) + (received?.amount ?? 0)).toBe(0);
    expect(received?.countryId).toBe("US");
  });

  it("transfers all sectors of the type to the new corp (re-denominated)", async () => {
    await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    const upd = db.collection("corporateSectors").updateOne as ReturnType<typeof vi.fn>;
    const moves = upd.mock.calls.filter((call) => call[1]?.$set?.corporationId != null);
    expect(moves).toHaveLength(2);

    const setArg = moves[0][1] as any;
    expect(setArg.$set).toHaveProperty("corporationId");
    // Same currency (USD→USD) ⇒ revenue is preserved through the re-denomination.
    expect(setArg.$set.revenue).toBe(5_000_000);
  });

  it("moves and charges only the selected operations", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentCorp(),
      ...baseInput,
      sectorIds: [sectorA.toString()],
    });
    expect(result.ok).toBe(true);
    const updateOperation = db.collection("corporateSectors").updateOne as ReturnType<typeof vi.fn>;
    const moves = updateOperation.mock.calls.filter(([, update]) => update?.$set?.corporationId);
    expect(moves).toHaveLength(1);
    expect(moves[0][0]._id).toEqual(sectorA);
    const fee = vi.mocked(creditTreasuryProceedsPaired).mock.calls[0][1].amountLocal;
    expect(fee).toBe(spinOffCostAnchor(1));
  });

  it.each([
    { sectorIds: [] },
    { sectorIds: [sectorA.toString(), sectorA.toString()] },
    { sectorIds: [new ObjectId().toString()] },
  ])("rejects invalid selection %j before writes", async ({ sectorIds }) => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentCorp(),
      ...baseInput,
      sectorIds,
    });
    expect(result.ok).toBe(false);
    expect(db.collection("corporations").insertOne).not.toHaveBeenCalled();
  });

  it("mid-build spin-off: the queue and CIP move with the sector and are NOT FX-rescaled", async () => {
    // A sector spun off mid-build. spinOff is a REASSIGN (same doc, new
    // corporationId), so the plant state must ride along untouched — and the
    // ₳-anchored capex fields must never go through the revenue
    // re-denomination round-trip alongside it.
    const midBuild = {
      ...sector(sectorA, 5_000_000),
      capitalStock: 640,
      buildQueue: [
        { unitsOrdered: 200, costPaidAnchor: 9_000_000, startTurn: 990, onlineTurn: 1010 },
      ],
      constructionInProgressAnchor: 9_000_000,
      plantsStartTurn: 900,
    } as any;
    db.collection("corporateSectors").find = vi
      .fn()
      .mockReturnValue({ toArray: async () => [midBuild] });

    // A JPY parent spinning out a JPY subsidiary: revenue IS re-denominated,
    // the capex fields must not be — the rate is the whole hazard here.
    await spinOff(db as unknown as Db, {
      parent: parentCorp({ liquidCurrencyCode: "JPY" }),
      ...baseInput,
    });

    const upd = db.collection("corporateSectors").updateOne as ReturnType<typeof vi.fn>;
    const move = upd.mock.calls.find((call) => call[1]?.$set?.corporationId != null);
    expect(move).toBeDefined();
    const setArg = (move![1] as any).$set;
    // Ownership moves.
    expect(setArg).toHaveProperty("corporationId");
    // The reassign never touches the plant fields: they stay on the doc as-is,
    // so the update must not restate them at all.
    expect(setArg).not.toHaveProperty("buildQueue");
    expect(setArg).not.toHaveProperty("constructionInProgressAnchor");
    expect(setArg).not.toHaveProperty("capitalStock");
    expect(setArg).not.toHaveProperty("plantsStartTurn");
    // And nothing was deleted/recreated, which is what would lose them.
    const del = db.collection("corporateSectors").deleteOne as ReturnType<typeof vi.fn>;
    expect(del).not.toHaveBeenCalled();
  });

  it("rejects when the spin-off cooldown has not elapsed", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentCorp({ lastSpinOffTurn: 995 }),
      ...baseInput,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects chaining (parent is itself a formalized subsidiary)", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentCorp({ subsidiaryFormalizedAtTurn: 10 }),
      ...baseInput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it("rejects when the parent has no sector of the requested type", async () => {
    db.collection("corporateSectors").find = vi.fn().mockReturnValue({ toArray: async () => [] });
    const result = await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    expect(result.ok).toBe(false);
  });

  it("enforces the one-person rule (candidate == parent owner)", async () => {
    db.collection("characters").findOne = vi.fn().mockResolvedValue({
      _id: candidateCharId,
      userId: callerUserId, // same human as the parent owner/CEO
    });
    const result = await spinOff(db as unknown as Db, { parent: parentCorp(), ...baseInput });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });
});

describe("spinOff technology transfer", () => {
  const techTree = getTreeForType("technology");
  const generic1989 = techTree.find((node) => node.decadeId === "1989" && node.lane === "generic")!;
  const sector1989 = techTree.find((node) => node.decadeId === "1989" && node.lane === "sector")!;

  function parentWithTech(overrides: Partial<Corporation> = {}): Corporation {
    return parentCorp({
      type: "technology",
      unlockedTechNodeIds: [
        ...autoGrantedNodeIds("technology", 1991),
        generic1989.id,
        sector1989.id,
      ],
      techDecadeLane: { "1989": "generic" },
      techDecadeChosenTurn: { "1989": 900 },
      marketingStrength: 40,
      logisticsStrength: 30,
      frontierResearchSpent: 0,
      ...overrides,
    });
  }

  beforeEach(() => {
    db.collection("gameState").findOne = vi
      .fn()
      .mockResolvedValue({ _id: "current", sectorTechTreesEnabled: true, currentYear: 1991 });
  });

  it("moves the nodes to the subsidiary and prices the transfer at cost plus premium", async () => {
    const minimum = techTransferMinimumAnchor([generic1989, sector1989]);
    const premium = 250_000;
    const price = minimum + premium;
    const startingCashLocal = price + 1_000_000;
    const result = await spinOff(db as unknown as Db, {
      parent: parentWithTech({ liquidCapital: startingCashLocal * 10 }),
      ...baseInput,
      startingCashLocal,
      transferTechNodeIds: [generic1989.id, sector1989.id],
      techTransferPremiumLocal: premium,
    });
    expect(result.ok).toBe(true);

    const sub = (db.collection("corporations").insertOne as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as Corporation;
    expect(sub.liquidCapital).toBe(1_000_000);
    expect(sub.unlockedTechNodeIds).toEqual(
      expect.arrayContaining([generic1989.id, sector1989.id])
    );
    expect(sub.unlockedTechNodeIds).toEqual(
      expect.arrayContaining(autoGrantedNodeIds("technology", 1991))
    );
    expect(sub.techDecadeLane).toEqual({ "1989": "generic" });
    expect(sub.techDecadeChosenTurn).toEqual({ "1989": 900 });
    const grants = techTransferStrengthGrants([generic1989, sector1989]);
    expect(sub.marketingStrength).toBe(grants.marketingStrength);
    expect(sub.logisticsStrength).toBe(grants.logisticsStrength);

    const parentUpdates = (
      db.collection("corporations").updateOne as ReturnType<typeof vi.fn>
    ).mock.calls.filter((call) => call[1]?.$pull?.unlockedTechNodeIds);
    expect(parentUpdates).toHaveLength(1);
    expect(parentUpdates[0][0].unlockedTechNodeIds.$all).toEqual(
      expect.arrayContaining([generic1989.id, sector1989.id])
    );
    expect(parentUpdates[0][1].$inc.liquidCapital).toBe(price);
    expect(parentUpdates[0][1].$unset).toBeDefined();

    const transfers = vi
      .mocked(emitTx)
      .mock.calls.map((call) => call[1])
      .filter((tx) => tx.type === "corp_tech_transfer");
    expect(transfers).toHaveLength(2);
    const seller = transfers.find((tx) => tx.amount > 0);
    const buyer = transfers.find((tx) => tx.amount < 0);
    expect(seller?.amount).toBe(price);
    expect(buyer?.amount).toBe(-price);
  });

  it("rejects technology the parent does not own and writes nothing", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentWithTech(),
      ...baseInput,
      startingCashLocal: 10_000_000,
      transferTechNodeIds: ["technology-1989-99"],
    });
    expect(result.ok).toBe(false);
    expect(db.collection("corporations").insertOne).not.toHaveBeenCalled();
  });

  it("rejects a premium with no technology transfer", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentWithTech(),
      ...baseInput,
      techTransferPremiumLocal: 5_000,
    });
    expect(result.ok).toBe(false);
  });

  it("requires starting working capital to cover the minimum transfer price", async () => {
    const result = await spinOff(db as unknown as Db, {
      parent: parentWithTech(),
      ...baseInput,
      startingCashLocal: 0,
      transferTechNodeIds: [generic1989.id],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/must cover the technology transfer price/);
  });
});
