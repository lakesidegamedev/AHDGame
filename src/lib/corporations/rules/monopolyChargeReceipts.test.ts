import { describe, expect, it } from "vitest";
import {
  addMonopolyCharge,
  monopolyChargeReceipts,
  type MonopolyChargeTotals,
} from "./monopolyChargeReceipts";

const charge = (amount: number) => [
  { key: "regulatoryBurden" as const, label: "Monopoly charge", pp: -5, amount: -amount },
  { key: "homeLocation" as const, label: "Home location", pp: 3, amount: 40 },
];

describe("monopoly charge receipts", () => {
  it("sends the treasury exactly what rivals did not receive", () => {
    const totals: MonopolyChargeTotals = new Map();
    addMonopolyCharge(totals, {
      countryId: "US",
      effects: charge(100),
      dominanceCost: undefined,
      rivalPayout: undefined,
    });
    addMonopolyCharge(totals, {
      countryId: "US",
      effects: undefined,
      dominanceCost: undefined,
      rivalPayout: 30,
    });
    addMonopolyCharge(totals, {
      countryId: "UK",
      effects: charge(10),
      dominanceCost: undefined,
      rivalPayout: undefined,
    });
    const receipts = monopolyChargeReceipts(totals);
    expect(receipts).toEqual(
      new Map([
        ["US", 70],
        ["UK", 10],
      ])
    );
    for (const [country, row] of totals)
      expect(row.paidToRivals + (receipts.get(country) ?? 0)).toBe(row.charged);
  });

  it("adds the dominance cost to what the treasury receives", () => {
    const totals: MonopolyChargeTotals = new Map();
    addMonopolyCharge(totals, {
      countryId: "US",
      effects: charge(100),
      dominanceCost: 40,
      rivalPayout: 30,
    });
    expect(monopolyChargeReceipts(totals).get("US")).toBe(110);
  });

  it("never credits a country that paid rivals more than it collected", () => {
    const totals: MonopolyChargeTotals = new Map();
    addMonopolyCharge(totals, {
      countryId: "US",
      effects: charge(10),
      dominanceCost: undefined,
      rivalPayout: 25,
    });
    expect(monopolyChargeReceipts(totals).size).toBe(0);
  });

  it("ignores bonuses and bad numbers", () => {
    const totals: MonopolyChargeTotals = new Map();
    addMonopolyCharge(totals, {
      countryId: "US",
      effects: charge(Number.NaN),
      dominanceCost: undefined,
      rivalPayout: NaN,
    });
    expect(totals.size).toBe(0);
  });
});
