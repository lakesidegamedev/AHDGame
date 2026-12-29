import { describe, expect, it } from "vitest";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCore";
import { tierFor } from "@/lib/world/eraRoster";
import { REGION_TABLES } from "@/lib/seeds/contract/regionTables";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import { getRegionMetricPresets } from "@/lib/seeds/metricPresets";
import {
  BASE_1979_METRIC_COUNTRIES,
  CORE_1979_SUBSTRATE_COUNTRIES,
  LEGACY_1979_SUBSTRATE_COUNTRIES,
} from "@/lib/seeds/contract/substrateCoverage1979";
import { CORE_1979_COUNTRIES } from "@/lib/admin/seed/seedCore1979";

describe("1979 live-country substrate coverage", () => {
  const live = COUNTRY_ORDER.filter((countryId) => {
    const tier = tierFor("1979-default", countryId);
    return tier === "player" || tier === "econ";
  });
  const baseMetrics = new Set<string>(BASE_1979_METRIC_COUNTRIES);

  it("has a registered seeder for every live player/econ country", () => {
    expect(CORE_1979_COUNTRIES.map((entry) => entry.countryId)).toEqual([
      ...CORE_1979_SUBSTRATE_COUNTRIES,
    ]);
    expect([...live].sort()).toEqual(
      [
        ...new Set<string>([...CORE_1979_SUBSTRATE_COUNTRIES, ...LEGACY_1979_SUBSTRATE_COUNTRIES]),
      ].sort()
    );
  });

  it("has authored 1979 census and regional metrics for every live country", () => {
    const failures: string[] = [];
    for (const countryId of live) {
      const rows = REGION_TABLES[countryId as CountryId]?.table["1979-default"];
      if (!rows || rows.length === 0) {
        failures.push(`${countryId}: no 1979 regions`);
        continue;
      }
      for (const row of rows) {
        const stateId = String(row._id);
        const census = getRegionCensusData(countryId, stateId, "1979-default") as {
          age?: Record<string, number>;
        } | null;
        if (!census?.age || Object.keys(census.age).length === 0) {
          failures.push(`${countryId}/${stateId}: no 1979 census`);
        }
        if (
          !baseMetrics.has(countryId) &&
          !getRegionMetricPresets(countryId, stateId, "1979-default")
        ) {
          failures.push(`${countryId}/${stateId}: no 1979 metrics`);
        }
      }
    }
    expect(failures, failures.join("; ")).toEqual([]);
  });
});
