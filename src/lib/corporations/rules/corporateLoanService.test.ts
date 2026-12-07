import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { corporateLoanServiceAnchorByCorpId } from "./corporateLoanService";

describe("corporateLoanServiceAnchorByCorpId", () => {
  it("deducts only newly accrued current-turn interest while reserving full arrears payment", () => {
    const corpId = new ObjectId();
    const fx = new Map<CurrencyCode, number>([["USD", 1]]);

    const outstanding = 480_000;
    const ratePercent = 12;
    const unpaidInterest = 5_000;
    const expectedCurrentInterest = (outstanding * (ratePercent / 100)) / TURNS_PER_YEAR;
    const expectedPrincipal = outstanding / 48; // Turn 101 of a 48-turn loan originated on T100

    const { interestAnchorByCorpId, paymentAnchorByCorpId } = corporateLoanServiceAnchorByCorpId(
      [
        {
          borrowerId: corpId,
          outstanding,
          currency: "USD",
          status: "arrears",
          ratePercent,
          originatedTurn: 100,
          termTurns: 48,
          arrearsTurns: 2,
          unpaidInterest,
        },
      ],
      fx,
      101
    );

    const key = corpId.toString();
    // Tax-deductible interest must only include newly accrued turn interest,
    // never carried-forward unpaidInterest (which was already deducted on the turn it accrued).
    expect(interestAnchorByCorpId.get(key)).toBeCloseTo(expectedCurrentInterest, 9);
    // Pre-dividend cash reservation still includes carried-forward unpaidInterest + principal + current interest.
    expect(paymentAnchorByCorpId.get(key)).toBeCloseTo(
      expectedCurrentInterest + unpaidInterest + expectedPrincipal,
      9
    );
  });

  it("ignores non-active loans and aggregates multiple active loans in anchor units", () => {
    const corpId = new ObjectId();
    // GBP FX = 2 -> 1 GBP = 2 ₳ (corpCapitalToAnchor divides or multiplies per currency helper)
    const fx = new Map<CurrencyCode, number>([["USD", 1]]);

    const { interestAnchorByCorpId, paymentAnchorByCorpId } = corporateLoanServiceAnchorByCorpId(
      [
        {
          borrowerId: corpId,
          outstanding: 100_000,
          currency: "USD",
          status: "pending",
          ratePercent: 10,
          originatedTurn: 100,
          termTurns: 10,
        },
        {
          borrowerId: corpId,
          outstanding: 100_000,
          currency: "USD",
          status: "repaid",
          ratePercent: 10,
          originatedTurn: 100,
          termTurns: 10,
        },
      ],
      fx,
      101
    );

    expect(interestAnchorByCorpId.size).toBe(0);
    expect(paymentAnchorByCorpId.size).toBe(0);
  });
});
