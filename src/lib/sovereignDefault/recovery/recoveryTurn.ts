import type { FederalBudget } from "@/lib/db/types/budget";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { afterCommit } from "@/lib/db/sessionDb";
/**
 * Per-turn recovery processor — runs from the bond turn pipeline.
 *
 * Iterates every country in `recovering` state, computes the transition,
 * persists, and emits a recovery-complete news event on exit.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import { isInGoodFiscalStanding } from "./fiscalStanding";
import { computeRecoveryTransition } from "./computeTransition";
import { emitRecoveryCompleteNews } from "../crisisNews";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { capSovereignRecoveryRating } from "@/lib/budget/rules/sovereignRate";

export interface RecoveryTurnReport {
  countriesEvaluated: number;
  countriesExited: string[];
}

export async function processSovereignRecoveryTurn(
  db: Db,
  currentTurn: number,
  beforeWrite?: Promise<void>
): Promise<RecoveryTurnReport> {
  const recovering = await federalBudgetCollection(db)
    .find(
      { sovereignCrisisState: "recovering" },
      {
        projection: {
          _id: 1,
          countryId: 1,
          sovereignCrisisState: 1,
          crisisChoice: 1,
          creditRating: 1,
          "revenue.total": 1,
          "spending.total": 1,
          "spending.debtInterest": 1,
          "recoveryStartedAt.turn": 1,
          recoveryFiscalDisciplineStreak: 1,
          recoveryGdpPenaltyTurnsRemaining: 1,
        },
      }
    )
    .toArray();
  const countriesExited: string[] = [];
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];

  for (const budget of recovering) {
    const inGoodStanding = isInGoodFiscalStanding({
      revenueTotal: budget.revenue?.total ?? 0,
      spendingTotal: budget.spending?.total ?? 0,
      spendingDebtInterest: budget.spending?.debtInterest ?? 0,
    });

    const transition = computeRecoveryTransition({
      currentState: budget.sovereignCrisisState,
      recoveryStartedAtTurn: budget.recoveryStartedAt?.turn ?? null,
      fiscalDisciplineStreak: budget.recoveryFiscalDisciplineStreak ?? 0,
      inGoodStanding,
      currentTurn,
      recoveryGdpPenaltyTurnsRemaining: budget.recoveryGdpPenaltyTurnsRemaining ?? null,
    });

    if (Object.keys(transition.set).length === 0) continue;

    if (!transition.exitedRecovery) {
      const currentRating = budget.creditRating ?? "AAA";
      const recoveryRating = capSovereignRecoveryRating(currentRating, budget);
      if (currentRating !== recoveryRating) transition.set.creditRating = recoveryRating;
    }

    ops.push({ updateOne: { filter: { _id: budget._id }, update: { $set: transition.set } } });

    if (transition.exitedRecovery) {
      countriesExited.push(budget.countryId ?? String(budget._id));
    }
  }

  const report = { countriesEvaluated: recovering.length, countriesExited };
  if (ops.length === 0) return report;
  if (beforeWrite) await beforeWrite;
  return withTurnValueSettlement(db, "sovereign-recovery", currentTurn, async (tx) => {
    await federalBudgetCollection(tx).bulkWrite(ops);
    await afterCommit(tx, () => {
      for (const code of countriesExited)
        deferAfterTurn("sovereignDefault.recoveryComplete", () =>
          emitRecoveryCompleteNews(code, currentTurn)
        );
    });
    return report;
  });
}
