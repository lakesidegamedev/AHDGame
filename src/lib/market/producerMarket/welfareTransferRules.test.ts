import { describe, expect, it } from "vitest";
import {
  EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES,
  householdTransferFunding,
} from "./publicBuyerRules";
import { stateWelfareTransferFunding, sumStateWelfareSpending } from "./welfareTransferRules";

describe("welfareTransferRules & federal social transfer aliases", () => {
  it("sums state welfare, social services, unemployment, and direct payment categories", () => {
    expect(
      sumStateWelfareSpending({
        education: 100,
        healthcare: 80,
        welfare: 25,
        unemployment: 15,
        directPayments: 10,
      })
    ).toBe(50);
    expect(sumStateWelfareSpending(undefined)).toBe(0);
  });

  it("delivers state welfare spending strictly to that state's own households", () => {
    const rows = stateWelfareTransferFunding({
      wallets: [
        { accountId: "hh:US_CA", stateId: "US_CA", countryId: "US" },
        { accountId: "hh:US_TX", stateId: "US_TX", countryId: "US" },
      ],
      stateWelfareAnnualAnchorByState: new Map([
        ["US_CA", 48_000_000_000],
        ["US_TX", 12_000_000_000],
      ]),
      plantShareByCountry: new Map([["US", 0.01]]),
      turnsPerYear: 48,
    });
    expect(rows).toHaveLength(2);
    const ca = rows.find((r) => r.stateId === "US_CA")!;
    const tx = rows.find((r) => r.stateId === "US_TX")!;
    expect(ca.amount).toBeCloseTo(10_000_000, 2);
    expect(tx.amount).toBeCloseTo(2_500_000, 2);
    expect(ca.amount).toBe(tx.amount * 4);
  });

  it("keeps live householdTransferFunding unchanged by default and includes expanded keys only when opted in", () => {
    const liveDefault = householdTransferFunding(
      [{ countryId: "UK", byCategory: { social: 480_000_000, ubi: 48_000_000 } }],
      [{ accountId: "hh:UK_ENG", countryId: "UK", stateId: "UK_ENG" }],
      new Map([["UK", new Map([["UK_ENG", 1]])]]),
      new Map([["UK", 0.1]]),
      48
    );
    expect(liveDefault).toHaveLength(0);

    const ukTransfers = householdTransferFunding(
      [{ countryId: "UK", byCategory: { social: 480_000_000, ubi: 48_000_000 } }],
      [{ accountId: "hh:UK_ENG", countryId: "UK", stateId: "UK_ENG" }],
      new Map([["UK", new Map([["UK_ENG", 1]])]]),
      new Map([["UK", 0.1]]),
      48,
      EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES
    );
    expect(ukTransfers).toHaveLength(1);
    expect(ukTransfers[0]!.amount).toBeCloseTo(1_100_000, 2);
  });
});
