/**
 * Regenerate the modeled political openings:
 *   node --import tsx scripts/seeds/derive-modeled-politics.ts 2027 --write
 *   node --import tsx scripts/seeds/derive-modeled-politics.ts 1979 --write
 * 1979 covers only the countries missing from the older non-playable board file.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CountryGeography } from "@/lib/countries/contract";
import type { CountryId } from "@/lib/constants/countries";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { POLITICAL_METRIC_COUNTRY_IDS, type PoliticalMetricId } from "@/lib/politicalMetrics/types";
import { COUNTRY_ORDER } from "@/lib/constants/countriesCoreTables";
import { tierFor } from "@/lib/world/eraRoster";
import { MODELED_1979_BOARD_COUNTRY_IDS } from "@/lib/politicalMetrics/seeds/nonPlayableBoardsSchema";
import { loadSeededStateMetrics } from "@/lib/states/conditions/seedMetricsLoader";
import { deriveCountryBoard } from "@/lib/politicalMetrics/derive/deriveFamilies";
import { countryLeanFromParties } from "@/lib/politicalMetrics/derive/countryLean";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { cnRegions2027 } from "@/lib/countries/cn/data/cnRegions2027";
import { huStateMetrics2027 } from "@/lib/countries/hu/data/huStateMetrics2027";
import { loadModernTransitionMetricsBundle } from "@/lib/admin/seed/seedModernTransitionCountries";
import {
  APPROVAL_AFFINITY_WEIGHT,
  APPROVAL_OBJECTIVE_WEIGHT,
  affinityScore,
  objectiveScore,
} from "@/lib/politicalLegislation/rules/approval";

const seedRequire = createRequire(resolve("package.json"));
const year = process.argv.includes("1979") ? 1979 : 2027;
const preset = year === 1979 ? "1979-default" : "2027-default";

async function metricsFor(country: CountryId): Promise<StateMetrics[]> {
  if (year === 1979) return loadSeededStateMetrics(country, preset);
  if (country === "PL" || country === "RO" || country === "BG") {
    return loadModernTransitionMetricsBundle(country, preset);
  }
  if (country === "HU") return huStateMetrics2027;
  return loadSeededStateMetrics(country, preset);
}

async function main() {
  const output = {
    basis: `Modeled ${year} opening: existing authored regional metrics and party roster, era-aware derivation, nearest authored defense board. Not a certified forecast.`,
    boards: {} as Record<string, Record<string, Record<PoliticalMetricId, number>>>,
    neutrals: {} as Record<string, number>,
    populations: {} as Record<string, Record<string, number>>,
  };
  const boardCountries = COUNTRY_ORDER.filter(
    (id) =>
      tierFor(preset, id) !== "absent" &&
      !(POLITICAL_METRIC_COUNTRY_IDS as readonly string[]).includes(id) &&
      (year !== 1979 || (MODELED_1979_BOARD_COUNTRY_IDS as readonly string[]).includes(id))
  );
  countries: for (const country of boardCountries) {
    const countryModule = seedRequire(
      resolve(`src/lib/countries/${country.toLowerCase()}/geography.ts`)
    ) as Record<string, CountryGeography>;
    const geography = countryModule[`${country}_GEOGRAPHY`];
    const regions: State[] =
      country === "CN"
        ? cnRegions2027
        : (geography?.regionBundles[preset] ?? geography?.regionBundles["2019-default"] ?? []);
    const metrics = await metricsFor(country);
    // No authored modern regional substrate means no invented country board.
    if (!regions.length || !metrics.length) continue;
    const populations = new Map(regions.map((r) => [String(r._id), r.population]));
    const boards: Record<string, Record<PoliticalMetricId, number>> = {};
    let weighted = 0;
    let total = 0;
    const lean = countryLeanFromParties(partySeedsForPreset(country, preset), preset);
    for (const metric of metrics) {
      const id = String(metric._id);
      if (!populations.has(id)) continue;
      const flat: Record<string, number> = {};
      for (const [category, values] of Object.entries(metric)) {
        if (!values || typeof values !== "object") continue;
        for (const [key, value] of Object.entries(values)) {
          const n = (value as { value?: number } | null)?.value;
          if (typeof n === "number" && Number.isFinite(n)) flat[`${category}.${key}`] = n;
        }
      }
      const derived = deriveCountryBoard({
        countryId: country,
        legacy: flat,
        macro: flat,
        year,
        lean,
      });
      // A country without authored inputs gets no invented board.
      if (derived.unauthored.length) {
        console.warn(`Skipping ${country}: missing ${derived.unauthored.join(", ")}`);
        continue countries;
      }
      const board = Object.fromEntries(
        Object.entries(derived.values).map(([key, family]) => [
          key,
          Math.round(family.value * 10) / 10,
        ])
      ) as Record<PoliticalMetricId, number>;
      boards[id] = board;
      const population = populations.get(id)!;
      weighted +=
        (APPROVAL_OBJECTIVE_WEIGHT * objectiveScore(board) +
          APPROVAL_AFFINITY_WEIGHT * affinityScore(board, 0)) *
        population;
      total += population;
    }
    if (Object.keys(boards).length !== populations.size)
      throw new Error(`Incomplete ${country} coverage`);
    output.boards[country] = boards;
    output.neutrals[country] = Math.round((weighted / total) * 100) / 100;
    output.populations[country] = Object.fromEntries(populations);
  }
  if (process.argv.includes("--write")) {
    writeFileSync(
      resolve(`src/lib/politicalMetrics/seeds/modeledApprovalNeutrals${year}.json`),
      JSON.stringify(output.neutrals, null, 2) + "\n"
    );
    writeFileSync(
      resolve(
        year === 1979
          ? "src/data/political-metrics/modeled-opening-1979.json"
          : "src/lib/politicalMetrics/seeds/modeledOpening2027.json"
      ),
      JSON.stringify(output, null, 2) + "\n"
    );
  }
  console.log(
    JSON.stringify({ countries: Object.keys(output.boards).length, neutrals: output.neutrals })
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
