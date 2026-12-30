import type { Side } from "../occupation";

export const MAX_THEATER_FRONTS = 5;
export const MAX_REGIONS_PER_FRONT = 5;

export type FrontGeneralOrder = "spearhead" | "hold_fortify" | "pin_flank" | "rear_garrison";

export type StrategicMissionKind =
  "standard" | "bomb_defense" | "bomb_energy" | "naval_interdict" | "amphibious";

export interface StrategicMission {
  kind: StrategicMissionKind;
  targetStateId?: string;
}

export interface TheaterFront {
  id: string;
  name: string;
  regionIds: string[];
  terrain: string;
  weight: number;
  /** Signed [-100, +100] on signed_100 wars, or [0, 100] on legacy wars. */
  control: number;
  assignedGeneralIds?: Partial<Record<Side, string[]>>;
  frontOrders?: Partial<Record<Side, Record<string, FrontGeneralOrder>>>;
}

export interface FrontOrderModifier {
  label: string;
  attackMult: number;
  defenseMult: number;
  advanceMult: number;
  readinessDropMult: number;
  resistanceSuppressMult: number;
  supplyMult: number;
}

export const FRONT_ORDER_TABLE: Record<FrontGeneralOrder, FrontOrderModifier> = {
  spearhead: {
    label: "Spearhead Attack",
    attackMult: 1.1,
    defenseMult: 0.92,
    advanceMult: 1.15,
    readinessDropMult: 1.15,
    resistanceSuppressMult: 0.85,
    supplyMult: 0.95,
  },
  hold_fortify: {
    label: "Hold / Fortify",
    attackMult: 0.88,
    defenseMult: 1.14,
    advanceMult: 0.8,
    readinessDropMult: 0.88,
    resistanceSuppressMult: 1.05,
    supplyMult: 1.08,
  },
  pin_flank: {
    label: "Pin / Flank",
    attackMult: 1.06,
    defenseMult: 1.02,
    advanceMult: 1.0,
    readinessDropMult: 0.95,
    resistanceSuppressMult: 1.0,
    supplyMult: 1.0,
  },
  rear_garrison: {
    label: "Rear Garrison",
    attackMult: 0.85,
    defenseMult: 1.04,
    advanceMult: 0.75,
    readinessDropMult: 0.85,
    resistanceSuppressMult: 1.5,
    supplyMult: 1.1,
  },
};

const NEUTRAL_ORDER_MOD: FrontOrderModifier = {
  label: "Standard",
  attackMult: 1,
  defenseMult: 1,
  advanceMult: 1,
  readinessDropMult: 1,
  resistanceSuppressMult: 1,
  supplyMult: 1,
};

export function isFrontGeneralOrder(value: unknown): value is FrontGeneralOrder {
  return (
    value === "spearhead" ||
    value === "hold_fortify" ||
    value === "pin_flank" ||
    value === "rear_garrison"
  );
}

export function isStrategicMissionKind(value: unknown): value is StrategicMissionKind {
  return (
    value === "standard" ||
    value === "bomb_defense" ||
    value === "bomb_energy" ||
    value === "naval_interdict" ||
    value === "amphibious"
  );
}

export function frontOrderModifiers(order?: FrontGeneralOrder): FrontOrderModifier {
  return order ? FRONT_ORDER_TABLE[order] : NEUTRAL_ORDER_MOD;
}

/** Combine orders held by generals on one side at one front using bounded mean. */
export function resolveSideFrontOrderModifier(
  ordersByGeneral: Record<string, FrontGeneralOrder> | undefined
): FrontOrderModifier {
  const values = ordersByGeneral ? Object.values(ordersByGeneral) : [];
  if (values.length === 0) return NEUTRAL_ORDER_MOD;
  const n = values.length;
  let attack = 0;
  let defense = 0;
  let advance = 0;
  let readiness = 0;
  let suppress = 0;
  let supply = 0;
  for (const order of values) {
    const m = FRONT_ORDER_TABLE[order];
    attack += m.attackMult;
    defense += m.defenseMult;
    advance += m.advanceMult;
    readiness += m.readinessDropMult;
    suppress += m.resistanceSuppressMult;
    supply += m.supplyMult;
  }
  return {
    label: values.length === 1 ? FRONT_ORDER_TABLE[values[0]].label : "Mixed Orders",
    attackMult: Math.round((attack / n) * 1000) / 1000,
    defenseMult: Math.round((defense / n) * 1000) / 1000,
    advanceMult: Math.round((advance / n) * 1000) / 1000,
    readinessDropMult: Math.round((readiness / n) * 1000) / 1000,
    resistanceSuppressMult: Math.round((suppress / n) * 1000) / 1000,
    supplyMult: Math.round((supply / n) * 1000) / 1000,
  };
}

