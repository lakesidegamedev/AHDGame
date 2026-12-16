/** Coupon accrual step of the bond turn. */
import type { Bond, GameConfig, Corporation } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { PartialTxEntry } from "./bondTurnLedger";
import { bondAccruesCoupon, perTurnCouponPayment } from "@/lib/constants/bonds";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { resolveBondCurrency } from "./bondTurnHelpers";
import {
  corpCapitalToAnchor,
  resolveCorpLiquidCurrencyCode,
  fxRateForCorpFromMap,
  anchorToCorpCapital,
} from "@/lib/currency/corporationCapital";
import { isCorporateBond, getBondCountryId } from "@/lib/bonds/sovereign";
import { purchaseSpreadRate } from "@/lib/currency/rules/purchaseConversion";
import { bondPoolCurrency } from "@/lib/bonds/marketPool";
import { ObjectId, type WithId } from "mongodb";
import type { GameState } from "@/lib/db/types";

/** Accrues this turn's coupons into the payment maps and ledger entries; returns the updated coupon totals. */
export function accrueBondCoupons({
  activeBonds,
  config,
  fxByCurrency,
  addCharPayment,
  txBondEntries,
  turn,
  now,
  addImperialPayment,
  addFundPayment,
  fundLedgerCurrency,
  corpMap,
  forexEnabled,
  gameState,
  spreadStrengths,
  corpPayments,
  bankCouponPayments,
  corpCouponSpreadFees,
  addNppPayment,
  totalCouponsPaid,
  couponsPaid,
  addPoolCredit,
  corpCouponCosts,
  govCouponByCountry,
  couponClaimsByBond,
}: {
  couponClaimsByBond?: Map<string, number>;
  activeBonds: WithId<Bond>[];
  config:
    | (Pick<
        GameConfig,
        "treasuryCashLedgerEnabled" | "fiscalScaleStage" | "sovereignRolloverConsolidationEnabled"
      > & { captureSovereignCashProceeds?: boolean })
    | undefined;
  fxByCurrency: Map<CurrencyCode, number>;
  addCharPayment: (charIdStr: string, amountAnchor: number, bondCurrency: CurrencyCode) => void;
  txBondEntries: PartialTxEntry[];
  turn: number;
  now: Date;
  addImperialPayment: (
    imperialIdStr: string,
    amountAnchor: number,
    bondCurrency: CurrencyCode
  ) => void;
  addFundPayment: (fundIdStr: string, paymentAnchor: number) => number;
  fundLedgerCurrency: (fundIdStr: string) => CurrencyCode | null;
  corpMap: Map<string, Corporation>;
  forexEnabled: boolean;
  gameState: GameState | null;
  spreadStrengths: { [k: string]: number | undefined };
  corpPayments: Map<string, number>;
  /**
   * Bank prop-book bond coupons, keyed by the bank's corporation id, in ₳.
   * Kept apart from `corpPayments` because these land in
   * `bankCharter.cashReserves` (where the units were bought from), not in the
   * corporation's `liquidCapital`. `bondTurn` applies them.
   */
  bankCouponPayments: Map<string, number>;
  corpCouponSpreadFees: Array<{
    fromCurrency: CurrencyCode;
    toCurrency: CurrencyCode;
    fee: number;
  }>;
  addNppPayment: (
    nppIdStr: string,
    amountAnchor: number,
    _bondCurrency: CurrencyCode,
    kind: "coupon" | "maturity"
  ) => void;
  totalCouponsPaid: number;
  couponsPaid: number;
  addPoolCredit: (
    currency: CurrencyCode,
    kind: "couponsIn" | "maturitiesIn",
    local: number
  ) => void;
  corpCouponCosts: Map<string, number>;
  govCouponByCountry: Map<string, { total: number; currency: CurrencyCode }>;
}) {
  for (const bond of activeBonds) {
    if (!bondAccruesCoupon(bond)) continue;
    // Funded sovereign coupon claims are paid or retained as arrears by
    // TreasuryTurn. Do not run the legacy unfunded holder and pool credits.
    if (config?.treasuryCashLedgerEnabled === true && bond.issuerType === "sovereign") continue;

    // `perTurnCouponPayment(rate, BOND_UNIT_FACE_VALUE)` returns the coupon in
    // the bond's LOCAL currency (`bond.currencyCode`, post-Task-18B). Downstream
    // consumers (addCharPayment / addImperialPayment, corpCouponCosts →
    // anchorToCorpCapital) all expect ₳, so normalize LOCAL → ₳ once per bond.
    // Without this step JP bondholders receive ~114× intended coupons per turn
    // and JP corp issuers over-deduct by the same factor — the latter cascades
    // to forced default within a handful of turns.
    const couponPerUnitLocal = perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE);
    const bondCcy = resolveBondCurrency(bond);
    const bondFxRate = fxByCurrency.get(bondCcy) ?? 1;
    const couponPerUnitAnchor = corpCapitalToAnchor(couponPerUnitLocal, bondCcy, bondFxRate);
    couponClaimsByBond?.set(
      String(bond._id),
      couponPerUnitAnchor *
        (bond.publicFloat + bond.holders.reduce((sum, holder) => sum + holder.units, 0))
    );

    // Pay each holder
    for (const holder of bond.holders) {
      const paymentAnchor = couponPerUnitAnchor * holder.units;
      if (paymentAnchor <= 0) continue;

      // Convert anchor → bondCurrency local for the tx amount + display.
      const localAmountForTx = bondFxRate > 0 ? paymentAnchor * bondFxRate : paymentAnchor;

      if (holder.characterId) {
        addCharPayment(holder.characterId.toString(), paymentAnchor, bondCcy);
        // Must log bond_coupon for character holders; omitting it leaves multi-billion coupon distributions invisible in the ledger and produces cash mismatches.
        txBondEntries.push({
          type: "bond_coupon",
          turn,
          createdAt: now,
          subjectType: "character",
          subjectId: holder.characterId,
          charId: holder.characterId.toString(),
          amount: localAmountForTx,
          currencyCode: bondCcy,
          counterpartyType: isCorporateBond(bond) ? "corporation" : "government",
          counterpartyId: isCorporateBond(bond) ? bond.corporationId : undefined,
          counterpartyName: bond.issuerName ?? "Bond issuer",
          meta: {
            bondId: String(bond._id),
            units: holder.units,
            couponRate: bond.couponRate,
          },
        });
      } else if (holder.imperialCharacterId) {
        addImperialPayment(holder.imperialCharacterId.toString(), paymentAnchor, bondCcy);
        txBondEntries.push({
          type: "bond_coupon",
          turn,
          createdAt: now,
          subjectType: "character",
          subjectId: holder.imperialCharacterId,
          charId: holder.imperialCharacterId.toString(),
          isImperial: true,
          amount: localAmountForTx,
          currencyCode: bondCcy,
          counterpartyType: isCorporateBond(bond) ? "corporation" : "government",
          counterpartyId: isCorporateBond(bond) ? bond.corporationId : undefined,
          counterpartyName: bond.issuerName ?? "Bond issuer",
          meta: {
            bondId: String(bond._id),
            units: holder.units,
            couponRate: bond.couponRate,
            imperial: true,
          },
        });
      } else if (holder.fundId) {
        const couponAnchor = addFundPayment(holder.fundId.toString(), paymentAnchor);
        // The fund credit lands on cashAnchor (₳), so the row is fund-subject in
        // the fund's own currency with the ₳ value stated outright, never
        // derived from the live FX table. Without a fund doc there is no
        // currency to book in, so the row keeps the legacy shape rather than
        // guessing.
        const couponFundIdStr = holder.fundId.toString();
        const couponFundCcy = fundLedgerCurrency(couponFundIdStr);
        if (couponFundCcy) {
          txBondEntries.push({
            type: "bond_coupon",
            turn,
            createdAt: now,
            subjectType: "fund",
            subjectId: holder.fundId,
            amount: couponAnchor,
            anchorAmount: couponAnchor,
            currencyCode: couponFundCcy,
            counterpartyType: "government",
            counterpartyName: bond.issuerName ?? "Bond issuer",
            meta: {
              bondId: String(bond._id),
              units: holder.units,
              couponRate: bond.couponRate,
              fundId: couponFundIdStr,
              fundCurrency: couponFundCcy,
              unroundedAnchorAmount: paymentAnchor,
              roundingMethod: "cumulative_fund_credit",
            },
          });
        } else {
          txBondEntries.push({
            type: "bond_coupon",
            turn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: holder.fundId,
            amount: localAmountForTx,
            currencyCode: bondCcy,
            counterpartyType: "government",
            counterpartyName: bond.issuerName ?? "Bond issuer",
            meta: {
              bondId: String(bond._id),
              units: holder.units,
              couponRate: bond.couponRate,
              fundId: couponFundIdStr,
            },
          });
        }
      } else if (holder.corporationId) {
        const key = holder.corporationId.toString();
        const holderCorp = corpMap.get(key);
        // A bank prop-book holding was paid for out of `bankCharter.cashReserves`
        // and is denominated in that charter's currency, so its coupon goes back
        // there. A plain corporate holder is paid into `liquidCapital`.
        const bankProp = holder.bankPropBook === true;
        const charterCurrency = holderCorp?.bankCharter?.currency as CurrencyCode | undefined;
        const holderCurrency = (
          bankProp
            ? (charterCurrency ?? resolveCorpLiquidCurrencyCode(holderCorp) ?? "USD")
            : (resolveCorpLiquidCurrencyCode(holderCorp) ?? "USD")
        ) as CurrencyCode;
        // Foreign coupon income converts into the corp's home currency — charge
        // the same FX spread players pay, skimmed before crediting.
        const couponSpreadRate = forexEnabled
          ? purchaseSpreadRate(
              bondCcy,
              holderCurrency,
              gameState?.euroMonetaryUnion,
              spreadStrengths
            )
          : 0;
        const couponSpreadAnchor = paymentAnchor * couponSpreadRate;
        const netCouponAnchor = paymentAnchor - couponSpreadAnchor;
        if (bankProp) {
          bankCouponPayments.set(key, (bankCouponPayments.get(key) ?? 0) + netCouponAnchor);
        } else {
          corpPayments.set(key, (corpPayments.get(key) ?? 0) + netCouponAnchor);
        }
        if (couponSpreadAnchor > 0) {
          corpCouponSpreadFees.push({
            fromCurrency: bondCcy,
            toCurrency: holderCurrency,
            fee: localAmountForTx * couponSpreadRate,
          });
        }
        const holderFxRate = bankProp
          ? (fxByCurrency.get(holderCurrency) ?? 1)
          : fxRateForCorpFromMap(holderCorp, fxByCurrency);
        const holderLocalAmount = anchorToCorpCapital(
          netCouponAnchor,
          bankProp ? holderCurrency : resolveCorpLiquidCurrencyCode(holderCorp),
          holderFxRate
        );
        txBondEntries.push({
          type: "bond_coupon",
          turn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: holder.corporationId,
          amount: Math.round(holderLocalAmount * 100) / 100,
          currencyCode: holderCurrency,
          counterpartyType: isCorporateBond(bond) ? "corporation" : "government",
          counterpartyId: isCorporateBond(bond) ? bond.corporationId : undefined,
          counterpartyName: bond.issuerName ?? "Bond issuer",
          meta: {
            bondId: String(bond._id),
            units: holder.units,
            couponRate: bond.couponRate,
            bondCurrency: bondCcy,
            bondAmount: Math.round(localAmountForTx * 100) / 100,
            fxSpreadAnchor: couponSpreadAnchor,
            ...(bankProp ? { bankPropBook: true } : {}),
          },
        });
      } else if (holder.nppId) {
        // v3 autonomous NPP bondholder coupon to its separate investment account.
        addNppPayment(holder.nppId.toString(), paymentAnchor, bondCcy, "coupon");
      } else if (holder.bankId) {
        // TreasuryTurn owns this cash leg from its frozen opening-bond plan.
        // This branch records no second bank credit.
      }

      totalCouponsPaid += paymentAnchor;
      couponsPaid++;
    }

    if (bond.publicFloat > 0) {
      addPoolCredit(bondPoolCurrency(bond), "couponsIn", couponPerUnitLocal * bond.publicFloat);
    }

    if (isCorporateBond(bond)) {
      // The coupon on pool-held units is real cost to the issuer and real income
      // to the pool (credited in Phase 6).
      // Track total coupon cost for issuing corp (₳; Phase 2 converts to issuer-local).
      const corpIdStr = bond.corporationId.toString();
      const totalUnits = bond.holders.reduce((sum, h) => sum + h.units, 0) + bond.publicFloat;
      const totalCostAnchor = couponPerUnitAnchor * totalUnits;
      corpCouponCosts.set(corpIdStr, (corpCouponCosts.get(corpIdStr) ?? 0) + totalCostAnchor);
      // Issuer-side ledger row mirrors the holder-side bond_coupon rows above
      // so each bond's coupon flow nets to zero in the ledger (modulo public
      // float). Zero-unit bonds (no holders + no public float) skip the row,
      // there's no actual cost.
      if (totalUnits > 0) {
        const issuer = corpMap.get(corpIdStr);
        const issuerCcy = resolveCorpLiquidCurrencyCode(issuer);
        const issuerRate = fxRateForCorpFromMap(issuer, fxByCurrency);
        const issuerLocalCost = anchorToCorpCapital(totalCostAnchor, issuerCcy, issuerRate);
        txBondEntries.push({
          type: "bond_coupon",
          turn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: bond.corporationId,
          amount: -Math.round(issuerLocalCost * 100) / 100,
          // USD fallback when corp lacks both `liquidCurrencyCode` and a
          // recognized `countryId` — avoids writing `currencyCode: undefined`.
          currencyCode: (issuerCcy ?? "USD") as CurrencyCode,
          meta: {
            bondId: String(bond._id),
            units: totalUnits,
            couponRate: bond.couponRate,
            source: "issuer_coupon",
          },
        });
      }
    } else {
      const sovereignCountryId = getBondCountryId(bond);
      const sovereignTotalLocal =
        couponPerUnitLocal *
        (bond.holders.reduce((sum, holder) => sum + holder.units, 0) + bond.publicFloat);
      const existingGovCoupon = govCouponByCountry.get(sovereignCountryId);
      govCouponByCountry.set(sovereignCountryId, {
        total: (existingGovCoupon?.total ?? 0) + sovereignTotalLocal,
        currency: bondCcy,
      });
    }
  }
  return { totalCouponsPaid, couponsPaid };
}

