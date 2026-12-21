import type { Db } from "mongodb";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { getFrontierRacesCollection } from "@/lib/db/collections/frontierRaces";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import type { FrontierRaceState } from "@/lib/db/types/frontierRace";
import { getEraContext } from "@/lib/era/context";
import { FRONTIER_RACES, entrantKey, raceStatus, type FrontierRaceDef } from "./rules";
import type { CountryCostQuote, FundArgs, FundResult } from "./service";

export const NPP_RACE_CADENCE_TURNS = 8;
const NPP_POINTS_PER_BID = 30;
const MAX_NPP_BIDS_PER_TURN = 4;
const RESERVE_MULTIPLIER = 15;

export interface NppRaceDeps {
  fund: (args: FundArgs) => Promise<FundResult>;
  quoteCost: (countryId: string, points: number) => Promise<CountryCostQuote>;
}

/**
 * Keep post-2027 frontier races alive even when player capitals focus elsewhere:
 * ensures open races have a board entry and lets solvent NPP sovereigns place
 * bounded periodic bids through `fundFrontierRace`.
 */
export async function advanceNppFrontierRaces(
  db: Db,
  turn: number,
  deps: NppRaceDeps
): Promise<number> {
  const era = await getEraContext(db);
  const year = era.year ?? 0;
  if (year < 2027 || turn % NPP_RACE_CADENCE_TURNS !== 0) return 0;

  const openDefs: FrontierRaceDef[] = FRONTIER_RACES.filter((def) => year >= def.opensYear);
  if (openDefs.length === 0) return 0;

  const races = getFrontierRacesCollection(db);
  const now = new Date();
  await races.bulkWrite(
    openDefs.map((def) => ({
      updateOne: {
        filter: { _id: def.id },
        update: { $setOnInsert: { contributions: {}, names: {}, updatedAt: now } },
        upsert: true,
      },
    })),
    { ordered: false }
  );

  const [tiers, formations, budgets, raceDocs] = await Promise.all([
    loadCountryTiers(db),
    governmentFormationsCollection<{ _id: string; status?: string }>(db)
      .find({ status: "formed" }, { projection: { _id: 1 } })
      .toArray(),
    federalBudgetCollection<{ countryId?: string; treasuryBalance?: number; gdp?: number }>(db)
      .find({}, { projection: { countryId: 1, treasuryBalance: 1, gdp: 1 } })
      .toArray(),
    races
      .find(
        { _id: { $in: openDefs.map((def) => def.id) } },
        { projection: { _id: 1, winner: 1, contributions: 1, nppFundedTurns: 1 } }
      )
      .toArray(),
  ]);

  const formedCountries = new Set(formations.map((f) => f._id));
  const budgetByCountry = new Map<string, { treasuryBalance: number; gdp: number }>();
  for (const row of budgets) {
    if (!row.countryId) continue;
    budgetByCountry.set(row.countryId, {
      treasuryBalance: typeof row.treasuryBalance === "number" ? row.treasuryBalance : 0,
      gdp: typeof row.gdp === "number" ? row.gdp : 0,
    });
  }

  const docById = new Map<string, FrontierRaceState>(raceDocs.map((d) => [d._id, d]));
  const candidates = openDefs
    .map((def) => ({ def, doc: docById.get(def.id) }))
    .filter(({ def, doc }) => raceStatus(def, year, doc?.winner) === "open");
  if (candidates.length === 0) return 0;

  const eligibleCountries = tiers.registeredIds
    .filter((id) => tiers.tierOf(id) === "npp" && formedCountries.has(id))
    .sort((a, b) => (budgetByCountry.get(b)?.gdp ?? 0) - (budgetByCountry.get(a)?.gdp ?? 0));

  const quoteByCountry = new Map<string, number>();
  for (const countryId of eligibleCountries) {
    const quote = await deps.quoteCost(countryId, NPP_POINTS_PER_BID);
    if (quote.local > 0) quoteByCountry.set(countryId, quote.local);
  }

  const plannedBids: Array<{ raceId: FrontierRaceDef["id"]; countryId: string }> = [];
  for (const { def, doc } of candidates) {
    if (plannedBids.length >= MAX_NPP_BIDS_PER_TURN) break;
    if (doc?.winner) continue;
    for (const countryId of eligibleCountries) {
      if (plannedBids.length >= MAX_NPP_BIDS_PER_TURN) break;
      const lastFunded = doc?.nppFundedTurns?.[countryId] ?? 0;
      if (lastFunded >= turn) continue;

      const balance = budgetByCountry.get(countryId)?.treasuryBalance ?? 0;
      const localCost = quoteByCountry.get(countryId) ?? 0;
      if (!(localCost > 0) || balance < localCost * RESERVE_MULTIPLIER) continue;

      // Prioritize races where this sovereign has not yet led, or join an open contest.
      const myPoints = doc?.contributions?.[entrantKey("country", countryId)] ?? 0;
      const topPoints = Math.max(0, ...Object.values(doc?.contributions ?? {}));
      if (topPoints > 0 && myPoints >= topPoints + 250) continue;

      plannedBids.push({ raceId: def.id, countryId });
    }
  }
  if (plannedBids.length === 0) return 0;

  const claimAt = new Date();
  const stamp = await races.bulkWrite(
    plannedBids.map(({ raceId, countryId }) => ({
      updateOne: {
        filter: {
          _id: raceId,
          winner: { $exists: false },
          [`nppFundedTurns.${countryId}`]: { $ne: turn },
        } as never,
        update: { $set: { [`nppFundedTurns.${countryId}`]: turn, updatedAt: claimAt } },
      },
    })),
    { ordered: false }
  );
  if ((stamp.modifiedCount ?? 0) + (stamp.upsertedCount ?? 0) === 0) return 0;

  let placed = 0;
  for (const { raceId, countryId } of plannedBids) {
    const res = await deps.fund({
      raceId,
      kind: "country",
      entityId: countryId,
      points: NPP_POINTS_PER_BID,
      turn,
    });
    if (res.ok) placed += 1;
  }
  return placed;
}
