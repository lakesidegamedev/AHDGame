import { describe, expect, it } from "vitest";
import { buildColdWarUnionBalanceSheet } from "./coldWarUnionBalanceSheet";

describe("Cold War Union opening balance sheet", () => {
  it.each([
    ["1953-default", 200_100_000, 1_400_000_000_000, 27_500_000_000, 113_000_000_000],
    ["1979-default", 260_800_000, 2_184_500_000_000, 74_000_000_000, 147_200_000_000],
  ] as const)(
    "combines same-currency stocks for %s",
    (preset, population, gdp, principal, ceiling) => {
      const result = buildColdWarUnionBalanceSheet(preset);
      expect(result.population).toBe(population);
      expect(result.gdp).toBe(gdp);
      expect(result.treasuryBalance).toBe(-principal);
      expect(result.debt).toMatchObject({ principal, ceiling, interestRate: 0.02 });
    }
  );
});
