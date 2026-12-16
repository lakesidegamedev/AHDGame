import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "mongodb";
import type { GeoFeature } from "@/components/maps/RegionalGeoMap";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { statesCollection } from "@/lib/db/repositories/states";
import type { State } from "@/lib/db/types/state";
import { shardsForRegions } from "@/lib/maps/regionManifest";
import { sharedRegionBorders } from "@/lib/maps/sharedRegionBorders";
import { validateRegionCessionGeography } from "./rules/regionCession";

const loadedShards = new Map<string, Promise<GeoFeature[]>>();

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
  const rows = await statesCollection(db)
    .find({ countryId: { $in: [cedingCountry, receivingCountry] } })
    .project<Pick<State, "_id" | "countryId" | "name" | "region" | "votingSystem">>({
      _id: 1,
      countryId: 1,
      name: 1,
      region: 1,
      votingSystem: 1,
    })
    .sort({ _id: 1 })
    .toArray();
  const regions = rows.map((row) => ({
    id: String(row._id),
    countryId: row.countryId,
    name: row.name,
    province: row.region,
    votingSystem: row.votingSystem,
  }));
  const shards = shardsForRegions(regions.map((region) => region.id));
  const geometries = await Promise.all(shards.map((shard) => loadShard(shard.url)));
  const borders = sharedRegionBorders(geometries.flat());
  const { NPP_CAPITAL_STATES } = await import("@/lib/admin/spawnNppCorporation");
  return { regions, borders, capitalRegionId: NPP_CAPITAL_STATES[cedingCountry] || null };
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
