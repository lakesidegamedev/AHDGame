import type { Db } from "mongodb";
import { COLD_WAR_REPUBLIC_SOURCES } from "@/lib/countries/ru/data/coldWarRepublicAggregation";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getMacroCountriesCollection } from "@/lib/db/collections/macroCountries";
import { RP_PRESET_ID, isRpDemotedCountry, isRpMode, type RegionMode } from "./rp/rpModeManifest";
import { getWorldEntityMapSnapshot, type WorldEntityMapSnapshot } from "./worldEntityMap";
import { resolveBackgroundNationProfile } from "./macro/nationProfiles";
import { loadRuntimeWorldEntities } from "./succession/runtimeEntities";

const replacedRepublics = new Set<string>(
  COLD_WAR_REPUBLIC_SOURCES.map((republic) => republic.countryId)
);

/** Attach only active aggregate data from the same world preset. */
export async function loadWorldEntityMapSnapshot(
  db: Db,
  presetId: string,
  regionMode?: RegionMode
): Promise<WorldEntityMapSnapshot> {
  const [entries, union, gsMode] = await Promise.all([
    loadRuntimeWorldEntities(db, presetId),
    presetId === "1953-default" || presetId === "1979-default"
      ? countryGameStatesCollection(db).findOne(
          { _id: "RU" },
          {
            projection: { ruColdWarRepublicRegions: 1 },
          }
        )
      : null,
    regionMode === undefined && presetId === RP_PRESET_ID
      ? gameStateCollection(db).findOne({ _id: "current" }, { projection: { regionMode: 1 } })
      : null,
  ]);
  const effectiveRegionMode = regionMode ?? gsMode?.regionMode;
  const filteredEntries = union?.ruColdWarRepublicRegions
    ? entries.filter((entry) => !replacedRepublics.has(entry.entityId))
    : entries;
  const resolvedEntries =
    isRpMode(effectiveRegionMode) && presetId === RP_PRESET_ID
      ? filteredEntries.map((entry) =>
          isRpDemotedCountry(entry.entityId)
            ? {
                ...entry,
                simulationTier: "background-macro" as const,
                readiness: {
                  ...entry.readiness,
                  autonomous: "blocked" as const,
                  player: "blocked" as const,
                },
              }
            : entry
        )
      : filteredEntries;
  const snapshot = getWorldEntityMapSnapshot(presetId, resolvedEntries);
  const collection = await getMacroCountriesCollection(db);
  const rows = await collection
    .find({ presetId, simulationTier: "background-macro", retiredAt: null })
    .project({
      _id: 1,
      population: 1,
      economicSystem: 1,
      stability: 1,
      tradeExposure: 1,
      lastMacroTickTurn: 1,
      "contribution.computedOnTurn": 1,
      "dataQuality.provenance": 1,
    })
    .toArray();
  const byId = new Map(rows.map((row) => [row._id, row]));
  for (const item of Object.values(snapshot.byEntityId ?? snapshot.byFeatureId)) {
    const row = byId.get(item.entityId);
    if (!row || item.status !== "sovereign" || item.simulationTier !== "background-macro") continue;
    const profile = resolveBackgroundNationProfile(item.entityId);
    item.macroSummary = {
      population: row.population,
      economicSystem: row.economicSystem,
      stability: row.stability,
      tradeExposure: row.tradeExposure,
      lastMacroTickTurn: row.lastMacroTickTurn,
      contributionComputedOnTurn: row.contribution.computedOnTurn,
      provenance: row.dataQuality.provenance,
      ...(profile
        ? {
            flagCode: profile.flagCode,
            capital: profile.capital,
            currencyCode: profile.currencyCode,
          }
        : {}),
    };
  }
  return snapshot;
}
