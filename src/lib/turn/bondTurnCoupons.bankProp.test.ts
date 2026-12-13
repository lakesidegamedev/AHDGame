import { describe, expect, it } from "vitest";
import { ObjectId, type WithId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { perTurnCouponPayment } from "@/lib/constants/bonds";
import { unbookedSovereignAssetIncome } from "@/lib/banking/rules/sovereignClaims";
import { accrueBondCoupons, bankPropBookCouponCashOps } from "./bondTurnCoupons";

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

describe("bankPropBookCouponCashOps — where the coupon cash lands", () => {
  const bankId = new ObjectId();
  const now = new Date("2026-01-01T00:00:00Z");

  function bank(overrides: Record<string, unknown> = {}) {
    return {
      _id: bankId,
      name: "IB",
      liquidCurrencyCode: "CAD",
      countryId: "CA",
      bankCharter: { status: "active", currency: "CAD" },
      ...overrides,
    } as unknown as Corporation;
  }

  it("credits the charter reserves and publishes the coupon income in one leg", () => {
    const { ops, uncredited } = bankPropBookCouponCashOps({
      bankCouponPayments: new Map([[bankId.toString(), 1_000]]),
      corpMap: new Map([[bankId.toString(), bank()]]),
      fxByCurrency: new Map([["CAD", 1.35]]) as never,
      now,
    });

    expect(uncredited.size).toBe(0);
    expect(ops).toHaveLength(1);
    const inc = ops[0]!.updateOne.update.$inc as Record<string, number>;
    expect(inc["bankCharter.cashReserves"]).toBeCloseTo(1_350);
    expect(inc["bankCharter.sovereignCouponIncomePaidLifetime"]).toBeCloseTo(1_350);
    expect(String(ops[0]!.updateOne.filter._id)).toBe(bankId.toString());
    expect(ops[0]!.updateOne.filter["bankCharter.status"]).toBe("active");

    // The published income line reads the paid-minus-booked difference, so the
    // counter has to move with the cash or "Last turn earnings" still reports 0.
    const unbooked = unbookedSovereignAssetIncome({
      sovereignCouponIncomePaidLifetime: inc["bankCharter.sovereignCouponIncomePaidLifetime"],
      sovereignCouponIncomeBookedLifetime: 0,
      treasuryRealizedGainPaidLifetime: 0,
      treasuryRealizedGainBookedLifetime: 0,
    });
    expect(unbooked.couponIncome).toBeCloseTo(1_350);
  });

  it("returns a lapsed charter's coupon for company cash instead of dropping it", () => {
    const lapsed = bank({ bankCharter: { status: "wound_down", currency: "CAD" } });
    const { ops, uncredited } = bankPropBookCouponCashOps({
      bankCouponPayments: new Map([[bankId.toString(), 500]]),
      corpMap: new Map([[bankId.toString(), lapsed]]),
      fxByCurrency: new Map([["CAD", 1]]) as never,
      now,
    });

    expect(ops).toHaveLength(0);
    expect(uncredited.get(bankId.toString())).toBe(500);
  });

  it("leaves an ordinary corporate bondholder out of the bank legs", () => {
    const { ops } = bankPropBookCouponCashOps({
      bankCouponPayments: new Map(),
      corpMap: new Map(),
      fxByCurrency: new Map() as never,
      now,
    });
    expect(ops).toHaveLength(0);
  });
});
