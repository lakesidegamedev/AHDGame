/** Server seed adapter for the audited, committed Census county snapshots. */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CountyPopulation, CountyBaselineYear } from "./rules";

type Snapshot = { populations: Readonly<Record<string, number>> };
let cachedSnapshots: Readonly<Record<string, Snapshot>> | null = null;

function loadSnapshots(): Readonly<Record<string, Snapshot>> {
  if (!cachedSnapshots) {
    const filePath = path.join(
      process.cwd(),
      "src",
      "lib",
      "countries",
      "us",
      "data",
      "countyPopulationHistory.json"
    );
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      snapshots: Readonly<Record<string, Snapshot>>;
    };
    cachedSnapshots = parsed.snapshots;
  }
  return cachedSnapshots;
}

export function historicalCountyWeights(
  stateFips: string | undefined,
  year: CountyBaselineYear
): CountyPopulation[] {
  if (year === 2019) return [];
  if (!stateFips || !/^\d{2}$/.test(stateFips)) throw new Error("Invalid county state FIPS");
  const snapshot = loadSnapshots()[year];
  if (!snapshot) throw new Error(`Missing county population snapshot ${year}`);
  return Object.entries(snapshot.populations)
    .filter(([id]) => id.startsWith(stateFips))
    .map(([id, population]) => ({ id, population }));
}
