import { expect, it } from "vitest";
import { valuesWithHeldShares, type HeldShares } from "./heldSharesValue";

const own = (issuerCorpId: string, shares: number): HeldShares => ({ issuerCorpId, shares });
const company = (value: number, heldShares: HeldShares[] = [], owed = 0) => ({
  value,
  owed,
  totalShares: 100,
  heldShares,
});
const solve = (companies: Record<string, ReturnType<typeof company>>) =>
  Object.fromEntries(valuesWithHeldShares(new Map(Object.entries(companies))));

it("raises a company to what its shares are worth, less its debts", () => {
  expect(solve({ a: company(10, [own("b", 50)], 20), b: company(1000) }).a).toBe(480);
});

it("leaves a company alone when it is already worth more", () => {
  expect(solve({ a: company(900, [own("b", 50)]), b: company(1000) }).a).toBe(900);
});

it("sees through a chain of holding companies", () => {
  const chain = { a: company(1, [own("b", 100)]), b: company(1, [own("c", 50)]), c: company(800) };
  expect(solve(chain)).toEqual({ a: 400, b: 400, c: 800 });
});

it("counts a holding whose company owns a little back", () => {
  const { a, b } = solve({ a: company(10, [own("b", 50)]), b: company(1000, [own("a", 1)]) });
  expect([a, b]).toEqual([500, 1000]);
});

it("adds no value to companies that own each other completely", () => {
  const { a, b } = solve({ a: company(100, [own("b", 100)]), b: company(80, [own("a", 100)]) });
  expect([a, b]).toEqual([100, 100]);
});

it("never counts more shares than exist, its own shares, or an unknown company", () => {
  const { a } = solve({
    a: company(10, [own("b", 900), own("a", 90), own("gone", 5)]),
    b: company(1000),
  });
  expect(a).toBe(1000);
});
