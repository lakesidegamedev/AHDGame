import { describe, expect, it } from "vitest";
import { ObjectId, type WithId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { perTurnCouponPayment } from "@/lib/constants/bonds";
import { accrueBondCoupons } from "./bondTurnCoupons";

const TURN = 10;

function runCoupons(bond: WithId<Bond>, corporations: Corporation[]) {
  const corpPayments = new Map<string, number>();
  const bankCouponPayments = new Map<string, number>();
  const corpCouponCosts = new Map<string, number>();
  const txBondEntries: Array<Record<string, unknown>> = [];
  const poolCredits: Array<{ currency: string; kind: string; local: number }> = [];

  accrueBondCoupons({
    activeBonds: [bond],
    config: undefined,
    fxByCurrency: new Map([["USD", 1]]) as never,
    addCharPayment: () => undefined,
    txBondEntries: txBondEntries as never,
    turn: TURN,
    now: new Date("2026-01-01T00:00:00Z"),
    addImperialPayment: () => undefined,
    addFundPayment: () => 0,
    fundLedgerCurrency: () => null,
    corpMap: new Map(corporations.map((corp) => [corp._id.toString(), corp])),
    forexEnabled: false,
    gameState: null,
    spreadStrengths: {},
    corpPayments,
    bankCouponPayments,
    corpCouponSpreadFees: [],
    addNppPayment: () => undefined,
    totalCouponsPaid: 0,
    couponsPaid: 0,
    addPoolCredit: (currency, kind, local) => poolCredits.push({ currency, kind, local }),
    corpCouponCosts,
    govCouponByCountry: new Map(),
  });

  return { corpPayments, bankCouponPayments, corpCouponCosts, txBondEntries, poolCredits };
}

describe("accrueBondCoupons — bank prop-book holders", () => {
  const bankId = new ObjectId();
  const otherHolderId = new ObjectId();
  const issuerId = new ObjectId();

  const corporations = [
    {
      _id: bankId,
      name: "IB",
      liquidCurrencyCode: "USD",
      countryId: "US",
      bankCharter: { currency: "USD" },
    },
    { _id: otherHolderId, name: "Holder", liquidCurrencyCode: "USD", countryId: "US" },
    { _id: issuerId, name: "Issuer", liquidCurrencyCode: "USD", countryId: "US" },
  ] as unknown as Corporation[];

  function bondWith(holders: Bond["holders"]): WithId<Bond> {
    return {
      _id: new ObjectId(),
      issuerType: "corporation",
      corporationId: issuerId,
      issuerName: "Issuer",
      faceValue: 1_000,
      couponRate: 4.8,
      marketPrice: 1,
      totalIssued: 200,
      publicFloat: 0,
      holders,
      currencyCode: "USD",
      issuedAtTurn: 1,
      maturityTurn: 500,
      defaulted: false,
      matured: false,
      defaultedAtTurn: null,
    } as WithId<Bond>;
  }

  it("credits a marked bank holding to bank cash, not to corporate income", () => {
    const perUnit = perTurnCouponPayment(4.8, 1_000);
    const result = runCoupons(
      bondWith([
        { corporationId: bankId, units: 100, bankPropBook: true },
        { corporationId: otherHolderId, units: 100 },
      ]),
      corporations
    );

    expect(result.bankCouponPayments.get(bankId.toString())).toBeCloseTo(perUnit * 100);
    expect(result.corpPayments.get(otherHolderId.toString())).toBeCloseTo(perUnit * 100);
    // The bank's coupon must never also land in the company-cash leg.
    expect(result.corpPayments.has(bankId.toString())).toBe(false);

    const bankRow = result.txBondEntries.find(
      (entry) => String(entry.subjectId) === bankId.toString()
    );
    expect(bankRow).toMatchObject({
      type: "bond_coupon",
      meta: { bankPropBook: true, units: 100 },
    });
  });

  it("keeps an ordinary corporate bondholder on the liquid-capital leg", () => {
    const perUnit = perTurnCouponPayment(4.8, 1_000);
    const result = runCoupons(
      bondWith([{ corporationId: otherHolderId, units: 50 }]),
      corporations
    );

    expect(result.bankCouponPayments.size).toBe(0);
    expect(result.corpPayments.get(otherHolderId.toString())).toBeCloseTo(perUnit * 50);
  });
});
