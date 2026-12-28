import { describe, expect, it, vi } from "vitest";
import type { SovereignCouponClaimRecord } from "@/lib/banking/sovereignCouponPrefetch";
import type { CurrencyCode } from "@/lib/constants/currencies";

const records: SovereignCouponClaimRecord[] = [];

vi.mock("@/lib/db/repositories/sovereignCouponClaims", () => ({
  sovereignCouponClaimsCollection: () => ({
    find: () => ({ toArray: async () => records }),
  }),
}));

import { loadSovereignCouponIssuerArrears } from "./sovereignCouponIssuerArrears";

function claim(
  id: string,
  countryId: string,
  dueTurn: number,
  holders: SovereignCouponClaimRecord["claim"]["holders"]
): SovereignCouponClaimRecord {
  return {
    _id: id,
    budgetId: countryId,
    order: 0,
    createdAt: new Date(),
    claim: {
      id,
      bondId: `bond-${countryId}`,
      dueTurn,
      countryId,
      currencyCode: "EUR",
      amountLocal: 100,
      anchorRate: 0.5,
      holders,
    },
  } as SovereignCouponClaimRecord;
}

const db = {} as never;
const rates = new Map<CurrencyCode, number>([
  ["CAD", 1.5],
  ["USD", 1],
]);

describe("loadSovereignCouponIssuerArrears", () => {
  it("sums unpaid coupons per issuer using the frozen payee quote and tracks overdue turns", async () => {
    records.length = 0;
    const corp = "6b114f2f0ee304cd1ab888ef";
    records.push(
      claim("c1", "GR", 10, [
        {
          kind: "corporation",
          id: corp,
          amountLocal: 100,
          amountAnchor: 1_000,
          payeeCurrencyCode: "CAD",
          payeeLocalPerAnchor: 1.4,
          bankPropBook: true,
        },
      ]),
      claim("c2", "GR", 12, [
        {
          kind: "corporation",
          id: corp,
          amountLocal: 100,
          amountAnchor: 500,
          payeeCurrencyCode: "CAD",
          payeeLocalPerAnchor: 1.4,
          bankPropBook: true,
        },
        // Another holder on the same claim must not be counted.
        { kind: "character", id: "other", amountLocal: 50, amountAnchor: 100 },
      ]),
      claim("c3", "TR", 11, [
        {
          kind: "corporation",
          id: corp,
          amountLocal: 100,
          amountAnchor: 2_000,
          payeeCurrencyCode: "CAD",
          payeeLocalPerAnchor: 1.5,
          bankPropBook: true,
        },
      ]),
      // Not this corporation.
      claim("c4", "GR", 9, [
        { kind: "corporation", id: "someone-else", amountLocal: 100, amountAnchor: 999 },
      ])
    );
    const rows = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 15,
      displayCurrency: "CAD",
      rates,
    });
    expect(rows).toEqual([
      { countryId: "TR", amountUnpaid: 3_000, unpaidTurns: 1, oldestDueTurn: 11, turnsOverdue: 4 },
      { countryId: "GR", amountUnpaid: 2_100, unpaidTurns: 2, oldestDueTurn: 10, turnsOverdue: 5 },
    ]);
  });

  it("filters to bank prop-book holdings when asked, falling back to today's FX without a frozen quote", async () => {
    records.length = 0;
    const corp = "corp1";
    records.push(
      claim("a", "GR", 20, [
        {
          kind: "corporation",
          id: corp,
          amountLocal: 100,
          amountAnchor: 1_000,
          bankPropBook: true,
        },
        { kind: "corporation", id: corp, amountLocal: 100, amountAnchor: 10_000 },
      ])
    );
    const all = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 20,
      displayCurrency: "CAD",
      rates,
    });
    // 11,000 anchor * 1.5 CAD, due this turn -> 0 turns overdue.
    expect(all[0]).toMatchObject({ amountUnpaid: 16_500, turnsOverdue: 0 });
    const propOnly = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 20,
      displayCurrency: "CAD",
      rates,
      propBookOnly: true,
    });
    expect(propOnly[0]).toMatchObject({ amountUnpaid: 1_500 });
  });

  it("returns nothing when no open claim names the corporation", async () => {
    records.length = 0;
    records.push(claim("z", "GR", 1, []));
    expect(
      await loadSovereignCouponIssuerArrears({
        db,
        corporationId: "nobody",
        currentTurn: 5,
        displayCurrency: "CAD",
        rates,
      })
    ).toEqual([]);
  });

  it("reconciles remaining unpaid arrears after partial paydowns", async () => {
    records.length = 0;
    const corp = "6b114f2f0ee304cd1ab888ef";
    const open = claim("partial-tr", "TR", 11, [
      {
        kind: "corporation",
        id: corp,
        amountLocal: 100,
        amountAnchor: 2_000,
        payeeCurrencyCode: "CAD",
        payeeLocalPerAnchor: 1.5,
      },
    ]);
    records.push(open);

    const before = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 15,
      displayCurrency: "CAD",
      rates,
    });
    expect(before[0]?.amountUnpaid).toBe(3_000);

    // After a 25% partial paydown (25 of 100 local paid -> 750 CAD received),
    // remaining unpaid + paid === original 3,000 CAD.
    open.paidLocal = 25;
    const afterPartial = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 16,
      displayCurrency: "CAD",
      rates,
    });
    expect(afterPartial[0]).toMatchObject({
      countryId: "TR",
      amountUnpaid: 2_250,
      unpaidTurns: 1,
      oldestDueTurn: 11,
      turnsOverdue: 5,
    });
    expect(750 + afterPartial[0]!.amountUnpaid).toBe(before[0]!.amountUnpaid);

    // Once 100% paid, nothing remains in arrears.
    open.paidLocal = 100;
    const afterFull = await loadSovereignCouponIssuerArrears({
      db,
      corporationId: corp,
      currentTurn: 17,
      displayCurrency: "CAD",
      rates,
    });
    expect(afterFull).toEqual([]);
  });
});
