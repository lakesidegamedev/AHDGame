"use client";

import { useMemo } from "react";
import { RegionalGeoMap, type RegionCell } from "@/components/maps/RegionalGeoMap";
import type { State } from "@/lib/db/types/state";
import { REGION_SHARDS, type RegionShard } from "@/lib/maps/regionManifest";
import { USA_GEO_URL, US_LABEL_OVERRIDES } from "@/lib/maps/usaGeometry";
import { medianVoterLeanLabel } from "@/lib/regionLean/medianVoterLean";
import { compassDistance, type CompassPoint } from "@/lib/registration/alignment";
import { formatPopulation } from "@/lib/utils/formattersCore";

const CLOSE_DISTANCE_THRESHOLD = 1.75;
const CLOSE_TOP_FRACTION = 0.25;

// Map polygon fill hexes required by RegionalGeoMap's SVG fill prop.
const COLOR_DEFAULT = "#27273a";
const COLOR_CLOSE = "#6366f1";
const COLOR_SELECTED = "#4f46e5";
const COLOR_SELECTED_STROKE = "#a5b4fc";

/**
 * Returns IDs of states whose derived electorate lean is close to `position`
 * (distance <= 1.75 or within the closest 25% of states with derived leans).
 */
export function closeStateIds(states: readonly State[], position: CompassPoint): Set<string> {
  const derived: { id: string; distance: number }[] = [];
  for (const state of states) {
    if (state.cachedEconomicLean == null || state.cachedSocialLean == null) continue;
    derived.push({
      id: state._id,
      distance: compassDistance(position, {
        economic: state.cachedEconomicLean,
        social: state.cachedSocialLean,
      }),
    });
  }
  if (derived.length === 0) return new Set();

  derived.sort((a, b) => a.distance - b.distance);
  const topCount = Math.max(1, Math.ceil(derived.length * CLOSE_TOP_FRACTION));
  const cutoff = Math.max(CLOSE_DISTANCE_THRESHOLD, derived[topCount - 1].distance);

  const ids = new Set<string>();
  for (const item of derived) {
    if (item.distance <= cutoff) ids.add(item.id);
  }
  return ids;
}

function findShardForCountry(countryId: string, states: readonly State[]): RegionShard | undefined {
  const countryUpper = countryId.toUpperCase();
  const candidates = REGION_SHARDS.filter((shard) => shard.baseCountryIds.includes(countryUpper));
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  const stateIds = new Set(states.map((s) => s._id));
  let best: RegionShard | undefined;
  let bestOverlap = 0;
  for (const shard of candidates) {
    let overlap = 0;
    for (const code of shard.codes) {
      if (stateIds.has(code)) overlap += 1;
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = shard;
    }
  }
  return best ?? candidates[0];
}

interface HomeStateMapProps {
  countryId: string;
  states: State[];
  value: string;
  onSelect: (stateId: string) => void;
  position: CompassPoint;
  playerCounts: Record<string, number>;
}

/**
 * Interactive regional map for home-region selection. Highlights regions whose
 * median voter sits close to the candidate's compass position without exposing
 * split axis coordinates or partisan lean labels.
 */
export function HomeStateMap({
  countryId,
  states,
  value,
  onSelect,
  position,
  playerCounts,
}: HomeStateMapProps) {
  const shard = useMemo(() => findShardForCountry(countryId, states), [countryId, states]);
  const closeIds = useMemo(() => closeStateIds(states, position), [states, position]);
  const regionCodes = useMemo(() => states.map((s) => s._id), [states]);

  const regionData = useMemo(() => {
    const data: Record<string, RegionCell> = {};
    for (const state of states) {
      const selected = value === state._id;
      const isClose = closeIds.has(state._id);
      const players = playerCounts[state._id] ?? 0;

      const tooltip: string[] = [];
      if (state.cachedEconomicLean != null && state.cachedSocialLean != null) {
        tooltip.push(
          `Median Voter Lean: ${medianVoterLeanLabel(state.cachedEconomicLean, state.cachedSocialLean)}`
        );
      }
      tooltip.push(
        `${formatPopulation(state.population)} pop · ${players} player${players === 1 ? "" : "s"}`
      );
      if (isClose) {
        tooltip.push("Close to your position");
      }

      data[state._id] = {
        color: selected ? COLOR_SELECTED : isClose ? COLOR_CLOSE : COLOR_DEFAULT,
        label: state.name,
        tooltip,
      };
    }
    return data;
  }, [states, value, closeIds, playerCounts]);

  if (!shard || states.length === 0) return null;

  const isUS = countryId.toUpperCase() === "US";
  const width = isUS ? 800 : 480;
  const height = isUS ? 500 : 340;

  return (
    <div className="rounded-xl border border-card-border bg-card-muted/30 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-4 text-body-sm text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-primary/70" />
          Close to your position
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-sm bg-primary" />
          Selected
        </span>
      </div>

      <div className="w-full" style={{ aspectRatio: `${width} / ${height}` }}>
        <RegionalGeoMap
          sourceUrl={isUS ? USA_GEO_URL : shard.url}
          regionCodes={regionCodes}
          regionData={regionData}
          onRegionClick={onSelect}
          highlightedRegions={value ? [value] : undefined}
          highlightColor={COLOR_SELECTED_STROKE}
          labelOverrides={isUS ? US_LABEL_OVERRIDES : undefined}
          projection={isUS ? "geoAlbersUsa" : undefined}
          projectionConfig={isUS ? { scale: 980 } : undefined}
          width={width}
          height={height}
          showLabels
          hideCrowdedLabels
        />
      </div>
    </div>
  );
}
