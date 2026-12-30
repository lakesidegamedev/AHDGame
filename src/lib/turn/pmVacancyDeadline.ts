/**
 * Automatic parliamentary dissolutions.
 *
 * Runs once per turn for every parliamentary country. If a country's
 * governmentFormations.status is "pending" and the current turn is past
 * pmVacancyDeadlineTurn, triggers an auto-snap that bypasses the
 * per-appointment limit and cooldown.
 *
 * Runs AFTER runParliamentaryGovernmentPhases so a PM seated this turn has
 * their deadline cleared before the watcher checks.
 */
import type { Db } from "mongodb";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import { getDb } from "@/lib/mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  getCountryConfig,
  isParliamentarySystemForGovernmentType,
  supportsSnapElections,
} from "@/lib/constants/countries";
import { getParliamentaryCountryIds } from "@/lib/turn/parliamentaryGovernment";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { triggerSnapElection } from "@/lib/elections/resolution/snapElection";
import { logger } from "../observability/logger";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { supportsPrimeMinisterSuccessionLaw } from "@/lib/legislature/primeMinisterSuccessionLaw";
import { getLiveGovernmentType } from "@/lib/government/liveGovernmentType";

export interface ProcessPMVacancyDeadlinesResult {
  autoSnapsFired: CountryId[];
}

export async function processPMVacancyDeadlines(
  gameNow: Date,
  currentTurn: number,
  dbOverride?: Db
): Promise<ProcessPMVacancyDeadlinesResult> {
  const db = dbOverride ?? (await getDb());
  const autoSnapsFired: CountryId[] = [];
  const preset = await getGameStatePreset(db);

  // Full-simulation countries only: a background country (#5702) has no
  // politicians, government or legislature for this phase to run.
  const registered = new Set(await getFullSimulationCountryIds(db));
  const eligibleCountries = getParliamentaryCountryIds(preset).filter((id) => {
    if (!registered.has(id)) return false;
    const config = getCountryConfig(id, preset);
    return supportsSnapElections(config);
  });
  if (eligibleCountries.length === 0) return { autoSnapsFired };

  const govDocs = await getGovernmentFormationsCollection(db)
    .find({ _id: { $in: eligibleCountries } })
    .toArray();
  const govByCountry = new Map(govDocs.map((doc) => [doc._id, doc]));

  for (const countryId of eligibleCountries) {
    const gov = govByCountry.get(countryId);
    if (!gov) continue;
    // A country that reformed to a presidential republic no longer seats a
    // prime minister, so an old pending formation must not force a snap election.
    const governmentType = await getLiveGovernmentType(db, countryId);
    if (!isParliamentarySystemForGovernmentType(governmentType)) continue;
    const statutory =
      supportsPrimeMinisterSuccessionLaw(countryId) && gov.pmSuccessionElectionRequired === true;
    const vacancyExpired =
      gov.status === "pending" &&
      gov.pmVacancyDeadlineTurn != null &&
      currentTurn >= gov.pmVacancyDeadlineTurn;
    if (!statutory && !vacancyExpired) continue;

    try {
      const snap = await triggerSnapElection(db, countryId, gameNow, {
        reason: statutory ? "succession-law" : "auto-snap",
        bypassLimits: true,
      });
      if (snap.electionsSpawned > 0) autoSnapsFired.push(countryId);
    } catch (err) {
      logger.error("Turn", `Automatic dissolution failed for ${countryId}`, err);
    }
  }

  return { autoSnapsFired };
}
