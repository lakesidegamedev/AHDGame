import { expect, it } from "vitest";
import {
  compareCreditWindow,
  compareCompetitionCredits,
  type CompetitionGroup,
} from "./competitionTrial";

function firm(id: string, patch: Partial<CompetitionGroup> = {}): CompetitionGroup {
  return {
    id,
    eligible: true,
    priorRevenue: 100,
    revenue: 1000,
    earnings: 50,
    paidWages: 200,
    typicalPayroll: 200,
    cash: 1000,
    outsideSales: 900,
    outsidePurchases: 100,
    specialistCosts: 100,
    ...patch,
  };
}
const large = firm("large", {
  priorRevenue: 10_000_000,
  revenue: 1_000_000,
  earnings: 200_000,
  cash: 100_000,
});
const recipients = Array.from({ length: 15 }, (_, i) => firm("firm" + i));
const columns = ["salesCents", "payrollCents", "salesWithFocusCents"] as const;

it("protects a 10% margin and two payrolls, with no collection below either limit", () => {
  const run = (patch: Partial<CompetitionGroup>) =>
    compareCompetitionCredits([{ ...large, ...patch }, ...recipients]).poolCents;
  expect(run({})).toBe(10000);
  expect(run({ earnings: 100_000 })).toBe(0);
  expect(run({ earnings: -200 })).toBe(0);
  expect(run({ cash: 400 })).toBe(0);
  expect(run({ cash: 403 })).toBe(300);
  expect(run({ eligible: false })).toBe(0);
});

it("conserves the same cents under every option with a single 10% cap per group", () => {
  const inputs = [
    large,
    ...recipients,
    firm("bigClaim", {
      revenue: 1e6,
      outsideSales: 1e6,
      paidWages: 1e5,
      typicalPayroll: 1e5,
      specialistCosts: 1e5,
    }),
  ];
  const trial = compareCompetitionCredits(inputs);
  expect(compareCompetitionCredits([...inputs].reverse())).toEqual(trial);
  expect(trial.poolCents).toBe(10000);
  expect(trial.groups.reduce((s, g) => s + g.contributionCents, 0)).toBe(trial.poolCents);
  for (const key of columns) {
    expect(trial.groups.reduce((s, g) => s + g[key], 0)).toBe(trial.poolCents);
    expect(
      trial.groups.every((g) => g[key] <= trial.poolCents / 10 && Number.isInteger(g[key]))
    ).toBe(true);
    expect(trial.groups.find((g) => g.id === "large")![key]).toBe(0);
  }
});

it("scales collections down when small claims bind and never bills an empty trial", () => {
  const nine = [large, ...recipients.slice(0, 9)];
  expect(compareCompetitionCredits(nine).poolCents).toBe(0);
  const trial = compareCompetitionCredits([...nine, firm("tenth", { paidWages: 50 })]);
  expect(trial.poolCents).toBe(3000);
  for (const row of trial.groups.filter((g) => g.id !== "large"))
    for (const key of columns) expect(row[key]).toBe(300);
});

it("blocks zero outside sales and removes an equal-value trade loop from credit capacity", () => {
  const inputs = [large, ...recipients];
  const loop = firm("circular", { outsidePurchases: 900 });
  const row = (deduct: boolean) =>
    compareCompetitionCredits([...inputs, loop], deduct).groups.find((g) => g.id === loop.id)!;
  for (const key of columns) {
    expect(row(false)[key]).toBeGreaterThan(0);
    expect(row(true)[key]).toBe(0);
  }
  const noDemand = compareCompetitionCredits([
    ...inputs,
    firm("idle", { outsideSales: 0, paidWages: 1e6 }),
  ]);
  expect(noDemand.groups.find((g) => g.id === "idle")?.payrollCents).toBe(0);
});

it("rejects duplicated groups and unknown data instead of treating it as zero", () => {
  expect(() => compareCompetitionCredits([large, large])).toThrow("one entry");
  expect(() => compareCompetitionCredits([firm("missing", { paidWages: NaN })])).toThrow();
});

it("nets a delayed business cycle mixed with household sales without crediting idle payroll", () => {
  const frame = (turn: number, swap: number) => ({
    turn,
    groups: [
      large,
      ...recipients,
      firm("mill", {
        outsideSales: 200 + (turn === 1 ? swap : 0),
        outsidePurchases: turn === 2 ? swap : 0,
      }),
      firm("idle", { outsideSales: 0, paidWages: 10000 }),
      firm("reseller", {
        outsideSales: turn === 1 ? swap : 0,
        outsidePurchases: turn === 2 ? swap : 0,
      }),
    ].map((g) => ({ ...g, finalSales: g.id === "mill" ? 200 : 0 })),
  });
  const withSwap = compareCreditWindow([frame(1, 800), frame(2, 800)]);
  expect(withSwap).toEqual(compareCreditWindow([frame(1, 0), frame(2, 0)]));
  expect(withSwap.averages.find((g) => g.id === "mill")?.outsideSales).toBe(200);
  for (const row of withSwap.comparison.groups.filter(
    (g) => g.id === "idle" || g.id === "reseller"
  ))
    expect([row.payrollCents, row.salesCents, row.salesWithFocusCents]).toEqual([0, 0, 0]);
  expect(() => compareCreditWindow([frame(1, 0), frame(3, 0)])).toThrow();
});
