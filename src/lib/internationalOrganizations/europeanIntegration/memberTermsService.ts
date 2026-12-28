import type { Db } from "mongodb";
import { integratesByTreaty, loadIntegrationLadder } from "./ladderService";
import {
  europeanTradeTerms,
  sharesForeignPolicy,
  steadyCurrencySince,
  type EuropeanTradeTerms,
} from "./rules/memberTerms";

/** Trade terms between treaty members, or null in worlds without treaties. */
export async function loadEuropeanTradeTerms(db: Db): Promise<EuropeanTradeTerms | null> {
  const world = await loadIntegrationLadder(db);
  return world ? europeanTradeTerms(world.ladder) : null;
}

export async function loadSteadyCurrencies(
  db: Db,
  preset: string | null | undefined
): Promise<ReadonlyMap<string, number>> {
  if (!integratesByTreaty(preset)) return new Map();
  const world = await loadIntegrationLadder(db);
  return world ? steadyCurrencySince(world.ladder) : new Map();
}

export const EMBARGO_BARRED_BY_TREATY =
  "These two countries share a foreign policy under a European treaty, so neither can embargo the other.";

export async function embargoBarredByTreaty(db: Db, a: string, b: string): Promise<boolean> {
  const world = await loadIntegrationLadder(db);
  return world ? sharesForeignPolicy(world.ladder, a, b) : false;
}
