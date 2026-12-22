import type {
  MomentumMapParty,
  MomentumMapRace,
  MomentumMapResponse,
  MomentumMapTypeOption,
} from "@/lib/map/momentumService";
import {
  computeMapMomentumScale,
  formatSignedMomentum,
  formatSupportScore,
  orderMomentumBars,
  type RegionMomentumBars,
} from "@/lib/maps/momentumBars";

export type MomentumStageFilter = "all" | "general" | "primary" | "upcoming";

export interface MomentumFilterState {
  electionType: string;
  stage: MomentumStageFilter;
  partyId: string;
}

export interface MomentumRegionCell {
  color: string;
  label: string;
  tooltip: string[];
  peakAbsMomentum: number;
}

export interface MomentumDerivedView {
  raceTypes: MomentumMapTypeOption[];
  availableStages: MomentumStageFilter[];
  availableParties: MomentumMapParty[];
  resolvedFilter: MomentumFilterState;
  barData: Record<string, RegionMomentumBars>;
  nationalRaces: MomentumMapRace[];
  scaleMax: number;
  regionCells: Record<string, MomentumRegionCell>;
  legendParties: MomentumMapParty[];
}

export const MOMENTUM_ACTIVE_REGION_FILL = "#293548";
export const MOMENTUM_EMPTY_REGION_FILL = "#1e293b";

const STAGE_ORDER: MomentumStageFilter[] = ["all", "general", "primary", "upcoming"];

function mergeRegionRaces(regionRaces: MomentumMapRace[], isPrimary: boolean): MomentumMapRace {
  const first = regionRaces[0];
  if (regionRaces.length === 1) return first;
  const combinedBars = orderMomentumBars(
    regionRaces.flatMap((r) => r.bars),
    { isPrimary }
  );
  return {
    ...first,
    bars: combinedBars,
  };
}

function buildTooltipLines(race: MomentumMapRace): string[] {
  const lines = [
    race.raceLabel,
    `Stage: ${race.stage.charAt(0).toUpperCase()}${race.stage.slice(1)}`,
  ];
  for (const bar of race.bars) {
    const abbrPart = bar.partyAbbr ? ` (${bar.partyAbbr})` : "";
    lines.push(
      `${bar.name}${abbrPart}: ${formatSignedMomentum(bar.momentum)} (Support ${formatSupportScore(bar.support)})`
    );
  }
  return lines;
}

function buildRegionSummaryLabel(race: MomentumMapRace): string {
  const sorted = [...race.bars].sort((a, b) => b.momentum - a.momentum);
  const top = sorted[0];
  if (!top) return race.regionLabel;
  return `${top.name} ${formatSignedMomentum(top.momentum)}`;
}

