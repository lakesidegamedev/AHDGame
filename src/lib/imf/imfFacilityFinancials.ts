import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import {
  IMF_BAILOUT_DEFAULT_INCOME_CAPTURE_FRACTION,
  IMF_BAILOUT_INCOME_FRACTION_CAP,
} from "@/lib/imf/constants";
import { computeImfFacilityPaymentTurn } from "@/lib/imf/imfFacilityMath";
import type { ImfFacilityReceivableRow } from "@/lib/corporations/imfPortfolioReceivables";

import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";

const PRINCIPAL_EPS = 1e-6;

/**
 * Same cash payment (₳ per turn) as {@link processImfBailoutPayments} uses for a rescued corp,
 * given per-turn snapshot income (anchor units).
 */
export function imfFacilityPaymentAnchorPerTurn(
  corp: Pick<
    Corporation,
    | "imfBailoutActive"
    | "imfFacilityPrincipalOutstanding"
    | "imfFacilityAnnualRate"
    | "imfFacilityAmortizationTurnsRemaining"
    | "imfFacilityIncomeCaptureFraction"
  >,
  turnIncomeAnchor: number,
  component: "cash" | "interest" = "cash"
): number {
  if (corp.imfBailoutActive !== true) return 0;
  const principal = corp.imfFacilityPrincipalOutstanding ?? 0;
  if (principal <= PRINCIPAL_EPS) return 0;

  const incomeCapFraction = Math.min(
    IMF_BAILOUT_INCOME_FRACTION_CAP,
    corp.imfFacilityIncomeCaptureFraction ?? IMF_BAILOUT_DEFAULT_INCOME_CAPTURE_FRACTION
  );

  const split = computeImfFacilityPaymentTurn({
    principalOutstanding: principal,
    annualRatePercent: corp.imfFacilityAnnualRate ?? 0,
    remainingTurns: corp.imfFacilityAmortizationTurnsRemaining ?? 48,
    turnIncome: turnIncomeAnchor,
    incomeCapFraction,
  });
  return component === "interest" ? split.interestPortion : split.actualPayment;
}

/**
 * Sum of IMF facility cash received by the lender this turn (anchor ₳), using each borrower's
 * latest corporationHistory `income` as the cap basis (matches turn processing).
 */
export async function sumImfLenderReceiptsAnchorPerTurnForReceivables(
  db: Db,
  receivables: ImfFacilityReceivableRow[],
  component: "cash" | "interest" = "cash"
): Promise<number> {
  if (receivables.length === 0) return 0;

  const borrowerIds = receivables.map((r) => new ObjectId(r.borrowerCorporationId));
  const incomeRows = await corporationHistoryCollection<{
    corporationId: ObjectId;
    income?: number;
  }>(db)
    .aggregate<{ _id: ObjectId; income: number; currencyCode?: string; fxRateAtWrite?: number }>([
      { $match: { corporationId: { $in: borrowerIds } } },
      // Sort on the group key first so the {corporationId, turn} index serves
      // match, sort and $first as a DISTINCT_SCAN (one entry per corporation)
      // instead of walking the whole history by turn (#2693).
      { $sort: { corporationId: 1, turn: -1 } },
      {
        $group: {
          _id: "$corporationId",
          income: { $first: "$income" },
          currencyCode: { $first: "$currencyCode" },
          fxRateAtWrite: { $first: "$fxRateAtWrite" },
        },
      },
    ])
    .toArray();
  const incomeByBorrower = new Map(
    incomeRows.map((r) => {
      const rate = r.currencyCode ? r.fxRateAtWrite : 1;
      return [
        r._id.toString(),
        rate && rate > 0 && Number.isFinite(rate) && typeof r.income === "number"
          ? r.income / rate
          : 0,
      ];
    })
  );

  let total = 0;
  for (const r of receivables) {
    const turnIncome = incomeByBorrower.get(r.borrowerCorporationId) ?? 0;
    const capture =
      r.incomeCaptureFraction != null
        ? Math.min(IMF_BAILOUT_INCOME_FRACTION_CAP, r.incomeCaptureFraction)
        : Math.min(IMF_BAILOUT_INCOME_FRACTION_CAP, IMF_BAILOUT_DEFAULT_INCOME_CAPTURE_FRACTION);
    const split = computeImfFacilityPaymentTurn({
      principalOutstanding: r.principalOutstanding,
      annualRatePercent: r.annualRatePercent,
      remainingTurns: r.amortizationTurnsRemaining,
      turnIncome,
      incomeCapFraction: capture,
    });
    total += component === "interest" ? split.interestPortion : split.actualPayment;
  }
  return total;
}

/** Scale per-turn anchor flows to the same "daily" units as bond coupon lines on the corp page. */
export function anchorPerTurnToFinancialDaily(anchorPerTurn: number): number {
  return anchorPerTurn * TURNS_PER_DAY;
}
