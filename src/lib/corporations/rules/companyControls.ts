/**
 * Company controls are not stored on the company. Every site keeps its own
 * settings, so one plant can still be set apart; the CEO's panel reads the most
 * common setting back from the sites and writes only what the CEO moved.
 *
 * Pure: sites in, settings or per-site writes out.
 */
import type { CorporateSector, GoodPricing } from "@/lib/db/types/corporationSector";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  holdTurnsFor,
  toleranceOf,
  type PricingSetting,
  type ProductionSetting,
  type Scoped,
} from "@/lib/corporations/rules/controlPanel";
import { sitePricingUpdate, type SitePricingFields } from "@/lib/corporations/rules/sitePricing";
import { clampPricingPosture } from "@/lib/market/sellerPricing/rules";

export type ControlledSite = SitePricingFields &
  Pick<CorporateSector, "productionPolicy" | "activeCapacityPercent" | "mothballed" | "wageLevel">;

/** A site and what it makes, its main good first. */
export interface SiteGoods<S extends ControlledSite = ControlledSite> {
  site: S;
  goods: readonly string[];
}

/** What the CEO moved. `goods` replaces `all` for a good that has, or had, its own setting. */
export interface ScopedChange<T> {
  all?: Partial<T>;
  goods?: Readonly<Record<string, Partial<T>>>;
}

export interface CompanyControlsChange {
  pricing?: ScopedChange<PricingSetting>;
  production?: ScopedChange<ProductionSetting>;
  /** Percent of industry pay. */
  wage?: number;
}

export interface CompanyControls {
  pricing: Scoped<PricingSetting>;
  production: Scoped<ProductionSetting>;
  wage: number;
  /** Sites whose own settings differ from what the panel shows for their goods. */
  pricingExceptions: number;
  productionExceptions: number;
  wageExceptions: number;
}

const percent = (share: number) => Math.round(share * 100);

/** One good's price setting at one site, in the panel's terms. */
export function sitePricingSetting(
  site: SitePricingFields,
  good: string,
  main = true
): PricingSetting {
  const own = main ? undefined : site.goodPricing?.[good as CommodityType];
  const floor = own ? own.floorMarkup : site.priceFloorMarkup;
  return {
    target: percent((own ? own.posture : site.pricingPosture) ?? 0),
    floor: floor === undefined ? null : percent(floor),
    tolerance: toleranceOf(own ? own.holdTurns : site.priceHoldTurns),
    inputs: site.inputBuying ?? "normal",
  };
}

/** What a site stores for a setting. Anything at its usual value stores nothing. */
export function sitePricingFields(
  setting: PricingSetting
): Required<Pick<SitePricingFields, "pricingPosture">> & Omit<SitePricingFields, "goodPricing"> {
  return {
    pricingPosture: setting.target === 0 ? null : clampPricingPosture(setting.target / 100),
    priceFloorMarkup: setting.floor === null ? undefined : Math.max(0, setting.floor) / 100,
    priceHoldTurns: holdTurnsFor(setting.tolerance),
    inputBuying: setting.inputs === "normal" ? undefined : setting.inputs,
  };
}

function productionSetting(site: ControlledSite): ProductionSetting {
  return {
    output: site.productionPolicy ?? 0,
    plantsRunning: site.mothballed === true ? 0 : (site.activeCapacityPercent ?? 100),
  };
}

/** The value most sites have for each field; on a tie, the one seen first. */
function commonest<T extends object>(rows: readonly T[], fallback: T): T {
  const result = { ...fallback };
  for (const key of Object.keys(fallback) as (keyof T)[]) {
    const counts = new Map<T[keyof T], number>();
    for (const row of rows) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
    let most = 0;
    for (const [value, count] of counts)
      if (count > most) {
        most = count;
        result[key] = value;
      }
  }
  return result;
}

const same = <T extends object>(a: T, b: T) =>
  (Object.keys(a) as (keyof T)[]).every((key) => a[key] === b[key]);

function scoped<T extends object>(
  rows: readonly { good: string; value: T; site: number }[],
  fallback: T
): { settings: Scoped<T>; exceptions: number } {
  const company = commonest(
    rows.map((row) => row.value),
    fallback
  );
  const byGood: Record<string, T> = {};
  for (const good of new Set(rows.map((row) => row.good))) {
    const value = commonest(
      rows.filter((row) => row.good === good).map((row) => row.value),
      company
    );
    if (!same(value, company)) byGood[good] = value;
  }
  const exceptions = new Set(
    rows.filter((row) => !same(row.value, byGood[row.good] ?? company)).map((row) => row.site)
  );
  return { settings: { company, byGood }, exceptions: exceptions.size };
}

const USUAL_PRICING: PricingSetting = {
  target: 0,
  floor: null,
  tolerance: toleranceOf(undefined),
  inputs: "normal",
};

