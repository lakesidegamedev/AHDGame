/**
 * Rules behind the CEO control panel: the stops each slider can rest on, where a
 * value sits on its track, and what the current settings are expected to do.
 *
 * Every estimate reuses the rule the turn runs (price preference curve, stock
 * markdown, output and input multipliers), so the panel cannot promise an
 * effect the market does not deliver.
 *
 * Pure: plain data in, plain data out.
 */
import {
  projectPricingPosture,
  type PricingProjectionOutputInput,
} from "@/lib/corporations/rules/pricingProjection";
import {
  markdownFactor,
  markedDownAsk,
  stockCover,
} from "@/lib/market/producerMarket/stockCoverRules";
import {
  INPUT_BUYING_PRICE_MULTIPLE,
  INPUT_BUYING_SALES_SHARE,
  type InputBuying,
} from "@/lib/market/producerMarket/inputBuyingRules";
import {
  getInputMultiplier,
  getOutputMultiplier,
  PRODUCTION_POLICY_STEP_PER_TURN,
} from "@/lib/utils/productionPolicy";

/** Inclusive whole-number run from `from` to `to`, in either direction. */
function run(from: number, to: number): number[] {
  const step = from <= to ? 1 : -1;
  return Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from + i * step);
}

/**
 * Price against the market, in percent. Profit is on the left, so high prices
 * come first. One point at a time near the market price, wider apart further out.
 */
export const MARKET_TARGET_STOPS: readonly number[] = [
  100,
  75,
  50,
  40,
  30,
  25,
  20,
  ...run(15, -15),
  -20,
  -25,
  -30,
  -35,
  -40,
  -45,
  -50,
];

/** Lowest price over what a unit costs to make, in percent. Null accepts any price. */
export const FLOOR_CHOICES: readonly (number | null)[] = [null, 0, 10, 25, 50, 100];

export const OUTPUT_STOPS: readonly number[] = run(-25, 25);
export const PLANTS_RUNNING_STOPS: readonly number[] = [0, 25, 50, 75, 100];

/** Pay against the industry baseline, in percent. Baseline sits in the middle. */
export const WAGE_STOPS: readonly number[] = [
  ...run(80, 100),
  ...Array.from({ length: 10 }, (_, i) => 105 + i * 5),
  ...Array.from({ length: 10 }, (_, i) => 160 + i * 10),
];

export const TOLERANCE_IDS = ["never", "patient", "steady", "quick", "clear"] as const;
export type ToleranceId = (typeof TOLERANCE_IDS)[number];

export interface ToleranceStep {
  id: ToleranceId;
  label: string;
  /** Turns of sales it will hold unsold before cutting the price. Null never cuts. */
  holdTurns: number | null;
}

/** Hold firm on the left, sell the goods on the right. "quick" is the rule every seller runs on today. */
export const TOLERANCE_STEPS: readonly ToleranceStep[] = [
  {
    id: "never",
    label: "Never cut",
    holdTurns: null,
  },
  {
    id: "patient",
    label: "Cut after 12 turns",
    holdTurns: 12,
  },
  {
    id: "steady",
    label: "Cut after 4 turns",
    holdTurns: 4,
  },
  {
    id: "quick",
    label: "Cut after 1 turn",
    holdTurns: 1,
  },
  {
    id: "clear",
    label: "Cut right away",
    holdTurns: 0.25,
  },
];

export const DEFAULT_TOLERANCE: ToleranceId = "quick";

/** Share of the ask that survives unsold stock under a tolerance step. */
export function toleranceFactor(id: ToleranceId, coverTurns: number): number {
  const step = TOLERANCE_STEPS.find((s) => s.id === id);
  if (!step || step.holdTurns === null || !(coverTurns > 0)) return 1;
  return markdownFactor(coverTurns, { coverTurns: step.holdTurns });
}

/** The step a stored hold reads as; absent is the rule every seller runs on. */
export function toleranceOf(holdTurns: number | null | undefined): ToleranceId {
  if (holdTurns === undefined) return DEFAULT_TOLERANCE;
  if (holdTurns === null) return "never";
  let best = DEFAULT_TOLERANCE;
  let gap = Infinity;
  for (const step of TOLERANCE_STEPS) {
    if (step.holdTurns === null) continue;
    const off = Math.abs(Math.log(step.holdTurns / Math.max(holdTurns, 0.01)));
    if (off < gap) {
      gap = off;
      best = step.id;
    }
  }
  return best;
}