export function validateTheaterFronts(
  fronts: readonly TheaterFront[],
  allowedRegionIds?: ReadonlySet<string>
): { ok: true; normalized: TheaterFront[] } | { ok: false; error: string } {
  if (fronts.length < 1 || fronts.length > MAX_THEATER_FRONTS) {
    return { ok: false, error: `A conflict supports 1 to ${MAX_THEATER_FRONTS} fronts.` };
  }
  const seenIds = new Set<string>();
  const seenRegions = new Set<string>();
  let totalWeight = 0;
  for (const f of fronts) {
    const id = f.id.trim();
    if (!id || seenIds.has(id)) return { ok: false, error: "Each front must have a unique id." };
    seenIds.add(id);
    if (!f.name.trim()) return { ok: false, error: "Each front must have a name." };
    if (f.regionIds.length < 1 || f.regionIds.length > MAX_REGIONS_PER_FRONT) {
      return { ok: false, error: `Each front must cover 1 to ${MAX_REGIONS_PER_FRONT} regions.` };
    }
    for (const rid of f.regionIds) {
      const key = rid.toUpperCase();
      if (seenRegions.has(key)) {
        return { ok: false, error: `Region ${key} cannot belong to more than one front.` };
      }
      if (allowedRegionIds && allowedRegionIds.size > 0 && !allowedRegionIds.has(key)) {
        return { ok: false, error: `Region ${key} is not valid for this conflict.` };
      }
      seenRegions.add(key);
    }
    if (!Number.isFinite(f.weight) || f.weight <= 0) {
      return { ok: false, error: "Each front weight must be a positive number." };
    }
    totalWeight += f.weight;
  }
  if (totalWeight <= 0) return { ok: false, error: "Total front weight must be positive." };

  const normalized: TheaterFront[] = fronts.map((f) => ({
    ...f,
    id: f.id.trim(),
    name: f.name.trim(),
    regionIds: f.regionIds.map((r) => r.toUpperCase()),
    weight: Math.round((f.weight / totalWeight) * 10000) / 10000,
    control: Number.isFinite(f.control) ? f.control : 0,
  }));
  return { ok: true, normalized };
}

/** Give a general one order at one front, clearing any order they held elsewhere in the war. */
export function assignGeneralToFront(
  fronts: readonly TheaterFront[],
  args: { side: Side; frontId: string; generalId: string; order: FrontGeneralOrder }
): TheaterFront[] {
  return fronts.map((front) => {
    const ids = (front.assignedGeneralIds?.[args.side] ?? []).filter((id) => id !== args.generalId);
    const orders = { ...(front.frontOrders?.[args.side] ?? {}) };
    delete orders[args.generalId];
    if (front.id === args.frontId) {
      ids.push(args.generalId);
      orders[args.generalId] = args.order;
    }
    return {
      ...front,
      assignedGeneralIds: { ...front.assignedGeneralIds, [args.side]: ids },
      frontOrders: { ...front.frontOrders, [args.side]: orders },
    };
  });
}

/** Split a war's regions into up to `count` contiguous-by-listing fronts of similar size. */
export function suggestFronts(
  regions: readonly { id: string; name: string }[],
  count: number
): { id: string; name: string; regionIds: string[] }[] {
  if (regions.length === 0) return [];
  const pool = regions.slice(0, MAX_THEATER_FRONTS * MAX_REGIONS_PER_FRONT);
  const needed = Math.ceil(pool.length / MAX_REGIONS_PER_FRONT);
  const n = Math.min(pool.length, MAX_THEATER_FRONTS, Math.max(1, needed, Math.trunc(count)));
  return Array.from({ length: n }, (_, i) => {
    const slice = pool.slice(
      Math.floor((i * pool.length) / n),
      Math.floor(((i + 1) * pool.length) / n)
    );
    return {
      id: `front_${i + 1}`,
      name: slice.length === 1 ? slice[0].name : `${slice[0].name} front`,
      regionIds: slice.map((region) => region.id),
    };
  });
}

