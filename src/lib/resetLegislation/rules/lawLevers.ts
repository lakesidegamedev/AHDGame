/**
 * Law families that act on a game rule as well as on public conditions.
 *
 * Each lever is a plain number the turn already uses (a freight cost, the
 * monopoly charge, the readiness an army settles at, a wage floor). Strength is
 * measured from the law the world opened with, so a country that never changed
 * its law sits at neutral, and a lever walks to its new setting over
 * `LAW_LEVER_PHASE_TURNS` instead of jumping. Pure: plain data in and out.
 */
import { minWageFloorMultiplier } from "@/lib/labour/laborCost";
import { LAW_POSITIONS } from "./familyMetricEffects";

/** One lever setting per country, stored on its national budget. */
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
  /** Percentage points added to new sovereign bond coupon yields. */
  bondSpreadPp: number;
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
  bondSpreadPp: 0,
};

/**
 * No industry pays less than this share of the median, and a country with no
 * floor is not the same as one with a tiny floor. A new floor starts here.
 */
const LOWEST_WAGE_FLOOR = 0.25;

interface LawLeverRule {
  lever: LawLeverId;
  /** Setting per choice, far left to far right. */
  levels: readonly number[];
  basis: "ratio-to-opening" | "points-from-opening" | "only-when-enacted";
}

export const LAW_LEVER_RULES: Readonly<Record<string, LawLeverRule>> = {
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
    lever: "bondSpreadPp",
    levels: [0.4, 0.2, 0, -0.2, -0.4],
    basis: "points-from-opening",
  },
  L48: {
    lever: "readiness",
    levels: [6, 3, 0, -3, -6],
    basis: "points-from-opening",
  },
  L56: {
    lever: "exportFreight",
    levels: [1.1, 1.05, 1, 0.9, 0.8],
    basis: "ratio-to-opening",
  },
};

export const LAW_LEVER_FAMILY_IDS: readonly string[] = Object.keys(LAW_LEVER_RULES);

const levelAt = (rule: LawLeverRule, choice: string | undefined): number | undefined =>
  rule.levels[(LAW_POSITIONS as readonly string[]).indexOf(choice ?? "")];

/** Where each lever settles. `enacted` holds only families with a law passed in this world. */
export function lawLeverTargets(input: {
  enacted: Readonly<Record<string, string | undefined>>;
  opening: Readonly<Record<string, string | undefined>>;
}): LawLevers {
  const targets: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  for (const [familyId, rule] of Object.entries(LAW_LEVER_RULES)) {
    const now = levelAt(rule, input.enacted[familyId]);
    if (now === undefined) continue;
    if (rule.basis === "only-when-enacted") {
      targets[rule.lever] = now;
      continue;
    }
    const opening = levelAt(rule, input.opening[familyId] ?? "center");
    if (opening === undefined) continue;
    targets[rule.lever] = rule.basis === "ratio-to-opening" ? now / opening : now - opening;
  }
  return targets;
}

const LEVER_RANGE = Object.fromEntries(
  Object.values(LAW_LEVER_RULES).map((rule) => [
    rule.lever,
    Math.max(...rule.levels) - Math.min(...rule.levels),
  ])
) as Record<LawLeverId, number>;

