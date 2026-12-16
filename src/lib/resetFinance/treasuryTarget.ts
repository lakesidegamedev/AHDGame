import type { ClientSession, UpdateResult } from "mongodb";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
/**
 * Canonical cash-target resolution for countries with an active v2 Cabinet
 * `resetNationalTreasuries` ledger vs legacy `federalBudget.treasuryCashLocal`.
 */
import type { Db } from "mongodb";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  type ResetVersionState,
} from "@/lib/resetVersions/rules";
import type { ResetNationalTreasurySnapshot, ResetTreasuryCountry } from "./rules/treasurySnapshot";

export interface ResetTreasuryCashTarget {
  countryId: ResetTreasuryCountry;
  worldId: string;
  collection: "resetNationalTreasuries";
  filter: { _id: ResetTreasuryCountry; worldId: string };
  path: "cash";
  cashLocal: number;
  isResetTreasury: true;
  lastSettlement?: ResetNationalTreasurySnapshot["lastSettlement"];
}

export interface LegacyTreasuryCashTarget {
  countryId: string;
  budgetId: string;
  collection: "federalBudget";
  filter: { _id: string };
  path: "treasuryCashLocal";
  cashLocal: number;
  isResetTreasury: false;
}

export type TreasuryCashTarget = ResetTreasuryCashTarget | LegacyTreasuryCashTarget;

export interface ResetTreasuryCashDebitTarget {
  collection: "resetNationalTreasuries" | "federalBudget";
  filter: Record<string, unknown>;
  path: "cash" | "treasuryCashLocal";
}

export async function loadResetTreasuryCashTargetsFromGameState(
  db: Db,
  gameState: ResetVersionState | null | undefined,
  countryIds?: readonly string[],
  includeSettlement = false
): Promise<Map<string, ResetTreasuryCashTarget>> {
  const out = new Map<string, ResetTreasuryCashTarget>();
  const worldId = typeof gameState?.resetWorldId === "string" ? gameState.resetWorldId : "";
  if (!worldId) return out;
  const eligible = RESET_V2_COUNTRIES.filter(
    (countryId) =>
      (!countryIds || countryIds.includes(countryId)) &&
      resetSystemVersionsForCountry(gameState ?? null, RESET_V2_READY, countryId).cabinet === "v2"
  );
  if (eligible.length === 0) return out;
  const rows = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db)
    .find(
      { worldId, _id: { $in: eligible } },
      {
        projection: {
          _id: 1,
          worldId: 1,
          countryId: 1,
          cash: 1,
          ...(includeSettlement ? { lastSettlement: 1 } : {}),
        },
      }
    )
    .toArray();
  for (const row of rows) {
    if (typeof row.cash !== "number" || !Number.isFinite(row.cash)) continue;
    const countryId = row.countryId ?? row._id;
    out.set(countryId, {
      countryId,
      worldId: row.worldId,
      collection: "resetNationalTreasuries",
      filter: { _id: row._id, worldId: row.worldId },
      path: "cash",
      cashLocal: row.cash,
      ...(includeSettlement && row.lastSettlement ? { lastSettlement: row.lastSettlement } : {}),
      isResetTreasury: true,
    });
  }
  return out;
}

export async function loadResetTreasuryCashTargets(
  db: Db,
  countryIds?: readonly string[]
): Promise<Map<string, ResetTreasuryCashTarget>> {
  const state = await gameStateCollection<ResetVersionState & { _id: string }>(db).findOne(
    { _id: "current" },
    {
      projection: {
        preset: 1,
        resetWorldId: 1,
        metricsSystemVersion: 1,
        cabinetSystemVersion: 1,
        resetVersionSeeds: 1,
      },
    }
  );
  return loadResetTreasuryCashTargetsFromGameState(db, state, countryIds);
}

export function cashDebitLegTarget(
  targets: ReadonlyMap<string, ResetTreasuryCashTarget> | undefined,
  countryId: string,
  budgetFilter: Record<string, unknown>,
  minAmount: number
): ResetTreasuryCashDebitTarget {
  const resetTarget = targets?.get(countryId);
  if (resetTarget) {
    return {
      collection: "resetNationalTreasuries",
      filter: { ...resetTarget.filter, cash: { $gte: minAmount } },
      path: "cash",
    };
  }
  return {
    collection: "federalBudget",
    filter: { ...budgetFilter, treasuryCashLocal: { $gte: minAmount } },
    path: "treasuryCashLocal",
  };
}

export function cashCreditLegTarget(
  targets: ReadonlyMap<string, ResetTreasuryCashTarget> | undefined,
  countryId: string,
  budgetFilter: Record<string, unknown>,
  requireExists = false
): ResetTreasuryCashDebitTarget {
  const resetTarget = targets?.get(countryId);
  if (resetTarget) {
    return {
      collection: "resetNationalTreasuries",
      filter: {
        ...resetTarget.filter,
        ...(requireExists ? { cash: { $exists: true } } : {}),
      },
      path: "cash",
    };
  }
  return {
    collection: "federalBudget",
    filter: {
      ...budgetFilter,
      ...(requireExists ? { treasuryCashLocal: { $exists: true } } : {}),
    },
    path: "treasuryCashLocal",
  };
}

export async function readLiveTreasuryCashLocal(
  db: Db,
  targets: ReadonlyMap<string, ResetTreasuryCashTarget> | undefined,
  countryId: string,
  budgetId: unknown
): Promise<number> {
  const resetTarget = targets?.get(countryId);
  if (resetTarget) {
    const row = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db).findOne(
      resetTarget.filter as never,
      { projection: { cash: 1 } }
    );
    return spendableTreasuryCashLocal(row?.cash) ?? 0;
  }
  const budget = await federalBudgetCollection(db).findOne(
    { _id: budgetId as never },
    { projection: { treasuryCashLocal: 1 } }
  );
  return spendableTreasuryCashLocal(budget?.treasuryCashLocal) ?? 0;
}

export function spendableTreasuryCashLocal(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : null;
}

/** A reserve or insurance debit and its fiscal record must commit together.
 * The budget owns the command revision, so a replay cannot debit cash twice.
 */
export async function debitWithBudgetRecord(
  db: Db,
  target: ResetTreasuryCashTarget["filter"] | undefined,
  amount: number,
  record: (session?: ClientSession) => Promise<UpdateResult>
) {
  if (!target) return record();
  return runRequiredTransaction(
    async (session) => {
      const recorded = await record(session);
      if (!recorded.matchedCount) return recorded;
      const debited = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
        db
      ).updateOne({ ...target, cash: { $gte: amount } }, { $inc: { cash: -amount } }, { session });
      if (!debited.matchedCount)
        throw new Error("Treasury cash cannot cover this debit in the active world.");
      return recorded;
    },
    { client: db.client }
  );
}