/**
 * An offensive that names no front (an ally's standing order, or a government
 * run by the game) pushes the whole line, so every front moves by the same step.
 */
export function shiftAllFronts(
  fronts: readonly TheaterFront[],
  delta: number,
  signed: boolean
): TheaterFront[] {
  const floor = signed ? -100 : 0;
  return fronts.map((front) => ({
    ...front,
    control: Math.max(floor, Math.min(100, front.control + delta)),
  }));
}

/** Conflict-wide control equals the normalized weighted mean of front controls. */
export function weightedConflictControl(
  fronts: readonly Pick<TheaterFront, "control" | "weight">[]
): number {
  let wSum = 0;
  let cSum = 0;
  for (const f of fronts) {
    if (!Number.isFinite(f.weight) || f.weight <= 0 || !Number.isFinite(f.control)) continue;
    wSum += f.weight;
    cSum += f.control * f.weight;
  }
  if (wSum <= 0) return 0;
  return Math.round((cSum / wSum) * 100) / 100;
}

export interface StrategicMissionOutcome {
  applied: boolean;
  kind: StrategicMissionKind;
  targetStateId?: string;
  capacityPenaltyPct: number;
  interdictionBoostPct: number;
  durationTurns: number;
  summary: string;
}

/**
 * Resolve air/bomber/naval strategic mission bonus after a won engagement.
 * Never deletes player plants permanently: applies a bounded temporary output or
 * interdiction penalty.
 */
export function resolveStrategicMissionEffect(args: {
  mission: StrategicMission | undefined;
  win: boolean;
  margin: number;
  hasAirOrMissilePower: boolean;
  hasNavalPower: boolean;
}): StrategicMissionOutcome {
  const mission = args.mission;
  if (!mission || mission.kind === "standard" || !args.win) {
    return {
      applied: false,
      kind: mission?.kind ?? "standard",
      capacityPenaltyPct: 0,
      interdictionBoostPct: 0,
      durationTurns: 0,
      summary: "",
    };
  }
  const scale = Math.max(0.4, Math.min(1, Math.abs(args.margin) / 45));
  if (mission.kind === "bomb_defense" || mission.kind === "bomb_energy") {
    if (!args.hasAirOrMissilePower) {
      return {
        applied: false,
        kind: mission.kind,
        targetStateId: mission.targetStateId,
        capacityPenaltyPct: 0,
        interdictionBoostPct: 0,
        durationTurns: 0,
        summary: "No eligible air or missile wing available for strategic strike.",
      };
    }
    const penalty = Math.round(Math.min(0.15, 0.06 + 0.09 * scale) * 1000) / 1000;
    const label = mission.kind === "bomb_defense" ? "defense industry" : "energy infrastructure";
    return {
      applied: true,
      kind: mission.kind,
      targetStateId: mission.targetStateId,
      capacityPenaltyPct: penalty,
      interdictionBoostPct: 0,
      durationTurns: 12,
      summary: `Strategic strike degraded ${label} output by ${(penalty * 100).toFixed(1)}% for 12 turns.`,
    };
  }
  if (mission.kind === "naval_interdict") {
    if (!args.hasNavalPower) {
      return {
        applied: false,
        kind: mission.kind,
        capacityPenaltyPct: 0,
        interdictionBoostPct: 0,
        durationTurns: 0,
        summary: "No eligible naval task force available for interdiction.",
      };
    }
    const boost = Math.round(Math.min(0.15, 0.05 + 0.1 * scale) * 1000) / 1000;
    return {
      applied: true,
      kind: mission.kind,
      capacityPenaltyPct: 0,
      interdictionBoostPct: boost,
      durationTurns: 6,
      summary: `Naval interdiction cut enemy supply lanes by ${(boost * 100).toFixed(1)}% for 6 turns.`,
    };
  }
  return {
    applied: true,
    kind: "amphibious",
    targetStateId: mission.targetStateId,
    capacityPenaltyPct: 0,
    interdictionBoostPct: 0,
    durationTurns: 4,
    summary: "Amphibious lodgement secured a coastal beachhead.",
  };
}
