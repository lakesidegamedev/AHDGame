import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "mongodb";
import { readEnv } from "@/lib/config/read";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getDb } from "@/lib/mongodb";

export interface UniversalTaxesGameStateSlice {
  preset?: string;
  universalTaxesEnabled?: boolean;
}

const TAX_SUITE_FLAG_PROJECTION = {
  preset: 1,
  universalTaxesEnabled: 1,
} as const;

const taxSuiteScope = new AsyncLocalStorage<boolean>();

/**
 * Environment fallback for the national tax suite. Opt-in via
 * `AHD_UNIVERSAL_TAXES_ENABLED=true` so existing live worlds without an
 * explicit `gameState.universalTaxesEnabled` flag remain off until enabled.
 */
export function envUniversalTaxesEnabled(): boolean {
  return readEnv("AHD_UNIVERSAL_TAXES_ENABLED") === "true";
}

/**
 * Resolve whether the national universal tax suite is enabled from a `gameState`
 * slice. An explicit boolean on `gameState` always wins; absent means off unless
 * `AHD_UNIVERSAL_TAXES_ENABLED=true` is set in the environment. Newly seeded
 * worlds opt in by writing `universalTaxesEnabled: true` on `gameState`.
 */
export function resolveUniversalTaxesFromGameState(
  state: UniversalTaxesGameStateSlice | null | undefined
): boolean {
  if (typeof state?.universalTaxesEnabled === "boolean") {
    return state.universalTaxesEnabled;
  }
  return envUniversalTaxesEnabled();
}

export function runWithUniversalTaxesFlag<T>(enabled: boolean, work: () => T): T {
  return taxSuiteScope.run(enabled, work);
}

export function getScopedUniversalTaxesEnabled(): boolean | undefined {
  return taxSuiteScope.getStore();
}

export function universalTaxesEnabled(): boolean {
  const scoped = taxSuiteScope.getStore();
  if (scoped !== undefined) return scoped;
  return envUniversalTaxesEnabled();
}

async function readTaxSuiteGameState(db?: Db): Promise<UniversalTaxesGameStateSlice | null> {
  try {
    const resolvedDb = db ?? (await getDb());
    if (!resolvedDb || typeof (resolvedDb as { collection?: unknown }).collection !== "function") {
      return null;
    }
    return await gameStateCollection<UniversalTaxesGameStateSlice & { _id: string }>(
      resolvedDb
    ).findOne({ _id: "current" }, { projection: TAX_SUITE_FLAG_PROJECTION });
  } catch {
    return null;
  }
}

export async function resolveUniversalTaxesEnabled(db?: Db): Promise<boolean> {
  const scoped = taxSuiteScope.getStore();
  if (scoped !== undefined) return scoped;
  const doc = await readTaxSuiteGameState(db);
  return resolveUniversalTaxesFromGameState(doc);
}

export async function withUniversalTaxesFlag<T>(
  db: Db | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (taxSuiteScope.getStore() !== undefined) return work();
  const enabled = await resolveUniversalTaxesEnabled(db);
  return runWithUniversalTaxesFlag(enabled, work);
}
