import { describe, expect, it } from "vitest";
import { federalTransfers, type FederalBudgetMember } from "./federalBudget";

const member = (
  countryId: string,
  gdpAnnual: number,
  population: number,
  cash = 1e12
): FederalBudgetMember => ({ countryId, gdpAnnual, population, cash });

const total = (transfers: Map<string, number>) =>
  [...transfers.values()].reduce((sum, amount) => sum + amount, 0);

describe("federalTransfers", () => {
  it("moves money from richer members to poorer ones and creates none", () => {
    const transfers = federalTransfers([member("FR", 48e9, 40e6), member("IT", 17e9, 47e6)], 48);
    expect(transfers.get("FR")).toBeLessThan(0);
    expect(transfers.get("IT")).toBeGreaterThan(0);
    expect(total(transfers)).toBeCloseTo(0, 4);
  });

  it("moves nothing between equally rich members", () => {
    const transfers = federalTransfers([member("A", 10e9, 10e6), member("B", 20e9, 20e6)], 48);
    for (const amount of transfers.values()) expect(amount).toBeCloseTo(0, 4);
  });

  it("skips a payer that cannot cover its share and pays the rest out in proportion", () => {
    const poor = [member("C", 5e9, 20e6), member("D", 5e9, 20e6)];
    const full = federalTransfers([member("A", 40e9, 20e6), member("B", 40e9, 20e6), ...poor], 48);
    const short = federalTransfers(
      [member("A", 40e9, 20e6), member("B", 40e9, 20e6, 0), ...poor],
      48
    );
    expect(short.has("B")).toBe(false);
    expect(short.get("C")).toBeCloseTo(full.get("C")! / 2, 4);
    expect(total(short)).toBeCloseTo(0, 4);
  });

  it("needs two members whose economies the game models", () => {
    expect(federalTransfers([member("A", 10e9, 10e6), member("B", 0, 10e6)], 48).size).toBe(0);
  });
});
