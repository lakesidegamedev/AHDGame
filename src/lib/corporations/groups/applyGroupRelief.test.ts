import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Corporation } from "@/lib/db/types";
import { DEFAULT_TX_THRESHOLDS } from "@/lib/db/types/financialTxLog";
import { emitTxBulk } from "@/lib/financialTxLog/emit";

const parentId = new ObjectId();
const subId = new ObjectId();

const creditCorpLiquidCapital = vi.fn();
const debitTreasuryCompensation = vi.fn();

vi.mock("./groupMembership", () => {
  const membership = () => ({
    membersByRootId: new Map([[parentId.toString(), [parentId.toString(), subId.toString()]]]),
    rootByCorpId: new Map([
      [parentId.toString(), parentId.toString()],
      [subId.toString(), parentId.toString()],
    ]),
  });
  return {
    resolveFormalizedGroups: vi.fn(async () => membership()),
    resolveGroupRows: vi.fn(membership),
  };
});
vi.mock("@/lib/currency/corporationCapital", () => ({
  anchorToCorpLiquidCapital: (amount: number) => amount,
  fxRateForCorpFromMap: vi.fn((_corp, rates: ReadonlyMap<string, number>) => rates.get("USD")),
  loadFxRatesByCurrency: vi.fn(async () => new Map([["USD", 1]])),
  resolveCorpLiquidCurrencyCode: () => "USD",
}));
vi.mock("@/lib/financialTxLog/atomicCashGuard", () => ({
  creditCorpLiquidCapital: (...args: unknown[]) => creditCorpLiquidCapital(...args),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTxBulk: vi.fn(),
  loadTxThresholds: vi.fn(() => DEFAULT_TX_THRESHOLDS),
}));
vi.mock("@/lib/nationalization/treasuryLedger", () => ({
  resolveTreasuryCashOptions: vi.fn(async () => ({ context: null })),
}));
vi.mock("@/lib/nationalization/treasury", () => ({
  debitTreasuryCompensation: (...args: unknown[]) => debitTreasuryCompensation(...args),
}));

import { applyGroupLossRelief } from "./applyGroupRelief";

const corporations = [
  { _id: parentId, name: "Parent", countryId: "US" },
  { _id: subId, name: "Sub", countryId: "US" },
] as Corporation[];
const collection = vi.fn((name: string) => ({
  find: () => ({ toArray: async () => (name === "corporations" ? corporations : []) }),
}));
const db = { collection } as never;

const snapshots = [
  { corpId: parentId, incomePreDividends: 1_000_000, federalTaxPaid: 200_000, stateTaxPaid: 0 },
  { corpId: subId, incomePreDividends: -500_000, federalTaxPaid: 0, stateTaxPaid: 0 },
];

describe("applyGroupLossRelief", () => {
  beforeEach(() => {
    creditCorpLiquidCapital.mockReset();
    debitTreasuryCompensation.mockReset();
    vi.mocked(emitTxBulk).mockClear();
    collection.mockClear();
  });

  it("debits the treasury in anchor terms before crediting the corporation", async () => {
    const order: string[] = [];
    debitTreasuryCompensation.mockImplementation(async () => order.push("debit"));
    creditCorpLiquidCapital.mockImplementation(async () => order.push("credit"));

    const result = await applyGroupLossRelief(db, snapshots, 10, new Date());

    expect(result.corpsCredited).toBe(1);
    expect(order).toEqual(["debit", "credit"]);
    expect(debitTreasuryCompensation.mock.calls[0][2]).toBe(result.totalReliefAnchor);
  });

  it("does not credit the corporation when the treasury debit is refused", async () => {
    debitTreasuryCompensation.mockRejectedValue(new Error("insufficient treasury cash"));

    const result = await applyGroupLossRelief(db, snapshots, 10, new Date());

    expect(creditCorpLiquidCapital).not.toHaveBeenCalled();
    expect(result.corpsCredited).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(emitTxBulk).not.toHaveBeenCalled();
  });

  it("uses the supplied corporations and emits a bulk receipt for successful credits", async () => {
    const now = new Date();
    const result = await applyGroupLossRelief(db, snapshots, 10, now, {
      corporations,
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      thresholds: DEFAULT_TX_THRESHOLDS,
    });

    expect(collection).not.toHaveBeenCalledWith("corporations");
    expect(debitTreasuryCompensation.mock.calls[0]?.[5]).toMatchObject({
      flow: "group_loss_relief",
      key: `group-relief:10:${parentId.toHexString()}`,
    });
    expect(emitTxBulk).toHaveBeenCalledExactlyOnceWith(
      db,
      [
        expect.objectContaining({
          type: "corp_group_relief",
          subjectId: parentId,
          amount: result.totalReliefAnchor,
          createdAt: now,
        }),
      ],
      DEFAULT_TX_THRESHOLDS
    );
  });
});
