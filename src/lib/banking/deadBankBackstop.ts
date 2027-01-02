import type { CurrencyCode } from "@/lib/constants/currencies";
import type { MoneyTarget } from "@/lib/banking/moneyMove";
import { truncateNpcBulkCash } from "@/lib/banking/rules/npcBulkCash";
import type { TransitionLeg, TransitionProjection } from "@/lib/banking/rules/boundary";

/** Outstanding Treasury backstop balance owed by a currency's deposit insurance fund. */
export function treasuryBackstopOutstanding(
  fund:
    | {
        treasuryBackstopLifetime?: number;
        treasuryBackstopRepaidLifetime?: number;
      }
    | null
    | undefined
): number {
  return Math.max(
    0,
    (fund?.treasuryBackstopLifetime ?? 0) - (fund?.treasuryBackstopRepaidLifetime ?? 0)
  );
}

export type BackstopRepaymentState = {
  remaining: number;
  treasuryTarget: MoneyTarget;
  budgetId: string;
  syncFederalBalance: boolean;
  currency: CurrencyCode;
};

/**
 * Splits a batched recovery credit so outstanding Treasury backstop draws are
 * repaid before excess recoveries replenish `depositInsuranceFunds.balance`.
 */
export function splitBackstopMove(
  move: { legs: TransitionLeg[]; projections: TransitionProjection[] },
  backstop: BackstopRepaymentState | undefined,
  fundTarget: MoneyTarget,
  cashUnit = 0
): { legs: TransitionLeg[]; projections: TransitionProjection[]; toTreasury: number } {
  if (!backstop || backstop.remaining <= 1e-9) {
    return { legs: move.legs, projections: move.projections, toTreasury: 0 };
  }
  const creditIndex = move.legs.findIndex(
    (leg) =>
      leg.kind === "credit" &&
      leg.collection === fundTarget.collection &&
      leg.path === fundTarget.path
  );
  if (creditIndex === -1) {
    return { legs: move.legs, projections: move.projections, toTreasury: 0 };
  }
  const totalCredit = move.legs[creditIndex].amount;
  const toTreasury = truncateNpcBulkCash(Math.min(backstop.remaining, totalCredit), cashUnit);
  if (toTreasury <= 1e-9) {
    return { legs: move.legs, projections: move.projections, toTreasury: 0 };
  }
  const toFund = Math.max(0, totalCredit - toTreasury);
  const legs = [...move.legs];
  const replacement: TransitionLeg[] = [
    {
      kind: "credit",
      amount: toTreasury,
      collection: backstop.treasuryTarget.collection,
      filter: backstop.treasuryTarget.filter,
      path: backstop.treasuryTarget.path,
      note: backstop.treasuryTarget.note,
    },
  ];
  if (toFund > 1e-9) {
    replacement.push({ ...move.legs[creditIndex], amount: toFund });
  }
  legs.splice(creditIndex, 1, ...replacement);

  const projections: TransitionProjection[] = [
    ...move.projections,
    {
      collection: "depositInsuranceFunds",
      filter: { _id: backstop.currency },
      update: { $inc: { treasuryBackstopRepaidLifetime: toTreasury } },
      note: "Record Treasury backstop repaid by dead-bank loan recovery",
    },
  ];
  if (backstop.syncFederalBalance) {
    projections.push({
      collection: "federalBudget",
      filter: { _id: backstop.budgetId },
      update: { $inc: { treasuryBalance: toTreasury } },
      note: "Sync federalBudget.treasuryBalance with repaid insurance backstop",
    });
  }
  return { legs, projections, toTreasury };
}