export function deriveMomentumMapView(
  response: MomentumMapResponse | null,
  filter: MomentumFilterState,
  regionIds: ReadonlyArray<{ id: string; name: string }>,
  emptyMessage = "No active races"
): MomentumDerivedView {
  const emptyCells: Record<string, MomentumRegionCell> = {};
  for (const region of regionIds) {
    emptyCells[region.id] = {
      color: MOMENTUM_EMPTY_REGION_FILL,
      label: emptyMessage,
      tooltip: [region.name, emptyMessage],
      peakAbsMomentum: 0,
    };
  }

  if (!response || response.races.length === 0) {
    return {
      raceTypes: [],
      availableStages: ["all"],
      availableParties: [],
      resolvedFilter: { electionType: "", stage: "all", partyId: "" },
      barData: {},
      nationalRaces: [],
      scaleMax: 15,
      regionCells: emptyCells,
      legendParties: [],
    };
  }

  const raceTypes = response.types;
  const electionType = raceTypes.some((t) => t.type === filter.electionType)
    ? filter.electionType
    : (raceTypes[0]?.type ?? "");

  const typeRaces = response.races.filter((r) => r.electionType === electionType);
  const presentStages = new Set<MomentumStageFilter>(typeRaces.map((r) => r.stage));
  const availableStages: MomentumStageFilter[] = STAGE_ORDER.filter(
    (s) => s === "all" || presentStages.has(s)
  );
  const stage: MomentumStageFilter = availableStages.includes(filter.stage) ? filter.stage : "all";

  const stageRaces = stage === "all" ? typeRaces : typeRaces.filter((r) => r.stage === stage);

  const primaryPartyIds = new Set<string>();
  for (const r of stageRaces) {
    if (r.isPrimary && r.primaryPartyId) primaryPartyIds.add(r.primaryPartyId);
  }
  const availableParties = response.parties.filter((p) => primaryPartyIds.has(p.id));
  const hasPrimary =
    stage === "primary" ||
    (!stageRaces.some((r) => r.stage === "general") && availableParties.length > 0);
  const partyId =
    hasPrimary && availableParties.some((p) => p.id === filter.partyId) ? filter.partyId : "";

  const filteredRaces = partyId
    ? stageRaces.filter((r) => !r.isPrimary || r.primaryPartyId === partyId)
    : stageRaces;

  const groupedByRegion = new Map<string, MomentumMapRace[]>();
  const nationalRaces: MomentumMapRace[] = [];

  for (const race of filteredRaces) {
    if (race.bars.length === 0) continue;
    if (race.isNational) {
      nationalRaces.push(race);
      continue;
    }
    const list = groupedByRegion.get(race.regionId) ?? [];
    list.push(race);
    groupedByRegion.set(race.regionId, list);
  }

  const barData: Record<string, RegionMomentumBars> = {};
  const regionCells: Record<string, MomentumRegionCell> = { ...emptyCells };
  const legendPartyMap = new Map<string, MomentumMapParty>();

  for (const [regionId, regionRaces] of groupedByRegion) {
    // Prefer active general or primary ahead of upcoming if stage is "all".
    const activeRaces = regionRaces.filter((r) => r.stage !== "upcoming");
    const chosen = activeRaces.length > 0 ? activeRaces : regionRaces;
    const preferPrimary = chosen.every((r) => r.isPrimary);
    const merged = mergeRegionRaces(chosen, preferPrimary);
    if (merged.bars.length === 0) continue;

    barData[regionId] = {
      regionId,
      regionLabel: merged.regionLabel,
      raceId: merged.electionId,
      raceLabel: merged.raceLabel,
      electionType: merged.electionType,
      stage: merged.stage,
      isPrimary: merged.isPrimary,
      isNational: false,
      bars: merged.bars,
    };

    const peakAbsMomentum = merged.bars.reduce((max, b) => Math.max(max, Math.abs(b.momentum)), 0);

    const best = [...merged.bars].sort((a, b) => b.momentum - a.momentum)[0];
    regionCells[regionId] = {
      color: best ? best.color : MOMENTUM_ACTIVE_REGION_FILL,
      label: buildRegionSummaryLabel(merged),
      tooltip: buildTooltipLines(merged),
      peakAbsMomentum,
    };

    for (const bar of merged.bars) {
      if (!legendPartyMap.has(bar.partyId)) {
        const party = response.parties.find((p) => p.id === bar.partyId);
        legendPartyMap.set(
          bar.partyId,
          party ?? {
            id: bar.partyId,
            name: bar.partyAbbr || bar.partyId,
            abbr: bar.partyAbbr,
            color: bar.color,
          }
        );
      }
    }
  }

  for (const natRace of nationalRaces) {
    for (const bar of natRace.bars) {
      if (!legendPartyMap.has(bar.partyId)) {
        const party = response.parties.find((p) => p.id === bar.partyId);
        legendPartyMap.set(
          bar.partyId,
          party ?? {
            id: bar.partyId,
            name: bar.partyAbbr || bar.partyId,
            abbr: bar.partyAbbr,
            color: bar.color,
          }
        );
      }
    }
  }

  const allScaledRegions: RegionMomentumBars[] = [
    ...Object.values(barData),
    ...nationalRaces.map((r) => ({
      regionId: r.regionId,
      regionLabel: r.regionLabel,
      raceId: r.electionId,
      raceLabel: r.raceLabel,
      electionType: r.electionType,
      stage: r.stage,
      isPrimary: r.isPrimary,
      isNational: true,
      bars: r.bars,
    })),
  ];

  const scaleMax = computeMapMomentumScale(allScaledRegions);

  return {
    raceTypes,
    availableStages,
    availableParties,
    resolvedFilter: { electionType, stage, partyId },
    barData,
    nationalRaces,
    scaleMax,
    regionCells,
    legendParties: [...legendPartyMap.values()],
  };
}

function shortRegionCode(regionId: string): string {
  const sep = regionId.indexOf("_");
  return sep >= 0 && sep < regionId.length - 1 ? regionId.slice(sep + 1) : regionId;
}

/** Build flat background fills and compact SVG codes for map polygons in momentum mode. */
export function toMomentumPolygonData(
  cells: Record<string, MomentumRegionCell>,
  activeRegions: Record<string, RegionMomentumBars>
): Record<string, { color: string; label: string; tooltip: string[] }> {
  const out: Record<string, { color: string; label: string; tooltip: string[] }> = {};
  for (const [regionId, cell] of Object.entries(cells)) {
    const hasBars = !!activeRegions[regionId]?.bars.length;
    out[regionId] = {
      color: hasBars ? MOMENTUM_ACTIVE_REGION_FILL : MOMENTUM_EMPTY_REGION_FILL,
      label: shortRegionCode(regionId),
      tooltip: cell.tooltip,
    };
  }
  return out;
}

/** Numeric peak |momentum| per region for side-panel ranking charts. */
export function momentumRankingValues(
  cells: Record<string, MomentumRegionCell>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [regionId, cell] of Object.entries(cells)) {
    if (cell.peakAbsMomentum > 0) {
      out[regionId] = cell.peakAbsMomentum;
    }
  }
  return out;
}
