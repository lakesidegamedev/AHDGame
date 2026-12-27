import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";

vi.mock("@/lib/corporations/reservedCorporateHoldings", () => ({
  resolveControllingCorporateParent: vi.fn(),
  loadReservedCorporatePositions: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/corporations/commands/acquisitions/controllerTransferBarrier", () => ({
  controllerTransferBarrierError: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/corporations/commands/acquisitions/referenceValuation", () => ({
  referenceValuation: vi.fn(),
}));
vi.mock("@/lib/currency/corporationCapital", () => ({
  loadFxRatesByCurrency: vi.fn().mockResolvedValue(new Map([["USD", 1]])),
  fxRateForCorpFromMap: vi.fn().mockReturnValue(1),
  resolveCorpLiquidCurrencyCode: vi.fn().mockReturnValue("USD"),
  corpCapitalToAnchor: (v: number) => v,
  corpLiquidCapitalToAnchor: (v: number) => v,
  anchorToCorpCapital: (v: number) => v,
  anchorToCorpLiquidCapital: (v: number) => v,
}));
vi.mock("../groupTransitionGuard", () => ({
  hasPendingGroupTransitionBetween: vi.fn().mockResolvedValue(false),
}));
vi.mock("./groupRestructuring", () => ({
  executeMinorityFreezeOutBuyout: vi.fn(),
}));
vi.mock("@/lib/corporations/mergerReview/divestiture", () => ({
  reconcileGroupDivestitureForCorporation: vi.fn().mockResolvedValue(0),
}));

import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import { referenceValuation } from "@/lib/corporations/commands/acquisitions/referenceValuation";
import { executeMinorityFreezeOutBuyout } from "./groupRestructuring";
import { executeSubsidiaryMinorityBuyout, quoteSubsidiaryMinorityBuyout } from "./minorityBuyout";

const parentId = new ObjectId();
const subId = new ObjectId();
const ceoUserId = new ObjectId();
const ceoCharId = new ObjectId();
const otherUserId = new ObjectId();

function makeParent(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: parentId,
    name: "Parent Holdings",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 5_000_000,
    userId: ceoUserId,
    ceoId: ceoCharId,
    ceoType: "character",
    ceoVacant: false,
    totalShares: 100_000,
    sharePrice: 50,
    shareholders: [{ characterId: ceoCharId, shares: 100_000 }],
    ...overrides,
  } as Corporation;
}

function makeSub(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: subId,
    name: "Target Sub",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 250_000,
    userId: new ObjectId(),
    ceoId: new ObjectId(),
    ceoType: "npp",
    ceoVacant: false,
    isPrivate: false,
    totalShares: 100_000,
    publicFloat: 10_000,
    sharePrice: 20,
    shareholders: [
      { corporationId: parentId, shares: 70_000 },
      { characterId: new ObjectId(), shares: 20_000 },
    ],
    ...overrides,
  } as Corporation;
}

function makeDb(parent: Corporation | null): Db {
  return {
    collection: (name: string) => {
      if (name === "corporations") {
        return {
          findOne: vi.fn().mockResolvedValue(parent),
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  } as unknown as Db;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveControllingCorporateParent).mockResolvedValue({
    corporationId: parentId,
    ownershipPct: 70,
  });
  vi.mocked(referenceValuation).mockResolvedValue({
    minimumPriceAnchor: 1_000_000,
  } as never);
  vi.mocked(executeMinorityFreezeOutBuyout).mockResolvedValue({
    ok: true,
    paidAnchor: 660_000,
  });
});

describe("subsidiary minority buyout command", () => {
  it("quotes statutory buyout cost for a >50% controlled subsidiary", async () => {
    const db = makeDb(makeParent());
    const result = await quoteSubsidiaryMinorityBuyout(db, {
      sub: makeSub(),
      callerUserId: ceoUserId,
      callerCharacterId: ceoCharId.toString(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quote.eligible).toBe(true);
    expect(result.quote.minorityShares).toBe(30_000);
    expect(result.quote.totalCostAnchor).toBe(660_000);
    expect(result.quote.totalCostParentLocal).toBe(660_000);
    expect(result.quote.affordable).toBe(true);
  });

  it("rejects callers who are not the controlling parent CEO", async () => {
    const db = makeDb(makeParent());
    const result = await executeSubsidiaryMinorityBuyout(db, {
      sub: makeSub(),
      callerUserId: otherUserId,
      turn: 500,
      now: new Date(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(403);
    expect(executeMinorityFreezeOutBuyout).not.toHaveBeenCalled();
  });

  it("executes atomic minority freeze-out and converts subsidiary to private wholly-owned", async () => {
    const db = makeDb(makeParent());
    const result = await executeSubsidiaryMinorityBuyout(db, {
      sub: makeSub(),
      callerUserId: ceoUserId,
      callerCharacterId: ceoCharId.toString(),
      turn: 500,
      now: new Date(),
    });
    expect(result).toEqual({
      ok: true,
      paidAnchor: 660_000,
      paidParentLocal: 660_000,
      parentCurrency: "USD",
      minoritySharesBought: 30_000,
      nowWhollyOwned: true,
    });
    expect(executeMinorityFreezeOutBuyout).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ _id: parentId }),
      expect.objectContaining({ _id: subId }),
      660_000,
      500,
      expect.any(Date),
      expect.any(String),
      { convertToPrivate: true }
    );
  });

  it("blocks execution when parent treasury cannot cover the statutory buyout cost", async () => {
    const db = makeDb(makeParent({ liquidCapital: 100_000 }));
    const result = await executeSubsidiaryMinorityBuyout(db, {
      sub: makeSub(),
      callerUserId: ceoUserId,
      callerCharacterId: ceoCharId.toString(),
      turn: 500,
      now: new Date(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.error).toContain("Insufficient parent corporate funds");
    expect(executeMinorityFreezeOutBuyout).not.toHaveBeenCalled();
  });
});