/** Cash legs for coupons earned on a chartered bank's prop-book holdings. */
export interface BankPropCouponCashPlan {
  ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[];
  /** Coupons with no active charter to receive them; settle as company cash instead. */
  uncredited: Map<string, number>;
}

/**
 * Cash legs for coupons earned on a chartered bank's prop-book holdings.
 *
 * The bank paid for those units out of `bankCharter.cashReserves`, so the coupon
 * returns there, and it is published through the charter's paid-coupon lifetime
 * counter. The next banking pass books the difference into `lastBankingIncome`
 * and the console's bond-coupon line, so the income is reported and not merely
 * added to cash. A holding whose charter is no longer active has no reserve
 * account to receive the credit, so the amount comes back as `uncredited` for
 * the caller to settle into `liquidCapital` rather than vanishing.
 */
export function bankPropBookCouponCashOps(input: {
  bankCouponPayments: Map<string, number>;
  corpMap: Map<string, Corporation>;
  fxByCurrency: Map<CurrencyCode, number>;
  now: Date;
}): BankPropCouponCashPlan {
  const ops: BankPropCouponCashPlan["ops"] = [];
  const uncredited = new Map<string, number>();
  for (const [bankIdStr, amountAnchor] of input.bankCouponPayments) {
    if (!(amountAnchor > 0)) continue;
    const bank = input.corpMap.get(bankIdStr);
    const charter = bank?.bankCharter;
    if (!charter || charter.status !== "active") {
      uncredited.set(bankIdStr, amountAnchor);
      continue;
    }
    const charterCurrency = (charter.currency ??
      resolveCorpLiquidCurrencyCode(bank) ??
      "USD") as CurrencyCode;
    const localDelta = anchorToCorpCapital(
      amountAnchor,
      charterCurrency,
      input.fxByCurrency.get(charterCurrency) ?? 1
    );
    if (!(localDelta > 0)) {
      uncredited.set(bankIdStr, amountAnchor);
      continue;
    }
    ops.push({
      updateOne: {
        filter: { _id: new ObjectId(bankIdStr), "bankCharter.status": "active" },
        update: {
          $inc: {
            "bankCharter.cashReserves": localDelta,
            "bankCharter.sovereignCouponIncomePaidLifetime": localDelta,
          },
          $set: { updatedAt: input.now },
        },
      },
    });
  }
  return { ops, uncredited };
}
