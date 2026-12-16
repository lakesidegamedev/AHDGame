import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "mongodb";
import type { GeoFeature } from "@/components/maps/RegionalGeoMap";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { AB_ADJACENCY_MAP } from "@/lib/countries/ab/geographyFacts";
import { COLD_WAR_REPUBLIC_SOURCES } from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import { QC_ADJACENCY_MAP } from "@/lib/countries/qc/geographyFacts";
import { RCA_ADJACENCY_MAP } from "@/lib/countries/rca/geographyFacts";
import { RTX_ADJACENCY_MAP } from "@/lib/countries/rtx/geographyFacts";
import { SCO_ADJACENCY_MAP } from "@/lib/countries/sco/geographyFacts";
import { WAL_ADJACENCY_MAP } from "@/lib/countries/wal/geographyFacts";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { State } from "@/lib/db/types/state";
import { addSupplementalLandBorders, linkLandRegions } from "@/lib/maps/landRegionBorders";
import { shardsForRegions } from "@/lib/maps/regionManifest";
import { sharedRegionBorders } from "@/lib/maps/sharedRegionBorders";
import { validateRegionCessionGeography } from "./rules/regionCession";

const loadedShards = new Map<string, Promise<GeoFeature[]>>();

const DEVOLVED_SHARDS = [
  { country: "SCO", url: "/sco-regions.json", codes: Object.keys(SCO_ADJACENCY_MAP) },
  { country: "WAL", url: "/wal-regions.json", codes: Object.keys(WAL_ADJACENCY_MAP) },
] as const;

// These independence seeds have regional boundaries in the adjacency data but
// no region polygons in the client. Quebec's river boundaries count as land.
const BORDERS_WITHOUT_SHARDS = [
  AB_ADJACENCY_MAP,
  QC_ADJACENCY_MAP,
  RCA_ADJACENCY_MAP,
  RTX_ADJACENCY_MAP,
];

export async function regionCessionBorders(regionIds: readonly string[]) {
  const present = new Set(regionIds);
  const urls = shardsForRegions(regionIds).map((shard) => shard.url);
  const aliases = new Map<string, string>();
  for (const { country, url, codes } of DEVOLVED_SHARDS) {
    const active = codes.filter((code) => present.has(code) || present.has(`${country}_${code}`));
    if (active.length) urls.push(url);
    for (const code of active) {
      const namespaced = `${country}_${code}`;
      if (present.has(namespaced)) aliases.set(code, namespaced);
    }
  }
  for (const republic of COLD_WAR_REPUBLIC_SOURCES) {
    if (present.has(republic.id)) {
      for (const code of republic.regions) aliases.set(code, republic.id);
    }
  }

  const geometries = await Promise.all(urls.map(loadShard));
  const borders = addSupplementalLandBorders(sharedRegionBorders(geometries.flat()));
  for (const adjacency of BORDERS_WITHOUT_SHARDS) {
    for (const [region, neighbors] of Object.entries(adjacency)) {
      for (const neighbor of neighbors) linkLandRegions(borders, region, neighbor);
    }
  }

  // Resolve the region IDs for this world after collecting the underlying
  // edges. Two subdivisions of the same aggregate do not make a new border.
  const liveBorders = new Map<string, Set<string>>();
  for (const [region, neighbors] of borders) {
    const liveRegion = aliases.get(region) ?? region;
    if (!present.has(liveRegion)) continue;
    for (const neighbor of neighbors) {
      const liveNeighbor = aliases.get(neighbor) ?? neighbor;
      if (present.has(liveNeighbor)) linkLandRegions(liveBorders, liveRegion, liveNeighbor);
    }
  }
  return liveBorders;
}

function cessionCapitalRegion(
  countryId: CountryId,
  year: number | undefined,
  holdings: readonly string[],
  defaultCapital: string
) {
  const alternativeCapitals: Partial<Record<CountryId, string[]>> = {
    DE: year !== undefined && year < 1999 ? ["NW"] : [],
    DD: ["BEO"],
    BG: ["BG41"],
    SCO: ["SCO_LOT", "LOT"],
    WAL: ["WAL_CDF", "CDF"],
  };
  const candidates = alternativeCapitals[countryId];
  return candidates?.find((id) => holdings.includes(id)) ?? (defaultCapital || null);
}

function loadShard(url: string): Promise<GeoFeature[]> {
  const cached = loadedShards.get(url);
  if (cached) return cached;
  const pending = readFile(join(process.cwd(), "public", url.slice(1)), "utf8")
    .then((contents) => (JSON.parse(contents) as { features: GeoFeature[] }).features)
    .catch((error: unknown) => {
      loadedShards.delete(url);
      throw error;
    });
  loadedShards.set(url, pending);
  return pending;
}

export async function loadRegionCessionGeography(
  db: Db,
  cedingCountry: CountryId,
  receivingCountry: CountryId
) {
  // A transaction-bound database performs these two reads sequentially.
  const rows = await statesCollection(db)
    .find({ countryId: { $in: [cedingCountry, receivingCountry] } })
    .project<Pick<State, "_id" | "countryId" | "name" | "region" | "regionType" | "votingSystem">>({
      _id: 1,
      countryId: 1,
      name: 1,
      region: 1,
      regionType: 1,
      votingSystem: 1,
    })
    .sort({ _id: 1 })
    .toArray();
  const world = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1 } }
  );
  const regions = rows.map((row) => ({
    id: String(row._id),
    countryId: row.countryId,
    name: row.name,
    province: row.region,
    regionType: row.regionType,
    votingSystem: row.votingSystem,
  }));
  const borders = await regionCessionBorders(regions.map((region) => region.id));
  const { NPP_CAPITAL_STATES } = await import("@/lib/admin/spawnNppCorporation");
  const capitalRegionId = cessionCapitalRegion(
    cedingCountry,
    world?.currentYear,
    regions.filter((region) => region.countryId === cedingCountry).map((region) => region.id),
    NPP_CAPITAL_STATES[cedingCountry]
  );
  return { regions, borders, capitalRegionId, currentYear: world?.currentYear };
}

export async function regionCessionChoices(
  db: Db,
  cedingCountry: CountryId,
  receivingCountry: CountryId
) {
  const { regions, borders, capitalRegionId } = await loadRegionCessionGeography(
    db,
    cedingCountry,
    receivingCountry
  );
  return regions.flatMap((region) => {
    if (region.countryId !== cedingCountry) return [];
    const result = validateRegionCessionGeography(
      { regionId: region.id, cedingCountry, receivingCountry },
      { regions, capitalRegionId, borderingRegionIds: [...(borders.get(region.id) ?? [])] }
    );
    return result.ok ? [{ id: region.id, name: region.name }] : [];
  });
}
