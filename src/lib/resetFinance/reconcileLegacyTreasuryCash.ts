/**
 * Idempotent one-time reconciliation that folds remaining legacy
 * `federalBudget.treasuryCashLocal` balances into active
 * `resetNationalTreasuries` rows.
 */
import type { Db } from "mongodb";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import {
  federalBudgetCollection,
  nationalBudgetCountryFilter,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  type ResetVersionState,
} from "@/lib/resetVersions/rules";
import type { ResetNationalTreasurySnapshot, ResetTreasuryCountry } from "./rules/treasurySnapshot";

/**
 * Idempotent one-time reconciliation: fold any remaining non-zero legacy
 * `federalBudget.treasuryCashLocal` balance into the matching country's active
 * `resetNationalTreasuries` row and zero `federalBudget.treasuryCashLocal` so
 * it cannot be double-counted. Safe on worlds without `resetNationalTreasuries`.
 */
export async function reconcileLegacyTreasuryCashIntoReset(
  db: Db,
  opts: { dryRun?: boolean } = {}
): Promise<{ documentsScanned: number; documentsUpdated: number; notes: string[] }> {
  const state = await gameStateCollection<
    ResetVersionState & { _id: string; currentTurn?: number }
  >(db).findOne(
    { _id: "current" },
    {
      projection: {
        preset: 1,
        currentTurn: 1,
        resetWorldId: 1,
        metricsSystemVersion: 1,
        cabinetSystemVersion: 1,
        resetVersionSeeds: 1,
      },
    }
  );
  const worldId = typeof state?.resetWorldId === "string" ? state.resetWorldId : "";
  const v2Countries = worldId
    ? RESET_V2_COUNTRIES.filter(
        (countryId) =>
          resetSystemVersionsForCountry(state, RESET_V2_READY, countryId).cabinet === "v2"
      )
    : [];
  if (!worldId || v2Countries.length === 0) {
    return {
      documentsScanned: 0,
      documentsUpdated: 0,
      notes: ["No active resetNationalTreasuries v2 Cabinet countries to reconcile."],
    };
  }

  const treasuryCollection = resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db);
  const [treasuries, budgets] = await Promise.all([
    treasuryCollection.find({ worldId, _id: { $in: v2Countries } }).toArray(),
    federalBudgetCollection(db)
      .find(nationalBudgetCountryFilter(v2Countries), {
        projection: { _id: 1, countryId: 1, currencyCode: 1, treasuryCashLocal: 1 },
      })
      .toArray(),
  ]);

  const treasuryByCountry = new Map(treasuries.map((row) => [row.countryId ?? row._id, row]));
  const budgetByCountry = new Map(
    budgets.map((row) => {
      const normalized = withNationalBudgetCountry(row);
      return [String(normalized.countryId), normalized] as const;
    })
  );

  let documentsUpdated = 0;
  const notes: string[] = [];
  const turn = typeof state?.currentTurn === "number" ? state.currentTurn : 0;
  const now = new Date();
  const residuals: Array<{
    countryId: string;
    budgetId: unknown;
    legacyCash: number;
    treasuryId: ResetTreasuryCountry;
    foldDelta: number;
  }> = [];

  for (const countryId of v2Countries) {
    const treasury = treasuryByCountry.get(countryId);
    const budget = budgetByCountry.get(countryId);
    if (!treasury || !budget) continue;
    const legacyCash = budget.treasuryCashLocal;
    if (typeof legacyCash !== "number" || !Number.isFinite(legacyCash) || legacyCash === 0) {
      continue;
    }

    if (opts.dryRun) {
      notes.push(
        `Would fold ${legacyCash} legacy treasuryCashLocal for ${countryId} into resetNationalTreasuries (current cash ${treasury.cash}).`
      );
      continue;
    }

    if (legacyCash > 0 && cashDeltaIsRepresented(treasury.cash, legacyCash)) {
      const currency =
        resolveCountryCurrencyCode(budget) ??
        COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
        "USD";
      const result = await settleTransition(db, {
        key: `migration:unify-reset-treasury-cash:${worldId}:${countryId}:t${turn}`,
        kind: "reset_treasury_cash_reconciliation",
        turn,
        currency,
        legs: [
          {
            kind: "debit",
            amount: legacyCash,
            collection: "federalBudget",
            filter: { _id: budget._id, treasuryCashLocal: legacyCash },
            path: "treasuryCashLocal",
            note: "Fold legacy treasuryCashLocal balance into resetNationalTreasuries",
          },
          {
            kind: "credit",
            amount: legacyCash,
            collection: "resetNationalTreasuries",
            filter: { _id: treasury._id, worldId },
            path: "cash",
            note: "Consolidate legacy treasuryCashLocal into resetNationalTreasuries.cash",
          },
        ],
        projections: [],
        event: {
          kind: "monetary.executed",
          command: "migration.unifyResetTreasuryCash",
          subjectType: "government",
          subjectId: countryId,
          amount: legacyCash,
        },
      });
      if (result.status === "applied") {
        documentsUpdated += 2;
        notes.push(
          `Folded ${legacyCash} legacy treasuryCashLocal for ${countryId} into resetNationalTreasuries.cash.`
        );
      } else if (result.status === "replayed") {
        notes.push(`Reconciliation for ${countryId} already applied.`);
      } else {
        throw new Error(
          result.error ?? `Failed to reconcile treasury cash for ${countryId} (${result.status})`
        );
      }
      continue;
    }

    // Defensive fallback for non-positive or sub-ULP residual balances, batched outside the loop.
    residuals.push({
      countryId,
      budgetId: budget._id,
      legacyCash,
      treasuryId: treasury._id,
      foldDelta: Math.max(-treasury.cash, legacyCash),
    });
  }

  if (residuals.length > 0) {
    const zeroResult = await federalBudgetCollection(db).bulkWrite(
      residuals.map((row) => ({
        updateOne: {
          filter: { _id: row.budgetId as never, treasuryCashLocal: row.legacyCash },
          update: { $set: { treasuryCashLocal: 0, updatedAt: now } },
        },
      })),
      { ordered: true }
    );
    if (zeroResult.matchedCount === residuals.length) {
      const creditResult = await treasuryCollection.bulkWrite(
        residuals.map((row) => ({
          updateOne: {
            filter: { _id: row.treasuryId, worldId },
            update: { $inc: { cash: row.foldDelta } },
          },
        })),
        { ordered: true }
      );
      if (creditResult.matchedCount !== residuals.length) {
        throw new Error("Missing resetNationalTreasuries row during residual reconciliation");
      }
      documentsUpdated += residuals.length * 2;
      for (const row of residuals) {
        notes.push(
          `Folded ${row.foldDelta} residual treasuryCashLocal for ${row.countryId} into resetNationalTreasuries.cash.`
        );
      }
    }
  }

  if (notes.length === 0) {
    notes.push(
      "All active resetNationalTreasuries countries already have zero legacy treasuryCashLocal."
    );
  }
  return {
    documentsScanned: treasuries.length + budgets.length,
    documentsUpdated,
    notes,
  };
}
