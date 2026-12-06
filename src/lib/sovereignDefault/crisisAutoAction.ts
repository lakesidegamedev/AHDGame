/**
 * Sovereign default crisis auto-action timer.
 *
 * If a player executive has not acted within EXECUTIVE_DECISION_HOURS of
 * crisis fire, auto-trigger Repudiate so countries cannot stay stuck in
 * `crisisPending`.
 */

import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { applyRepudiateResolution } from "./resolution/repudiate";
import type { CountryId } from "@/lib/constants/countries";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { sovereignCrisisDecisionsCollection } from "@/lib/db/repositories/sovereignCrisisDecisions";

export interface CrisisAutoActionReport {
  countriesChecked: number;
  autoRepudiated: string[];
}

/**
 * For every player-enabled country that is still in `crisisPending` with an
 * expired `crisisAutoActionAt` timestamp, auto-trigger Repudiate.
 *
 * Called once per bond turn (before legislative processing) so the timer
 * fires even when no legislative phases are open.
 */
export async function processCrisisAutoActions(
  db: Db,
  realtimeMs: number,
  currentTurn: number
): Promise<CrisisAutoActionReport> {
  const report: CrisisAutoActionReport = {
    countriesChecked: 0,
    autoRepudiated: [],
  };

  // Find all federalBudget rows in crisisPending with an expired timer.
  // Disabled countries are gated from entering crisisPending (crisisDetection.ts
  // access guard), so scanning all is safe.
  const budgets = await federalBudgetCollection(db)
    .find(
      {
        sovereignCrisisState: "crisisPending",
        // Turn-first expiry (freezes on pause) with a wall-clock fallback for any
        // crisis fired before `crisisAutoActionAt.turn` existed.
        $or: [
          { "crisisAutoActionAt.turn": { $lte: currentTurn } },
          {
            "crisisAutoActionAt.turn": { $exists: false },
            "crisisAutoActionAt.realtimeMs": { $lte: realtimeMs },
          },
        ],
      },
      { projection: { countryId: 1 } }
    )
    .toArray();

  report.countriesChecked = budgets.length;

  if (budgets.length === 0) return report;
  const decisions = await sovereignCrisisDecisionsCollection(db)
    .find(
      {
        countryCode: { $in: budgets.map((budget) => budget.countryId as CountryId) },
        state: "open",
      },
      { projection: { countryCode: 1, proposingCharacterId: 1 } }
    )
    .toArray();
  const decisionByCountry = new Map<CountryId, (typeof decisions)[number]>();
  for (const decision of decisions)
    if (!decisionByCountry.has(decision.countryCode))
      decisionByCountry.set(decision.countryCode, decision);

  const missingDecisionIds: string[] = [];
  for (const budget of budgets) {
    const countryCode = budget.countryId as CountryId;
    const decision = decisionByCountry.get(countryCode);
    if (!decision) {
      missingDecisionIds.push(getNationalBudgetId(countryCode));
      continue;
    }

    console.log(
      `[crisisAutoAction] ${countryCode}: executive window expired, auto-triggering Repudiate (decision ${decision._id})`
    );

    try {
      const result = await applyRepudiateResolution(db, {
        countryCode,
        currentTurn,
        realtimeMs,
        decisionId: decision._id,
        executiveCharacterId: null,
        proposingCharacterId: decision.proposingCharacterId ?? null,
        deferNews: true,
      });

      if (result.ok) {
        report.autoRepudiated.push(countryCode);
        console.log(
          `[crisisAutoAction] ${countryCode}: auto-Repudiate complete (${result.bondsAffected} bonds affected)`
        );
      } else {
        console.error(
          `[crisisAutoAction] ${countryCode}: applyRepudiateResolution returned not-ok: ${result.reason}`
        );
      }
    } catch (err) {
      console.error(`[crisisAutoAction] ${countryCode}: auto-Repudiate threw:`, err);
    }
  }

  if (missingDecisionIds.length) {
    await federalBudgetCollection(db).updateMany(
      { _id: { $in: missingDecisionIds }, sovereignCrisisState: "crisisPending" },
      { $set: { crisisAutoActionAt: null } }
    );
    console.warn(
      `[crisisAutoAction] Cleared expired timers with no open decisions: ${missingDecisionIds.join(", ")}`
    );
  }
  return report;
}
