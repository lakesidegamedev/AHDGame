import type { Db } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getDb } from "@/lib/mongodb";
import { appropriationsStartTurn } from "./config";
import {
  annualAppropriationsEnforcement,
  getScopedAppropriationsFlags,
  resolveAppropriationsFlagsFromGameState,
  runWithAppropriationsFlags,
  universalTaxesEnabled,
  type AppropriationsGameStateSlice,
  type AppropriationsRuntimeFlags,
} from "./runtimeScope";

const APPROPRIATIONS_FLAGS_PROJECTION = {
  preset: 1,
  appropriationsEnabled: 1,
  appropriationsStartTurn: 1,
  annualAppropriationsEnforcementEnabled: 1,
  universalTaxesEnabled: 1,
  currentTurn: 1,
} as const;

async function readAppropriationsGameState(db?: Db): Promise<AppropriationsGameStateSlice | null> {
  try {
    const resolvedDb = db ?? (await getDb());
    if (!resolvedDb || typeof (resolvedDb as { collection?: unknown }).collection !== "function") {
      return null;
    }
    return await gameStateCollection<AppropriationsGameStateSlice & { _id: string }>(
      resolvedDb
    ).findOne({ _id: "current" }, { projection: APPROPRIATIONS_FLAGS_PROJECTION });
  } catch {
    return null;
  }
}

export async function loadAppropriationsFlags(db?: Db): Promise<AppropriationsRuntimeFlags> {
  const scoped = getScopedAppropriationsFlags();
  if (scoped !== undefined) return scoped;
  const doc = await readAppropriationsGameState(db);
  if (!doc) {
    return {
      startTurn: appropriationsStartTurn(),
      enforceAnnualAppropriations: annualAppropriationsEnforcement(),
      universalTaxesEnabled: universalTaxesEnabled(),
    };
  }
  const fromDoc = resolveAppropriationsFlagsFromGameState(doc);
  const startTurn =
    typeof doc.appropriationsEnabled === "boolean"
      ? fromDoc.startTurn
      : (appropriationsStartTurn() ?? fromDoc.startTurn);
  const enforceAnnualAppropriations =
    typeof doc.annualAppropriationsEnforcementEnabled === "boolean"
      ? fromDoc.enforceAnnualAppropriations
      : annualAppropriationsEnforcement() || fromDoc.enforceAnnualAppropriations;
  const universalTaxes =
    typeof doc.universalTaxesEnabled === "boolean"
      ? fromDoc.universalTaxesEnabled
      : universalTaxesEnabled();
  return {
    startTurn,
    enforceAnnualAppropriations,
    universalTaxesEnabled: universalTaxes,
  };
}

export async function resolveAppropriationsStartTurn(db?: Db): Promise<number | null> {
  return (await loadAppropriationsFlags(db)).startTurn;
}

export async function resolveAnnualAppropriationsEnforcement(db?: Db): Promise<boolean> {
  return (await loadAppropriationsFlags(db)).enforceAnnualAppropriations;
}

export async function resolveUniversalTaxesEnabled(db?: Db): Promise<boolean> {
  return (await loadAppropriationsFlags(db)).universalTaxesEnabled;
}

export async function withAppropriationsFlags<T>(
  db: Db | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (getScopedAppropriationsFlags() !== undefined) return work();
  const flags = await loadAppropriationsFlags(db);
  return runWithAppropriationsFlags(flags, work);
}
