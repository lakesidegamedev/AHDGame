import { ObjectId } from "mongodb";
import { it, expect } from "vitest";
import {
  relatedSbaLender,
  sbaRates,
  sbaRoom,
  sbaPayment,
  subsidyAccrual,
  corporateBenchmark,
} from "./sba";
import { perTurnInterestOn } from "./loans";
it("keeps the line between subsidized and ordinary rates in thin and liquid markets", () => {
  for (const level of [1, 2, 3, 4])
    for (const base of [0.1, 1, 1.01, 2, 5, 8, 14]) {
      const terms = sbaRates(base, level, base + 5);
      expect(terms.line).toBeLessThan(base);
      expect(terms.borrower).toBeLessThan(terms.line);
      expect(terms.subsidy).toBeLessThanOrEqual(level + 1e-8);
      expect(terms.borrower + terms.subsidy).toBeCloseTo(base);
    }
  expect(sbaRates(8, 4)).toEqual({ line: 4.5, borrower: 4, subsidy: 4 });
  expect(sbaRates(8, 0)).toEqual({ line: 7.75, borrower: 8, subsidy: 0 });
  expect(corporateBenchmark([], [], 5)).toBe(8);
  expect(corporateBenchmark([], [5, 6, 7, 9], 5)).toBe(6.5);
  expect(
    corporateBenchmark(
      [1, 1, 2].map((principal) => ({ principal, ratePercent: principal * 4 })),
      [],
      0
    )
  ).toBe(6);
});
it("counts debt, pending service and the currency ceiling against draws", () => {
  const input = {
    equity: 10000,
    equityCap: 12500,
    marketCap: 10000,
    income: 10000,
    committed: 0,
    rate: 4.5,
    currencyLimit: 5000000,
    drawn: 0,
    debt: 0,
  };
  expect(sbaRoom(input)).toBe(2500);
  expect(sbaRoom({ ...input, debt: 2000 })).toBe(500);
  expect(sbaRoom({ ...input, income: 0 })).toBe(500);
  expect(sbaRoom({ ...input, committed: 4000, debt: 600 })).toBe(0);
  expect(sbaRoom({ ...input, currencyLimit: 300, drawn: 299 })).toBe(1);
  expect(sbaRoom({ ...input, currencyLimit: NaN })).toBe(0);
});
it("extends earnings-backed room without letting a high share price bypass leverage or service limits", () => {
  const input = {
    equity: 6_000_000,
    equityCap: 12_000_000,
    marketCap: 300_000_000,
    income: 500_000,
    committed: 0,
    rate: 3,
    currencyLimit: 25_000_000,
    drawn: 0,
    debt: 0,
  };
  expect(sbaRoom(input)).toBe(12_000_000);
  expect(sbaRoom({ ...input, marketCap: 160_000_000 })).toBe(8_000_000);
  expect(sbaRoom({ ...input, debt: 4_000_000, drawn: 4_000_000, equityCap: 8_000_000 })).toBe(
    8_000_000
  );
  expect(sbaRoom({ ...input, committed: 190_000 })).toBeLessThan(720_000);
  expect(sbaRoom({ ...input, income: 0 })).toBe(300_000);
  expect(sbaRoom({ ...input, equity: 0, equityCap: 0 })).toBe(0);
  expect(sbaRoom({ ...input, marketCap: Infinity })).toBe(0);
});
it("keeps the starter ceiling and nets outstanding principal in the loan currency", () => {
  const input = {
    equity: 1_000_000_000,
    equityCap: 1_000_000_000,
    marketCap: 2_000_000_000,
    income: 10_000_000,
    committed: 0,
    rate: 4,
    currencyLimit: 50_000_000,
    drawn: 2_000_000,
    debt: 2_000_000,
  };
  expect(sbaRoom(input)).toBe(48_000_000);
  expect(sbaRoom({ ...input, income: 0 })).toBe(8_000_000);
});
it("services interest only, carries shortfalls and restores room on principal payment", () => {
  const due = perTurnInterestOn(1000, 4);
  expect(sbaPayment(1000, 0, 500 + due, 4, 0, true, 300).principal).toBeCloseTo(200);
  const missed = sbaPayment(1000, 0, due / 2, 4, 0, true);
  expect(missed).toMatchObject({ status: "arrears", outstanding: 1000, unpaidInterest: due / 2 });
  expect(sbaPayment(1000, due / 2, 100 + due / 2, 4, 1, false)).toMatchObject({
    status: "current",
    outstanding: 900,
    unpaidInterest: 0,
  });
  expect(sbaPayment(1000, 0, 0, 4, 7, true).status).toBe("defaulted");
  expect(subsidyAccrual({ sbaSubsidyRatio: 1 }, missed.interest)).toEqual({
    $inc: { sbaDue: due / 2 },
  });
  expect(subsidyAccrual({}, due)).toEqual({});
});
it("withholds the public subsidy from related lenders", () => {
  const firm = {
    _id: new ObjectId(),
    ceoId: new ObjectId(),
    userId: new ObjectId(),
    shareholders: [],
  };
  const bank = {
    _id: new ObjectId(),
    ceoId: new ObjectId(),
    userId: new ObjectId(),
    shareholders: [],
  };
  expect(relatedSbaLender(firm, bank)).toBe(false);
  expect(relatedSbaLender(firm, { ...bank, userId: firm.userId })).toBe(true);
  expect(relatedSbaLender(firm, { ...bank, ceoId: firm.ceoId })).toBe(true);
  expect(
    relatedSbaLender(firm, { ...bank, shareholders: [{ corporationId: firm._id, shares: 1 }] })
  ).toBe(true);
});
