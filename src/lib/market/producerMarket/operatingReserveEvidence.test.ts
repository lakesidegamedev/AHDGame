import { describe, expect, it } from "vitest";
import { operatingReserveEvidence } from "./operatingReserveEvidence";

describe("operating reserve evidence", () => {
  it("takes current wages, plant input purchases, and classified upkeep", () => {
    const result = {
      id: "site",
      labourPaid: 12,
      purchases: 7,
      otherOperatingPaid: 40,
      reserveEligibleUpkeepPaid: 28,
      labourArrears: 5,
      arrearsPaid: 11,
      inputsConsumed: 80,
      internalSupplyCharge: 9,
      minorInputPremium: 8,
    };
    expect(
      operatingReserveEvidence({
        worldEpoch: "world",
        turn: 8,
        sites: [{ id: "site", accountId: "company" }],
        results: [result],
      })
    ).toEqual({
      worldEpoch: "world",
      turn: 8,
      sites: [
        {
          producerId: "site",
          accountId: "company",
          wagesPaid: 12,
          inputPurchasesPaid: 7,
          upkeepPaid: 28,
        },
      ],
    });
  });

  it("produces the same witness when frozen rows are replayed in another order", () => {
    const sites = [
      { id: "b", accountId: "c" },
      { id: "a", accountId: "c" },
    ];
    const results = [
      { id: "a", labourPaid: 1, purchases: 2 },
      { id: "b", labourPaid: 0, purchases: 3 },
    ];
    const build = (s: typeof sites, r: typeof results) =>
      operatingReserveEvidence({ worldEpoch: "w", turn: 9, sites: s, results: r });
    expect(JSON.stringify(build(sites, results))).toBe(
      JSON.stringify(build([...sites].reverse(), [...results].reverse()))
    );
  });

  it("rejects incomplete, duplicate, or invalid frozen evidence", () => {
    const input = {
      worldEpoch: "w",
      turn: 1,
      sites: [{ id: "a", accountId: "c" }],
      results: [{ id: "a", labourPaid: 1, purchases: 2 }],
    };
    expect(() => operatingReserveEvidence({ ...input, results: [] })).toThrow();
    expect(() =>
      operatingReserveEvidence({ ...input, results: [...input.results, ...input.results] })
    ).toThrow();
    expect(() =>
      operatingReserveEvidence({ ...input, results: [{ ...input.results[0], purchases: NaN }] })
    ).toThrow();
    expect(() =>
      operatingReserveEvidence({ ...input, sites: [...input.sites, ...input.sites] })
    ).toThrow();
  });
});
