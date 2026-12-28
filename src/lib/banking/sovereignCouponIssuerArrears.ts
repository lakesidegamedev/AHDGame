/**
 * Per-issuer unpaid sovereign coupon breakdown for one corporation.
 *
 * A coupon claim that the issuer's treasury could not fund stays open in
 * `sovereignCouponClaims`. This reads every open claim that names the
 * corporation as a holder (optionally only its bank prop book) and sums what
 * is still owed to it, grouped by issuing country, with the oldest unpaid
 * due turn so a viewer can see how long the issuer has been in arrears.
 */
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { sovereignCouponClaimsCollection } from "@/lib/db/repositories/sovereignCouponClaims";
import type { SovereignCouponClaimRecord } from "@/lib/banking/sovereignCouponPrefetch";
import { remainingSovereignCouponFraction } from "@/lib/banking/rules/sovereignCoupons";
import { claimAtFiscalScale } from "@/lib/budget/rules/fiscalScale";

export interface SovereignCouponIssuerArrears {
  /** Issuing country code, e.g. "GR". */
  countryId: string;
  /** Open coupon cash still owed to the corporation, in its display currency. */
  amountUnpaid: number;
  /** Number of due turns with an unpaid claim. */
  unpaidTurns: number;
  /** Earliest due turn still unpaid. */
  oldestDueTurn: number;
  /** Whole turns since the oldest unpaid coupon fell due. */
  turnsOverdue: number;
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * Open sovereign coupon claims owed to one corporation, by issuer country.
 * Sorted largest debt first. Read-only.
 */
export async function loadSovereignCouponIssuerArrears(args: {
  db: Db;
  corporationId: string;
  currentTurn: number;
  displayCurrency: CurrencyCode;
  /** Market FX rates, local currency per anchor. */
  rates: ReadonlyMap<CurrencyCode, number>;
  /** Count only bank prop-book holdings (bank console) instead of all holdings. */
  propBookOnly?: boolean;
}): Promise<SovereignCouponIssuerArrears[]> {
  const { db, corporationId, currentTurn, displayCurrency, rates, propBookOnly } = args;
  const displayRate = rates.get(displayCurrency) ?? 1;
  const holderMatch: Record<string, unknown> = {
    kind: "corporation",
    id: corporationId,
    ...(propBookOnly ? { bankPropBook: true } : {}),
  };
  const records = await sovereignCouponClaimsCollection<SovereignCouponClaimRecord>(db)
    .find(
      {
        settledTurn: { $exists: false },
        "claim.holders": { $elemMatch: holderMatch },
      },
      {
        projection: {
          paidLocal: 1,
          paidScale: 1,
          "claim.countryId": 1,
          "claim.dueTurn": 1,
          "claim.amountLocal": 1,
          "claim.anchorRate": 1,
          "claim.holders": 1,
        },
      }
    )
    .toArray();

  const byIssuer = new Map<string, { amount: number; dueTurns: Set<number>; oldest: number }>();
  for (const record of records) {
    const claim = record.claim;
    if (!claim) continue;
    const countryId = claim.countryId;
    if (!countryId) continue;
    const effectiveClaim =
      typeof record.paidScale === "number" &&
      Number.isFinite(record.paidScale) &&
      record.paidScale > 0
        ? claimAtFiscalScale(claim, record.paidScale)
        : claim;
    const unpaidFraction = remainingSovereignCouponFraction(effectiveClaim, record.paidLocal);
    if (!(unpaidFraction > 0)) continue;
    let owed = 0;
    for (const holder of effectiveClaim.holders ?? []) {
      if (holder.kind !== "corporation" || holder.id !== corporationId) continue;
      if (propBookOnly && holder.bankPropBook !== true) continue;
      const anchor = finite(holder.amountAnchor)
        ? holder.amountAnchor
        : finite(holder.amountLocal) && finite(claim.anchorRate) && claim.anchorRate > 0
          ? holder.amountLocal / claim.anchorRate
          : 0;
      if (anchor <= 0) continue;
      const remainingAnchor = anchor * unpaidFraction;
      // A quote frozen in the holder's own currency is the cash settlement
      // will actually credit; otherwise convert the anchor amount at today's rate.
      if (
        holder.payeeCurrencyCode === displayCurrency &&
        finite(holder.payeeLocalPerAnchor) &&
        holder.payeeLocalPerAnchor > 0
      ) {
        owed += remainingAnchor * holder.payeeLocalPerAnchor;
      } else {
        owed += remainingAnchor * displayRate;
      }
    }
    if (owed <= 0) continue;
    const entry = byIssuer.get(countryId) ?? {
      amount: 0,
      dueTurns: new Set<number>(),
      oldest: Number.POSITIVE_INFINITY,
    };
    entry.amount += owed;
    if (finite(claim.dueTurn)) {
      entry.dueTurns.add(claim.dueTurn);
      entry.oldest = Math.min(entry.oldest, claim.dueTurn);
    }
    byIssuer.set(countryId, entry);
  }

  return [...byIssuer.entries()]
    .map(([countryId, entry]) => {
      const oldestDueTurn = Number.isFinite(entry.oldest) ? entry.oldest : currentTurn;
      return {
        countryId,
        amountUnpaid: Math.round(entry.amount),
        unpaidTurns: Math.max(1, entry.dueTurns.size),
        oldestDueTurn,
        turnsOverdue: Math.max(0, currentTurn - oldestDueTurn),
      };
    })
    .sort((a, b) => b.amountUnpaid - a.amountUnpaid || a.countryId.localeCompare(b.countryId));
}
