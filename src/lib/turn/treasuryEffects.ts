import type { AnyBulkWriteOperation, Db } from "mongodb";
import { getTreasuryOperationsCollection } from "@/lib/db/collections/treasuryOperations";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import type { FederalBudget } from "@/lib/db/types/budget";

/**
 * Cabinet Monetary turn step (4f). For each country with an ACTIVE debt-management
 * operation, accelerate investor-confidence recovery while the op window is open
 * (clamped at baseline - zero effect at/above it), and close the op at expiry.
 * Writes federalBudget.investorConfidence DIRECTLY (the field the sovereign
 * confidence premium reads); it is NOT routed through the capped metric pipeline.
 * No active ops => no writes.
 */
export async function applyTreasuryEffects(
  db: Db,
  currentTurn: number
): Promise<{ opsApplied: number; opsExpired: number }> {
  const opsCol = getTreasuryOperationsCollection(db);
  const active = await opsCol.find({ activeOp: { $ne: null } }).toArray();
  if (active.length === 0) return { opsApplied: 0, opsExpired: 0 };

  let opsApplied = 0;
  let opsExpired = 0;
  const now = new Date();
  const expiredOps: AnyBulkWriteOperation<(typeof active)[number]>[] = [];
  const ongoingOps: typeof active = [];

  for (const doc of active) {
    const op = doc.activeOp;
    if (!op) continue;

    if (currentTurn >= op.expiresTurn) {
      expiredOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: { activeOp: null, updatedAt: now },
            $push: {
              history: {
                launchedTurn: op.launchedTurn,
                expiresTurn: op.expiresTurn,
                launchedBy: op.launchedBy,
                launchedByName: op.launchedByName,
              },
            },
          },
        },
      });
      opsExpired++;
      continue;
    }

    ongoingOps.push(doc);
  }

  const confidenceByBudgetId = new Map<string, number>();
  const finalBudgetConfidence = new Map<string, number>();
  if (ongoingOps.length > 0) {
    const budgetIds = Array.from(
      new Set(ongoingOps.map((doc) => getNationalBudgetId(doc.countryId)))
    );
    const budgets = await federalBudgetCollection(db)
      .find({ _id: { $in: budgetIds } }, { projection: { investorConfidence: 1 } })
      .toArray();
    for (const budget of budgets) {
      if (typeof budget.investorConfidence === "number") {
        confidenceByBudgetId.set(budget._id, budget.investorConfidence);
      }
    }

    for (const doc of ongoingOps) {
      const op = doc.activeOp;
      if (!op) continue;
      const budgetId = getNationalBudgetId(doc.countryId);
      const current = confidenceByBudgetId.get(budgetId);
      if (typeof current !== "number" || current >= INVESTOR_CONFIDENCE_BASELINE) {
        // At/above baseline (or unset) - accelerated recovery has no effect.
        continue;
      }
      const next = Math.min(INVESTOR_CONFIDENCE_BASELINE, current + op.boostPerTurn);
      confidenceByBudgetId.set(budgetId, next);
      finalBudgetConfidence.set(budgetId, next);
      opsApplied++;
    }
  }

  const budgetOps: AnyBulkWriteOperation<FederalBudget>[] = Array.from(
    finalBudgetConfidence.entries(),
    ([budgetId, investorConfidence]) => ({
      updateOne: {
        filter: { _id: budgetId },
        update: { $set: { investorConfidence } },
      },
    })
  );

  await Promise.all([
    expiredOps.length > 0 ? opsCol.bulkWrite(expiredOps) : Promise.resolve(),
    budgetOps.length > 0 ? federalBudgetCollection(db).bulkWrite(budgetOps) : Promise.resolve(),
  ]);

  return { opsApplied, opsExpired };
}
