import { describe, expect, it } from "vitest";
import { planBuyerBondRetirement } from "./buyerBondRetirement";

describe("buyer bond retirement quote", () => {
  it("retires only the buyer's lots, retaining third parties and paying no cash", () => {
    const other = { corporationId: "other", units: 2, avgCostPerUnit: 450 };
    const bank = { bankId: "bank", units: 1, charteredTurn: 7 };
    const holders = [
      { corporationId: "buyer", units: 2 },
      other,
      bank,
      { corporationId: "buyer", units: 1 },
    ];
    const result = planBuyerBondRetirement({
      buyerId: "buyer",
      totalIssued: 10000,
      publicFloat: 3,
      centralBankHoldings: 1,
      holders,
    });
    expect(result).toEqual({
      ok: true,
      buyerUnitsRetired: 3,
      faceRetired: 3000,
      remainingTotalIssued: 7000,
      remainingHolders: [other, bank],
      cashToBuyer: 0,
    });
    expect(holders).toHaveLength(4);
  });

  it("retains the entire bond when the buyer holds no units", () => {
    const holders = [{ characterId: "person", units: 1 }];
    expect(
      planBuyerBondRetirement({ buyerId: "buyer", totalIssued: 1000, publicFloat: 0, holders })
    ).toEqual({
      ok: true,
      buyerUnitsRetired: 0,
      faceRetired: 0,
      remainingTotalIssued: 1000,
      remainingHolders: holders,
      cashToBuyer: 0,
    });
  });

  it.each([
    { holders: [{ corporationId: "buyer", units: 1, saleIntentId: "pending" }] },
    { holders: [{ corporationId: "buyer", units: 1, bankTreasuryTradeId: "pending" }] },
    { holders: [{ corporationId: "buyer", characterId: "person", units: 1 }] },
    { holders: [{ corporationId: "buyer", units: -1 }] },
    { holders: [{ corporationId: "buyer", units: 0.5 }] },
    { holders: [{ corporationId: "buyer", units: 2 }] },
  ])("rejects unsafe or inconsistent holdings: %o", ({ holders }) => {
    expect(
      planBuyerBondRetirement({ buyerId: "buyer", totalIssued: 1000, publicFloat: 0, holders }).ok
    ).toBe(false);
  });
});
