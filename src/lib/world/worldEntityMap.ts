import { WORLD_COUNTRY_ISO_TO_ID } from "@/lib/worldCountryRegistry";
import { RP_PRESET_ID, isRpDemotedCountry, isRpMode, type RegionMode } from "./rp/rpModeManifest";
import {
  getWorldEntityPresetManifest,
  type WorldEntityManifestEntry,
  type WorldEntityStatus,
  type WorldSimulationTier,
} from "./worldEntityManifest";

export interface BackgroundMacroSummary {
  population: number;
  economicSystem: "market" | "planned";
  stability: number;
  tradeExposure: number;
  lastMacroTickTurn: number | null;
  contributionComputedOnTurn: number;
  provenance: "authored-1953" | "sourced-scale" | "estimated-background";
  flagCode?: string;
  capital?: string;
  currencyCode?: string;
}

export interface WorldEntityMapItem {
  entityId: string;
  countryId?: string;
  displayName: string;
  status: WorldEntityStatus;
  parentEntityId?: string;
  simulationTier: WorldSimulationTier;
  autonomousReady: boolean;
  playerReady: boolean;
  macroSummary?: BackgroundMacroSummary;
}

export interface WorldEntityMapSnapshot {
  presetId: string;
  byFeatureId: Record<string, WorldEntityMapItem>;
  /** Includes entities without map geometry so the inspection picker can reach them. */
  byEntityId?: Record<string, WorldEntityMapItem>;
  unmappedEntityIds: string[];
}

/**
 * Preset-aware map/read model for the world page.
 *
 * The current Natural Earth geometry is modern, so historical countries that
 * have no single modern feature remain explicit in `unmappedEntityIds` rather
 * than disappearing silently. Historical geometry can later attach additional
 * feature IDs without changing the world-entity domain.
 *
 * Tier-3 rows may declare `mapFeatureIds` as modern proxies.
 */
export function getWorldEntityMapSnapshot(
  presetId: string,
  runtimeEntries?: readonly WorldEntityManifestEntry[]
): WorldEntityMapSnapshot {
  const entries = runtimeEntries ?? getWorldEntityPresetManifest(presetId).entries;
  const featureIdsByCountry = new Map<string, string[]>();
  for (const [featureId, countryId] of Object.entries(WORLD_COUNTRY_ISO_TO_ID)) {
    const featureIds = featureIdsByCountry.get(countryId) ?? [];
    featureIds.push(featureId);
    featureIdsByCountry.set(countryId, featureIds);
  }

  const byFeatureId: Record<string, WorldEntityMapItem> = {};
  const byEntityId: Record<string, WorldEntityMapItem> = {};
  const unmappedEntityIds: string[] = [];

  for (const entry of entries) {
    const fromCountry = entry.countryId ? (featureIdsByCountry.get(entry.countryId) ?? []) : [];
    const featureIds =
      entry.mapFeatureIds && entry.mapFeatureIds.length > 0 ? entry.mapFeatureIds : fromCountry;
    const item: WorldEntityMapItem = {
      entityId: entry.entityId,
      countryId: entry.countryId,
      displayName: entry.displayName,
      status: entry.status,
      parentEntityId: entry.parentEntityId,
      simulationTier: entry.simulationTier,
      autonomousReady: entry.readiness.autonomous === "ready",
      playerReady: entry.readiness.player === "ready",
    };
    byEntityId[entry.entityId] = item;
    if (featureIds.length === 0) {
      unmappedEntityIds.push(entry.entityId);
      continue;
    }
    for (const featureId of featureIds) {
      // A settled sovereign replaces a dependent or emergent grouping on its
      // modern feature. Other overlaps retain first-writer ownership.
      if (
        !byFeatureId[featureId] ||
        (byFeatureId[featureId].status !== "sovereign" && item.status === "sovereign")
      )
        byFeatureId[featureId] = item;
    }
  }

  return {
    presetId,
    byFeatureId,
    byEntityId,
    unmappedEntityIds: unmappedEntityIds.sort(),
  };
}

export { backgroundMacroFeatureIds } from "./worldEntityMapInspection";

const backgroundMacroByPreset = new Map<string, readonly string[]>();

/**
 * Map features a preset simulates as background macro aggregates, read from
 * the manifest alone: no seeded summaries needed, so the landing page can ask
 * before a world exists. These are the roughly 150 nations the 1991 preset
 * runs as macro economies, which the landing globe paints apart from land
 * nothing simulates. An unknown preset has none rather than borrowing another
 * era's roster.
 */
export function backgroundMacroFeatureIdsForPreset(
  presetId: string,
  regionMode?: RegionMode
): readonly string[] {
  const rpActive = isRpMode(regionMode) && presetId === RP_PRESET_ID;
  const cacheKey = rpActive ? `${presetId}:rp` : presetId;
  const cached = backgroundMacroByPreset.get(cacheKey);
  if (cached) return cached;
  let ids: readonly string[] = [];
  try {
    ids = Object.entries(getWorldEntityMapSnapshot(presetId).byFeatureId)
      .filter(
        ([, item]) =>
          item.simulationTier === "background-macro" ||
          (rpActive && isRpDemotedCountry(item.entityId))
      )
      .map(([featureId]) => featureId)
      .sort();
  } catch {
    ids = [];
  }
  backgroundMacroByPreset.set(cacheKey, ids);
  return ids;
}
