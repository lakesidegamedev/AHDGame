/**
 * Law families that act directly on game rules as well as on public measures.
 *
 * Each lever is a plain number the turn already uses (freight cost, monopoly
 * charge, army readiness, wage floor, regulatory operating cost, plant CapEx
 * cost, industrial energy cost, labor relations bias, worker demand boost, or
 * sovereign borrowing spread). Strength is measured from the law the world
 * opened with, so a country or state that never changed its law sits at
 * neutral, and every lever walks to its new setting over `LAW_LEVER_PHASE_TURNS`
 * instead of jumping. Pure: plain data in and out.
 */
import { minWageFloorMultiplier } from "@/lib/labour/laborCost";
import { LAW_POSITIONS } from "./familyMetricEffects";

/** One lever setting per country (or state), stored on its budget. */
export interface LawLevers {
  /** Cost multiplier on freight arriving from another country. */
  importFreight: number;
  /** Cost multiplier on freight leaving for another country. */
  exportFreight: number;
  /** Multiplier on the charge companies pay for holding a market. */
  monopolyCharge: number;
  /** Points added to the readiness every formation settles at. */
  readiness: number;
  /** Share of the median wage set as the lowest pay. 0 means no floor. */
  wageFloor: number;
  /** Operating margin points from permitting, licensing, and tort rules (+ lowers business cost). */
  regulatoryCostPp: number;
  /** Multiplier on new plant construction and expansion costs (<1 is cheaper). */
  capexBuildCostMult: number;
  /** Multiplier on industrial energy and utility costs (<1 is cheaper). */
  energyCostMult: number;
  /** Labor-relations bias (-40 right-to-work to +40 collective bargaining). */
  unionLawBias: number;
  /** Household consumer-goods demand propensity shift from wage and relief laws. */
  workerDemandBoost: number;
  /** Basis-point shift on sovereign borrowing rates (<0 lowers borrowing cost). */
  sovereignSpreadBps: number;
}

export type LawLeverId = keyof LawLevers;

/** Turns a full swing from one end of a lever to the other takes: one game half-year. */
export const LAW_LEVER_PHASE_TURNS = 24;

export const NEUTRAL_LAW_LEVERS: Readonly<LawLevers> = {
  importFreight: 1,
  exportFreight: 1,
  monopolyCharge: 1,
  readiness: 0,
  wageFloor: 0,
  regulatoryCostPp: 0,
  capexBuildCostMult: 1,
  energyCostMult: 1,
  unionLawBias: 0,
  workerDemandBoost: 0,
  sovereignSpreadBps: 0,
};

/**
 * No industry pays less than this share of the median, and a country with no
 * floor is not the same as one with a tiny floor. A new floor starts here.
 */
const LOWEST_WAGE_FLOOR = 0.25;

export interface LawLeverRule {
  lever: LawLeverId;
  /** Setting per choice, far left to far right. */
  levels: readonly number[];
  basis: "ratio-to-opening" | "points-from-opening" | "only-when-enacted";
}