/** Reads the company's settings back from its sites. */
export function readCompanyControls(sites: readonly SiteGoods[]): CompanyControls {
  const pricing = scoped(
    sites.flatMap(({ site, goods }, index) =>
      goods.map((good, i) => ({
        good,
        value: sitePricingSetting(site, good, i === 0),
        site: index,
      }))
    ),
    USUAL_PRICING
  );
  const production = scoped(
    sites.flatMap(({ site, goods }, index) =>
      goods.length > 0 ? [{ good: goods[0], value: productionSetting(site), site: index }] : []
    ),
    { output: 0, plantsRunning: 100 }
  );
  const wages = sites.map(({ site }) => ({ wage: percent(site.wageLevel ?? 1) }));
  const { wage } = commonest(wages, { wage: 100 });
  return {
    pricing: pricing.settings,
    production: production.settings,
    wage,
    pricingExceptions: pricing.exceptions,
    productionExceptions: production.exceptions,
    wageExceptions: wages.filter((row) => row.wage !== wage).length,
  };
}

function changeFor<T>(change: ScopedChange<T> | undefined, good: string): Partial<T> {
  return change?.goods?.[good] ?? change?.all ?? {};
}

const moves = (change: object) => Object.keys(change).length > 0;

function pricingFields(
  { site, goods }: SiteGoods,
  change: ScopedChange<PricingSetting>
): Partial<SitePricingFields> | null {
  if (goods.length === 0 || !goods.some((good) => moves(changeFor(change, good)))) return null;
  const settings = goods.map((good, i) => ({
    good,
    ...sitePricingSetting(site, good, i === 0),
    ...changeFor(change, good),
  }));
  const [main, ...others] = settings;
  const goodPricing: Partial<Record<CommodityType, GoodPricing>> = {};
  for (const other of others) {
    if (
      other.target === main.target &&
      other.floor === main.floor &&
      other.tolerance === main.tolerance
    )
      continue;
    const fields = sitePricingFields(other);
    goodPricing[other.good as CommodityType] = {
      posture: fields.pricingPosture ?? 0,
      ...(fields.priceFloorMarkup !== undefined ? { floorMarkup: fields.priceFloorMarkup } : {}),
      ...(fields.priceHoldTurns !== undefined ? { holdTurns: fields.priceHoldTurns } : {}),
    };
  }
  const moved = changeFor(change, main.good);
  const fields = sitePricingFields(main);
  return {
    ...("target" in moved ? { pricingPosture: fields.pricingPosture } : {}),
    ...("floor" in moved ? { priceFloorMarkup: fields.priceFloorMarkup } : {}),
    ...("tolerance" in moved ? { priceHoldTurns: fields.priceHoldTurns } : {}),
    ...("inputs" in moved ? { inputBuying: fields.inputBuying } : {}),
    goodPricing: Object.keys(goodPricing).length > 0 ? goodPricing : undefined,
  };
}

/**
 * The write for one site, or null when nothing the CEO moved reaches it. A field
 * the CEO left alone is never written, so a site set apart keeps what it has.
 */
export function siteControlsUpdate(
  entry: SiteGoods,
  change: CompanyControlsChange,
  options: {
    now: Date;
    /** Listed or financing sites keep their plants as they are. */
    capacityLocked: boolean;
    /** Fields that mark a paused site as restarted by its owner. */
    restartFields: Record<string, unknown>;
  }
): { $set: Record<string, unknown>; $unset?: Record<string, ""> } | null {
  const { site, goods } = entry;
  const pricing = change.pricing ? pricingFields(entry, change.pricing) : null;
  const production = changeFor(change.production, goods[0] ?? "");
  const $set: Record<string, unknown> = {};
  if (production.output !== undefined) $set.productionPolicy = production.output;
  if (production.plantsRunning !== undefined && !options.capacityLocked) {
    const running = production.plantsRunning > 0;
    $set.mothballed = !running;
    $set.activeCapacityPercent = running ? production.plantsRunning : 100;
    if (running && site.mothballed === true) Object.assign($set, options.restartFields);
  }
  if (change.wage !== undefined) $set.wageLevel = change.wage / 100;
  if (!pricing && !moves($set)) return null;
  const update = sitePricingUpdate(pricing ?? {}, options.now);
  return { ...update, $set: { ...update.$set, ...$set } };
}

/** What changed between the saved and the drafted settings, ready to send. */
export function scopedChange<T extends object>(
  saved: Scoped<T>,
  draft: Scoped<T>
): ScopedChange<T> | undefined {
  const diff = (from: T, to: T) =>
    Object.fromEntries(
      Object.entries(to).filter(([key, value]) => from[key as keyof T] !== value)
    ) as Partial<T>;
  const all = diff(saved.company, draft.company);
  const goods = Object.fromEntries(
    [...new Set([...Object.keys(saved.byGood), ...Object.keys(draft.byGood)])].map((good) => [
      good,
      diff(saved.byGood[good] ?? saved.company, draft.byGood[good] ?? draft.company),
    ])
  );
  if (!moves(all) && !Object.values(goods).some(moves)) return undefined;
  return { ...(moves(all) ? { all } : {}), ...(moves(goods) ? { goods } : {}) };
}