/** One turn's walk toward the targets. */
export function stepLawLevers(current: Partial<LawLevers>, targets: LawLevers): LawLevers {
  const next = { ...NEUTRAL_LAW_LEVERS };
  for (const lever of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    const target = targets[lever];
    const stored = current[lever];
    let from = stored !== undefined && Number.isFinite(stored) ? stored : NEUTRAL_LAW_LEVERS[lever];
    if (lever === "wageFloor" && from === 0 && target > 0)
      from = Math.min(target, LOWEST_WAGE_FLOOR);
    const step = LEVER_RANGE[lever] / LAW_LEVER_PHASE_TURNS;
    const moved = from + Math.max(-step, Math.min(step, target - from));
    next[lever] = Math.abs(target - moved) < 1e-9 ? target : Number(moved.toFixed(6));
    // Leaving the floor behind: below the lowest useful floor there is none.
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

const comparedWithNow = (ratio: number, turns: number): string => {
  const change = Math.round((ratio - 1) * 100);
  if (change === 0) return "same as now.";
  return `${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
};

export interface LawLeverNoteOptions {
  minimumWageLawActive?: boolean;
  monopolyChargeActive?: boolean;
  openingChoice?: string;
}

/** Turns required for a lever to move from currentChoice to choice, matching stepLawLevers. */
export function leverPhaseTurns(
  familyId: string,
  choice: string,
  currentChoice: string,
  openingChoice = "center"
): number {
  const rule = LAW_LEVER_RULES[familyId];
  if (!rule || levelAt(rule, choice) === undefined) return 0;
  let from = lawLeverTargets({
    enacted: { [familyId]: currentChoice },
    opening: { [familyId]: openingChoice },
  })[rule.lever];
  const to = lawLeverTargets({
    enacted: { [familyId]: choice },
    opening: { [familyId]: openingChoice },
  })[rule.lever];
  if (rule.lever === "wageFloor" && from === 0 && to > 0) {
    from = Math.min(to, LOWEST_WAGE_FLOOR);
  }
  if (Math.abs(to - from) < 1e-9) return 0;
  const step = LEVER_RANGE[rule.lever] / LAW_LEVER_PHASE_TURNS;
  return Math.max(1, Math.ceil((Math.abs(to - from) - 1e-9) / step));
}

/** Plain sentence for the law picker, compared with the law in force. Null when there is nothing to add. */
export function lawLeverNote(
  familyId: string,
  choice: string,
  currentChoice: string,
  options?: LawLeverNoteOptions
): string | null {
  if (familyId === FOREIGN_SERVICE_FAMILY)
    return "Sets how much the foreign service gets. It does not move any national measure.";
  const rule = LAW_LEVER_RULES[familyId];
  const proposed = rule && levelAt(rule, choice);
  if (!rule || proposed === undefined) return null;
  if (options?.minimumWageLawActive === false && rule.lever === "wageFloor") return null;
  if (options?.monopolyChargeActive === false && rule.lever === "monopolyCharge") return null;
  const current = levelAt(rule, currentChoice);
  const ratio = proposed / (current ?? 1);
  const turns = leverPhaseTurns(familyId, choice, currentChoice, options?.openingChoice);
  switch (rule.lever) {
    case "wageFloor":
      if (proposed === 0) return "No national wage floor from this law.";
      return LOWEST_PAID_SECTORS.some((sector) => minWageFloorMultiplier(sector, proposed) > 1)
        ? `National wage floor at ${Math.round(proposed * 100)}% of median pay. Farms and shops paying less must raise wages.`
        : `National wage floor at ${Math.round(proposed * 100)}% of median pay, which every industry already pays.`;
    case "monopolyCharge":
      return `Monopoly charge on dominant companies: ${comparedWithNow(ratio, turns)}`;
    case "importFreight":
      return `Shipping cost on imports: ${comparedWithNow(ratio, turns)}`;
    case "exportFreight":
      return `Shipping cost on exports: ${comparedWithNow(ratio, turns)}`;
    case "readiness": {
      const change = proposed - (current ?? 0);
      if (change === 0) return "Army readiness settles where it does now.";
      return `Army readiness settles ${Math.abs(change)} points ${change > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
    }
    case "bondSpreadPp": {
      const change = Number((proposed - (current ?? 0)).toFixed(2));
      if (Math.abs(change) < 1e-6) return "Sovereign borrowing rates stay where they are now.";
      return `New sovereign bond yields: ${Math.abs(change).toFixed(2)} percentage points ${change > 0 ? "higher" : "lower"} than now, within ${turns} ${turns === 1 ? "turn" : "turns"}.`;
    }
  }
}

/** Plain sentence for an enacted standing law, compared with the opening law baseline. */
export function standingLawLeverNote(
  familyId: string,
  choice: string,
  options?: LawLeverNoteOptions
): string | null {
  if (familyId === FOREIGN_SERVICE_FAMILY)
    return "Sets how much the foreign service gets. It does not move any national measure.";
  const rule = LAW_LEVER_RULES[familyId];
  const proposed = rule && levelAt(rule, choice);
  if (!rule || proposed === undefined) return null;
  if (options?.minimumWageLawActive === false && rule.lever === "wageFloor") return null;
  if (options?.monopolyChargeActive === false && rule.lever === "monopolyCharge") return null;
  const opening = levelAt(rule, options?.openingChoice ?? "center");
  switch (rule.lever) {
    case "wageFloor":
      if (proposed === 0) return "No national wage floor from this law.";
      return `National wage floor at ${Math.round(proposed * 100)}% of median pay.`;
    case "monopolyCharge": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Monopoly charge on dominant companies: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "importFreight": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Import shipping cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "exportFreight": {
      const change = Math.round((proposed / (opening ?? 1) - 1) * 100);
      if (change === 0) return null;
      return `Export shipping cost: ${Math.abs(change)}% ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "readiness": {
      const change = proposed - (opening ?? 0);
      if (change === 0) return null;
      return `Army readiness settles ${Math.abs(change)} points ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
    case "bondSpreadPp": {
      const change = Number((proposed - (opening ?? 0)).toFixed(2));
      if (Math.abs(change) < 1e-6) return null;
      return `New sovereign bond yields: ${Math.abs(change).toFixed(2)} percentage points ${change > 0 ? "higher" : "lower"} than opening law.`;
    }
  }
}