/** Primary lever per law family (used by lawEffectProof and picker summaries). */
export const LAW_LEVER_RULES: Readonly<Record<string, LawLeverRule>> = {
  L01: {
    lever: "workerDemandBoost",
    levels: [0.035, 0.02, 0.008, -0.005, -0.015],
    basis: "points-from-opening",
  },
  L03: {
    lever: "capexBuildCostMult",
    levels: [1.05, 1.02, 1, 0.94, 0.88],
    basis: "ratio-to-opening",
  },
  L04: {
    lever: "wageFloor",
    levels: [0.65, 0.58, 0.52, 0.4, 0],
    basis: "only-when-enacted",
  },
  L05: {
    lever: "monopolyCharge",
    levels: [1.5, 1.25, 1, 0.85, 0.7],
    basis: "ratio-to-opening",
  },
  L07: {
    lever: "importFreight",
    levels: [1.2, 1.1, 1, 0.9, 0.8],
    basis: "ratio-to-opening",
  },
  L08: {
    lever: "sovereignSpreadBps",
    levels: [20, 10, 0, -12, -25],
    basis: "points-from-opening",
  },
  L30: {
    lever: "energyCostMult",
    levels: [1.1, 1.05, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L48: {
    lever: "readiness",
    levels: [-6, -3, 0, 3, 6],
    basis: "points-from-opening",
  },
  L54: {
    lever: "exportFreight",
    levels: [0.92, 0.96, 1, 1.04, 1.08],
    basis: "ratio-to-opening",
  },
  L56: {
    lever: "exportFreight",
    levels: [1.1, 1.05, 1, 0.9, 0.8],
    basis: "ratio-to-opening",
  },
  L58: {
    lever: "unionLawBias",
    levels: [35, 18, 0, -18, -35],
    basis: "points-from-opening",
  },
  L59: {
    lever: "capexBuildCostMult",
    levels: [1.12, 1.06, 1, 0.93, 0.86],
    basis: "ratio-to-opening",
  },
  L60: {
    lever: "regulatoryCostPp",
    levels: [-1.2, -0.6, 0, 0.6, 1.2],
    basis: "points-from-opening",
  },
  L61: {
    lever: "regulatoryCostPp",
    levels: [-1.0, -0.5, 0, 0.5, 1.1],
    basis: "points-from-opening",
  },
  L62: {
    lever: "regulatoryCostPp",
    levels: [-0.8, -0.4, 0, 0.4, 0.8],
    basis: "points-from-opening",
  },
  L63: {
    lever: "energyCostMult",
    levels: [1.08, 1.04, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L64: {
    lever: "capexBuildCostMult",
    levels: [1.08, 1.04, 1, 0.95, 0.9],
    basis: "ratio-to-opening",
  },
  L65: {
    lever: "regulatoryCostPp",
    levels: [-0.9, -0.45, 0, 0.45, 0.9],
    basis: "points-from-opening",
  },
  L66: {
    lever: "capexBuildCostMult",
    levels: [1.04, 1.02, 1, 0.96, 0.92],
    basis: "ratio-to-opening",
  },
  L67: {
    lever: "sovereignSpreadBps",
    levels: [18, 9, 0, -10, -20],
    basis: "points-from-opening",
  },
};

/** Additional lever effects from multi-effect families (combined with LAW_LEVER_RULES). */
export const SECONDARY_LAW_LEVER_RULES: Readonly<Record<string, readonly LawLeverRule[]>> = {
  L04: [
    {
      lever: "workerDemandBoost",
      levels: [0.025, 0.015, 0.006, 0, -0.01],
      basis: "points-from-opening",
    },
    {
      lever: "regulatoryCostPp",
      levels: [-0.6, -0.3, 0, 0.3, 0.6],
      basis: "points-from-opening",
    },
  ],
  L59: [
    {
      lever: "regulatoryCostPp",
      levels: [-1.0, -0.5, 0, 0.6, 1.2],
      basis: "points-from-opening",
    },
  ],
};

export const LAW_LEVER_FAMILY_IDS: readonly string[] = Object.keys(LAW_LEVER_RULES);

const LEVER_BOUNDS: Readonly<Record<LawLeverId, readonly [number, number]>> = {
  importFreight: [0.7, 1.4],
  exportFreight: [0.7, 1.4],
  monopolyCharge: [0.5, 2.0],
  readiness: [-12, 12],
  wageFloor: [0, 0.85],
  regulatoryCostPp: [-2.5, 2.5],
  capexBuildCostMult: [0.82, 1.18],
  energyCostMult: [0.88, 1.15],
  unionLawBias: [-40, 40],
  workerDemandBoost: [-0.04, 0.06],
  sovereignSpreadBps: [-40, 40],
};

const LEVER_SPAN: Readonly<Record<LawLeverId, number>> = {
  importFreight: 0.4,
  exportFreight: 0.3,
  monopolyCharge: 0.8,
  readiness: 12,
  wageFloor: 0.65,
  regulatoryCostPp: 5.0,
  capexBuildCostMult: 0.36,
  energyCostMult: 0.27,
  unionLawBias: 80,
  workerDemandBoost: 0.1,
  sovereignSpreadBps: 80,
};

const clampLever = (lever: LawLeverId, value: number): number => {
  const [min, max] = LEVER_BOUNDS[lever];
  return Math.max(min, Math.min(max, value));
};

const levelAt = (rule: LawLeverRule, choice: string | undefined): number | undefined =>
  rule.levels[(LAW_POSITIONS as readonly string[]).indexOf(choice ?? "")];

function applyRule(
  targets: LawLevers,
  rule: LawLeverRule,
  enactedChoice: string | undefined,
  openingChoice: string | undefined
): void {
  const now = levelAt(rule, enactedChoice);
  if (now === undefined) return;
  if (rule.basis === "only-when-enacted") {
    targets[rule.lever] = Math.max(targets[rule.lever], now);
    return;
  }
  const opening = levelAt(rule, openingChoice ?? "center");
  if (opening === undefined) return;
  if (rule.basis === "ratio-to-opening") {
    targets[rule.lever] = targets[rule.lever] * (now / opening);
  } else {
    targets[rule.lever] = targets[rule.lever] + (now - opening);
  }
}

/** Where each lever settles. `enacted` holds only families with a law passed in this world. */
export function lawLeverTargets(input: {
  enacted: Readonly<Record<string, string | undefined>>;
  opening: Readonly<Record<string, string | undefined>>;
}): LawLevers {
  const targets: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  for (const [familyId, rule] of Object.entries(LAW_LEVER_RULES)) {
    applyRule(targets, rule, input.enacted[familyId], input.opening[familyId]);
    for (const extra of SECONDARY_LAW_LEVER_RULES[familyId] ?? []) {
      applyRule(targets, extra, input.enacted[familyId], input.opening[familyId]);
    }
  }
  // Clamp once after accumulating all families so combination is order-independent.
  for (const lever of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    targets[lever] = clampLever(lever, targets[lever]);
  }
  return targets;
}

/** One turn's walk toward the targets. */
export function stepLawLevers(current: Partial<LawLevers>, targets: LawLevers): LawLevers {
  const next = { ...NEUTRAL_LAW_LEVERS };
  for (const lever of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    const target = targets[lever];
    const stored = current[lever];
    let from = stored !== undefined && Number.isFinite(stored) ? stored : NEUTRAL_LAW_LEVERS[lever];
    if (lever === "wageFloor" && from === 0 && target > 0)
      from = Math.min(target, LOWEST_WAGE_FLOOR);
    const step = LEVER_SPAN[lever] / LAW_LEVER_PHASE_TURNS;
    const moved = from + Math.max(-step, Math.min(step, target - from));
    next[lever] = Math.abs(target - moved) < 1e-9 ? target : Number(moved.toFixed(6));
    if (lever === "wageFloor" && target === 0 && next[lever] < LOWEST_WAGE_FLOOR) next[lever] = 0;
  }
  return next;
}

/** A stored lever, or its neutral setting when the country has none. */
export function lawLever(levers: Partial<LawLevers> | null | undefined, lever: LawLeverId): number {
  const value = levers?.[lever];
  return value !== undefined && Number.isFinite(value) ? value : NEUTRAL_LAW_LEVERS[lever];
}

/** Freight cost multiplier on a route, from the customs and export laws at its two ends. */
export function crossBorderFreightCost(
  leversByCountry: ReadonlyMap<string, Partial<LawLevers>> | undefined,
  origin: string | undefined,
  destination: string | undefined
): number {
  if (!origin || !destination || origin === destination) return 1;
  return (
    lawLever(leversByCountry?.get(origin), "exportFreight") *
    lawLever(leversByCountry?.get(destination), "importFreight")
  );
}

/** Diplomacy and foreign aid: a spending choice that is meant to have no measured effect. */
const FOREIGN_SERVICE_FAMILY = "L54";

const LOWEST_PAID_SECTORS = ["agriculture", "retail"];

const comparedWithNow = (ratio: number): string => {
  const change = Math.round((ratio - 1) * 100);
  if (change === 0) return "same as now.";
  return `${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than now, within ${LAW_LEVER_PHASE_TURNS} turns.`;
};

function formatRuleNote(rule: LawLeverRule, choice: string, currentChoice: string): string | null {
  const proposed = levelAt(rule, choice);
  if (proposed === undefined) return null;
  const current = levelAt(rule, currentChoice);
  const ratio = proposed / (current ?? 1);
  const delta = proposed - (current ?? 0);
  switch (rule.lever) {
    case "wageFloor":
      if (proposed === 0) return "No statutory wage floor.";
      return LOWEST_PAID_SECTORS.some((sector) => minWageFloorMultiplier(sector, proposed) > 1)
        ? `Wage floor at ${Math.round(proposed * 100)}% of median pay. Low-wage businesses raise worker pay and household spending climbs.`
        : `Wage floor at ${Math.round(proposed * 100)}% of median pay, which every industry already pays.`;
    case "monopolyCharge":
      return `Monopoly charge on dominant companies: ${comparedWithNow(ratio)}`;
    case "importFreight":
      return `Shipping cost on imports: ${comparedWithNow(ratio)}`;
    case "exportFreight":
      return `Shipping cost on exports: ${comparedWithNow(ratio)}`;
    case "readiness": {
      if (delta === 0) return "Army readiness settles where it does now.";
      return `Army readiness settles ${Math.abs(delta)} points ${delta > 0 ? "higher" : "lower"} than now, within ${LAW_LEVER_PHASE_TURNS} turns.`;
    }
    case "regulatoryCostPp": {
      if (Math.abs(delta) < 0.05) return "Business operating compliance cost: same as now.";
      const pts = Math.abs(delta).toFixed(1);
      return delta > 0
        ? `Business operating margins improve by +${pts} percentage points through lower compliance costs.`
        : `Business operating margins tighten by -${pts} percentage points from stricter compliance standards.`;
    }
    case "capexBuildCostMult":
      return `New plant build and expansion costs: ${comparedWithNow(ratio)}`;
    case "energyCostMult":
      return `Industrial energy and utility costs: ${comparedWithNow(ratio)}`;
    case "unionLawBias": {
      if (Math.abs(delta) < 1) return "Labor and union balance: same as now.";
      return delta > 0
        ? `Strengthens collective bargaining and union organizing (+${Math.round(delta)} bias).`
        : `Expands flexible right-to-work hiring and eases union friction (${Math.round(delta)} bias).`;
    }
    case "workerDemandBoost": {
      const pct = Math.round(delta * 1000) / 10;
      if (Math.abs(pct) < 0.1) return "Household consumer demand shift: same as now.";
      return pct > 0
        ? `Boosts working-household goods spending by about +${pct}% as relief reaches lower-income buyers.`
        : `Trims direct household goods spending boost by ${pct}% in favor of lower public outlays.`;
    }
    case "sovereignSpreadBps": {
      const bps = Math.round(delta);
      if (bps === 0) return "Government borrowing rate spread: same as now.";
      return bps < 0
        ? `Lowers sovereign bond borrowing rates by ${Math.abs(bps)} basis points via stronger fiscal credibility.`
        : `Adds ${bps} basis points to sovereign bond borrowing rates from looser fiscal rules.`;
    }
  }
}

/** Plain sentence for the law picker, compared with the law in force. Null when there is nothing to add. */
export function lawLeverNote(
  familyId: string,
  choice: string,
  currentChoice: string
): string | null {
  if (familyId === FOREIGN_SERVICE_FAMILY)
    return "Sets how much the foreign service gets. It does not move any national measure.";
  const rule = LAW_LEVER_RULES[familyId];
  if (!rule) return null;
  return formatRuleNote(rule, choice, currentChoice);
}

/** Every mechanical lever note for a family option (primary + secondary effects). */
export function lawLeverNotes(familyId: string, choice: string, currentChoice: string): string[] {
  if (familyId === FOREIGN_SERVICE_FAMILY) {
    return ["Sets how much the foreign service gets. It does not move any national measure."];
  }
  const primary = LAW_LEVER_RULES[familyId];
  if (!primary) return [];
  const rules = [primary, ...(SECONDARY_LAW_LEVER_RULES[familyId] ?? [])];
  return rules
    .map((rule) => formatRuleNote(rule, choice, currentChoice))
    .filter((note): note is string => Boolean(note));
}