/** What a step stores on a site. The default stores nothing. */
export function holdTurnsFor(id: ToleranceId): number | null | undefined {
  return id === DEFAULT_TOLERANCE
    ? undefined
    : TOLERANCE_STEPS.find((step) => step.id === id)?.holdTurns;
}

export interface InputBuyingStep {
  id: InputBuying;
  label: string;
}

const salesShare = (share: number) => `${Math.round(share * 100)}%`;

/** Protect the margin on the left, keep the plants supplied on the right. */
export const INPUT_BUYING_STEPS: readonly InputBuyingStep[] = [
  {
    id: "strict",
    label: `Max ${salesShare(INPUT_BUYING_SALES_SHARE.strict)} of sales`,
  },
  {
    id: "careful",
    label: `Max ${salesShare(INPUT_BUYING_SALES_SHARE.careful)} of sales`,
  },
  {
    id: "normal",
    label: "Normal",
  },
  {
    id: "extra",
    label: `Up to ${INPUT_BUYING_PRICE_MULTIPLE.extra} times the price`,
  },
  {
    id: "any",
    label: `Up to ${INPUT_BUYING_PRICE_MULTIPLE.any} times the price`,
  },
];

/** Stop closest to a value, so a saved setting between stops still has a place to rest. */
export function nearestStop(stops: readonly number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++)
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  return best;
}

/** Where a value sits on the track, 0 at the left end and 1 at the right. Null when it is off the track. */
export function trackPosition(stops: readonly number[], value: number): number | null {
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1];
    const to = stops[i];
    const share = (value - from) / (to - from);
    if (share >= 0 && share <= 1) return (i - 1 + share) / (stops.length - 1);
  }
  return null;
}

export interface PricingSetting {
  /** Percent against the market price. */
  target: number;
  /** Lowest price over unit cost, in percent. Null accepts any price. */
  floor: number | null;
  tolerance: ToleranceId;
  /** How much a site pays for its inputs. Belongs to the site, so only its main good sets it. */
  inputs: InputBuying;
}

/** Automatic pricing: follow the market up and down. What every site does until told otherwise. */
export const AUTOMATIC_PRICING: PricingSetting = {
  target: 0,
  floor: null,
  tolerance: DEFAULT_TOLERANCE,
  inputs: "normal",
};

/** Whether prices run on automatic. Input buying is left out for a by-product, which does not set it. */
export function isAutomaticPricing(setting: PricingSetting, withInputs = true): boolean {
  return (
    setting.target === AUTOMATIC_PRICING.target &&
    setting.floor === AUTOMATIC_PRICING.floor &&
    setting.tolerance === AUTOMATIC_PRICING.tolerance &&
    (!withInputs || setting.inputs === AUTOMATIC_PRICING.inputs)
  );
}

export interface ProductionSetting {
  /** Output policy target, -25 to 25. */
  output: number;
  /** Percent of plants running. */
  plantsRunning: number;
}

export interface ControlPanelGood extends PricingProjectionOutputInput {
  /** Units left over from earlier turns. */
  stockUnits: number;
  /** Units made last turn at the saved production setting. */
  madeUnits: number;
  /** This company's usual price against the market, in percent. Jumping well above it costs loyalty. */
  usualPricePct: number | null;
  /** Some site mainly makes this good, so output, plants and input buying can be set through it. */
  main: boolean;
  /** Sites that make it. */
  sites: number;
  /** Money spent on inputs last turn by the sites that mainly make it. */
  inputCost: number;
  /** What those sites' goods sold for, goods handed to the company's own sites included. */
  outputValue: number;
  /** The part of `outputValue` handed to the company's own sites. */
  ownSupplyValue: number;
}

/** A company-wide setting, plus the goods that have been given their own. */
export interface Scoped<T> {
  company: T;
  byGood: Readonly<Record<string, T>>;
}

export function settingFor<T>(scoped: Scoped<T>, good: string | null): T {
  return (good !== null ? scoped.byGood[good] : undefined) ?? scoped.company;
}

/** Writes one scope. Passing null for the value drops the good's own setting. */
export function withSetting<T>(scoped: Scoped<T>, good: string | null, value: T | null): Scoped<T> {
  if (good === null) return value === null ? scoped : { ...scoped, company: value };
  const byGood = { ...scoped.byGood };
  if (value === null) delete byGood[good];
  else byGood[good] = value;
  return { ...scoped, byGood };
}

