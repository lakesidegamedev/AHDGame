import type { FederalBudget } from "@/lib/db/types/budget";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { afterCommit } from "@/lib/db/sessionDb";
/**
 * Per-turn recovery processor — runs from the bond turn pipeline.
 *
 * Advance fiscal recovery and refresh credit limits for dated defaults.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import { isInGoodFiscalStanding } from "./fiscalStanding";
import { computeRecoveryTransition } from "./computeTransition";
import { emitRecoveryCompleteNews } from "../crisisNews";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import {
  capSovereignRecoveryRating,
  currentSovereignCreditRating,
} from "@/lib/budget/rules/sovereignRate";
import { substepMarker } from "@/lib/observability/phaseSubsteps";

export interface RecoveryTurnReport {
  countriesEvaluated: number;
  countriesExited: string[];
}

export async function processSovereignRecoveryTurn(
  db: Db,
  currentTurn: number,
  beforeWrite?: Promise<void>
): Promise<RecoveryTurnReport> {
  const steps = substepMarker();
  const budgets = await federalBudgetCollection(db)
    .find(
      {
        $or: [
          { sovereignCrisisState: "recovering" },
          {
            lastDefaultTurn: { $gte: 0, $lte: currentTurn },
            crisisChoice: { $in: ["repudiate", "restructure"] },
          },
        ],
      },
      {
        projection: {
          _id: 1,
          countryId: 1,
          sovereignCrisisState: 1,
          crisisChoice: 1,
          lastDefaultTurn: 1,
          creditRating: 1,
          debtToGdpRatio: 1,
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
  let countriesEvaluated = 0;

  for (const budget of budgets) {
    if (budget.sovereignCrisisState === "recovering") countriesEvaluated++;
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

    const creditRating = transition.exitedRecovery
      ? capSovereignRecoveryRating(
          "BBB",
          { ...budget, sovereignCrisisState: "normal" },
          currentTurn
        )
      : currentSovereignCreditRating(budget, currentTurn);
    if (creditRating !== budget.creditRating || transition.exitedRecovery)
      transition.set.creditRating = creditRating;
    if (Object.keys(transition.set).length === 0) continue;

    ops.push({
      updateOne: {
        filter: {
          _id: budget._id,
          sovereignCrisisState: budget.sovereignCrisisState ?? { $exists: false },
          lastDefaultTurn: budget.lastDefaultTurn ?? null,
        },
        update: { $set: transition.set },
      },
    });

    if (transition.exitedRecovery) {
      countriesExited.push(budget.countryId ?? String(budget._id));
    }
  }

  const report = { countriesEvaluated, countriesExited };
  if (ops.length === 0) {
    steps.mark("sovereignRecovery.work");
    return report;
  }
  if (beforeWrite) {
    steps.mark("sovereignRecovery.work");
    await beforeWrite;
    steps.mark("sovereignRecovery.waitBeforeWrite");
  }
  const result = await withTurnValueSettlement(
    db,
    "sovereign-recovery",
    currentTurn,
    async (tx) => {
      await federalBudgetCollection(tx).bulkWrite(ops);
      await afterCommit(tx, () => {
        for (const code of countriesExited)
          deferAfterTurn("sovereignDefault.recoveryComplete", () =>
            emitRecoveryCompleteNews(code, currentTurn)
          );
      });
      return report;
    }
  );
  steps.mark("sovereignRecovery.work");
  return result;
}