/** The price a good would post, as a fraction of the market price, after any cut for unsold stock. */
export function postedPriceRatio(
  good: Pick<ControlPanelGood, "marketUnitPrice" | "unitCost" | "stockUnits" | "soldUnits">,
  setting: PricingSetting
): number {
  const market = good.marketUnitPrice;
  if (!(market > 0)) return 1;
  const factor = toleranceFactor(setting.tolerance, stockCover(good.stockUnits, good.soldUnits));
  const ask = markedDownAsk(market * (1 + setting.target / 100), market, factor);
  const floor =
    setting.floor !== null && good.unitCost != null ? good.unitCost * (1 + setting.floor / 100) : 0;
  return Math.max(ask, floor) / market;
}

export interface PricingEstimate {
  soldPct: number;
  soldPctChange: number;
  profit: number;
  profitChange: number;
}

function model(goods: readonly ControlPanelGood[], settings: Scoped<PricingSetting>) {
  let offered = 0;
  let lastSold = 0;
  let sold = 0;
  let lastProfit = 0;
  let revenue = 0;
  for (const good of goods) {
    const ratio = postedPriceRatio(good, settingFor(settings, good.commodity));
    const row = projectPricingPosture({
      outputs: [{ ...good, askUnitPrice: good.marketUnitPrice * ratio }],
      posture: null,
    });
    offered += row.totalOffered;
    lastSold += row.totalBaseSold;
    sold += row.totalEstSold;
    // Carried stock was paid for when it was made, so only last turn's units cost anything.
    lastProfit += row.totalBaseRevenue - (good.unitCost ?? 0) * good.madeUnits;
    revenue += row.totalEstRevenue;
  }
  return { offered, lastSold, sold, lastProfit, revenue };
}

/**
 * Last turn's result moved by the modelled difference between the saved and the
 * drafted settings, so an untouched panel always shows what really happened.
 */
export function estimatePricing(
  goods: readonly ControlPanelGood[],
  saved: Scoped<PricingSetting>,
  draft: Scoped<PricingSetting>
): PricingEstimate | null {
  const before = model(goods, saved);
  if (!(before.offered > 0)) return null;
  const after = model(goods, draft);
  const lastPct = (before.lastSold / before.offered) * 100;
  const soldPct = Math.max(
    0,
    Math.min(100, lastPct + ((after.sold - before.sold) / before.offered) * 100)
  );
  const profitChange = after.revenue - before.revenue;
  return {
    soldPct,
    soldPctChange: soldPct - lastPct,
    profit: before.lastProfit + profitChange,
    profitChange,
  };
}

export interface ProductionEstimate {
  units: number;
  unitsChange: number;
  /** Change in inputs used for each unit made, in percent. */
  inputsPerUnitPct: number;
  /** Turns until the output setting is fully in force. */
  turnsToReach: number;
}

export function estimateProduction(
  goods: readonly ControlPanelGood[],
  saved: Scoped<ProductionSetting>,
  draft: Scoped<ProductionSetting>
): ProductionEstimate {
  let units = 0;
  let before = 0;
  let inputsBefore = 0;
  let inputs = 0;
  let turnsToReach = 0;
  for (const good of goods) {
    const from = settingFor(saved, good.commodity);
    const to = settingFor(draft, good.commodity);
    const fullRun =
      from.plantsRunning > 0
        ? good.madeUnits / (from.plantsRunning / 100) / getOutputMultiplier(from.output)
        : 0;
    before += good.madeUnits;
    units += fullRun * (to.plantsRunning / 100) * getOutputMultiplier(to.output);
    inputsBefore += fullRun * (from.plantsRunning / 100) * getInputMultiplier(from.output);
    inputs += fullRun * (to.plantsRunning / 100) * getInputMultiplier(to.output);
    turnsToReach = Math.max(
      turnsToReach,
      Math.ceil(Math.abs(to.output - from.output) / PRODUCTION_POLICY_STEP_PER_TURN)
    );
  }
  const perUnitBefore = before > 0 ? inputsBefore / before : 0;
  const perUnit = units > 0 ? inputs / units : 0;
  return {
    units,
    unitsChange: units - before,
    inputsPerUnitPct: perUnitBefore > 0 && perUnit > 0 ? (perUnit / perUnitBefore - 1) * 100 : 0,
    turnsToReach,
  };
}
