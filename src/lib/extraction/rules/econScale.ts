/**
 * Country-level modeled economy scale helpers (pure, zero IO).
 *
 * Measures each country's modeled corporate output as a share of macro book GDP
 * on a half-year (24-turn financial day) basis so sliding deposit ceilings and
 * sliding corporate workforce pools track the same econ-size signal everywhere.
 */
import type { CountryId } from "@/lib/constants/countries";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/** One financial day in turns (24 turns = half an in-game year when 48 turns = 1 year). */
const FINANCIAL_DAYS_PER_YEAR = Math.max(1, TURNS_PER_YEAR / 24);

export interface EconScaleStateInput {
  _id: unknown;
  countryId?: string | null;
  /** Annual regional GDP in local-currency millions. */
  gdp?: number | null;
}

export interface CountryEconScaleMetrics {
  /** Modeled corporate share of macro GDP in `[0, 1]`. */
  econScale: number;
  /** Annual country GDP converted to anchor units. */
  annualGdpAnchor: number;
  /** Half-year (one financial day) country GDP in anchor units. */
  halfYearGdpAnchor: number;
  /** Active corporate daily revenue summed across the country in anchor units. */
  activeCorporateDailyAnchor: number;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * Computes per-country modeled economy scale (`activeCorporateDailyAnchor / halfYearGdpAnchor`)
 * from state GDP rows and pre-summed per-country (or per-state) daily corporate revenue in anchor units.
 */
export function computeCountryEconScaleMetrics(input: {
  states: readonly EconScaleStateInput[];
  corporateDailyAnchorByCountry?: ReadonlyMap<string, number>;
  corporateDailyAnchorByState?: ReadonlyMap<string, number>;
  preset?: string;
}): Map<string, CountryEconScaleMetrics> {
  const gdpMillionsByCountry = new Map<string, number>();
  const stateCountryById = new Map<string, string>();
  for (const state of input.states) {
    const countryId = state.countryId ?? "";
    if (!countryId) continue;
    stateCountryById.set(String(state._id), countryId);
    const gdp =
      typeof state.gdp === "number" && Number.isFinite(state.gdp) && state.gdp > 0 ? state.gdp : 0;
    if (gdp > 0) {
      gdpMillionsByCountry.set(countryId, (gdpMillionsByCountry.get(countryId) ?? 0) + gdp);
    }
  }

  const dailyByCountry = new Map<string, number>();
  if (input.corporateDailyAnchorByCountry) {
    for (const [countryId, amount] of input.corporateDailyAnchorByCountry) {
      if (Number.isFinite(amount) && amount > 0) {
        dailyByCountry.set(countryId, (dailyByCountry.get(countryId) ?? 0) + amount);
      }
    }
  }
  if (input.corporateDailyAnchorByState) {
    for (const [stateId, amount] of input.corporateDailyAnchorByState) {
      if (!(Number.isFinite(amount) && amount > 0)) continue;
      const countryId = stateCountryById.get(stateId);
      if (!countryId) continue;
      dailyByCountry.set(countryId, (dailyByCountry.get(countryId) ?? 0) + amount);
    }
  }

  const result = new Map<string, CountryEconScaleMetrics>();
  for (const [countryId, gdpMillions] of gdpMillionsByCountry) {
    const annualGdpAnchor =
      gdpToAnchor(gdpMillions, countryId as CountryId, input.preset) * 1_000_000;
    const halfYearGdpAnchor = annualGdpAnchor / FINANCIAL_DAYS_PER_YEAR;
    const activeCorporateDailyAnchor = dailyByCountry.get(countryId) ?? 0;
    const econScale =
      halfYearGdpAnchor > 0 && activeCorporateDailyAnchor > 0
        ? clamp01(activeCorporateDailyAnchor / halfYearGdpAnchor)
        : 0;
    result.set(countryId, {
      econScale,
      annualGdpAnchor,
      halfYearGdpAnchor,
      activeCorporateDailyAnchor,
    });
  }
  return result;
}

/** Convenience projection returning `countryId -> econScale` in `[0, 1]`. */
export function computeEconScaleByCountry(input: {
  states: readonly EconScaleStateInput[];
  corporateDailyAnchorByCountry?: ReadonlyMap<string, number>;
  corporateDailyAnchorByState?: ReadonlyMap<string, number>;
  preset?: string;
}): Map<string, number> {
  const metrics = computeCountryEconScaleMetrics(input);
  const out = new Map<string, number>();
  for (const [countryId, entry] of metrics) {
    out.set(countryId, entry.econScale);
  }
  return out;
}

interface StateEconScaleMetrics {
  /** Modeled corporate share of this region's macro GDP in `[0, 1]`. */
  econScale: number;
  /** Annual regional GDP converted to anchor units. */
  annualGdpAnchor: number;
  /** Half-year (one financial day) regional GDP in anchor units. */
  halfYearGdpAnchor: number;
  /** Active corporate daily revenue inside this region in anchor units. */
  activeCorporateDailyAnchor: number;
}

/**
 * Computes per-region modeled economy scale (`activeCorporateDailyAnchor / halfYearGdpAnchor`)
 * so regional labor release and growth weighting reflect each region's own corporate footprint.
 */
export function computeStateEconScaleMetrics(input: {
  states: readonly EconScaleStateInput[];
  corporateDailyAnchorByState?: ReadonlyMap<string, number>;
  preset?: string;
}): Map<string, StateEconScaleMetrics> {
  const result = new Map<string, StateEconScaleMetrics>();
  for (const state of input.states) {
    const countryId = state.countryId ?? "";
    if (!countryId) continue;
    const stateId = String(state._id);
    const gdp =
      typeof state.gdp === "number" && Number.isFinite(state.gdp) && state.gdp > 0 ? state.gdp : 0;
    if (!(gdp > 0)) continue;
    const annualGdpAnchor = gdpToAnchor(gdp, countryId as CountryId, input.preset) * 1_000_000;
    const halfYearGdpAnchor = annualGdpAnchor / FINANCIAL_DAYS_PER_YEAR;
    const rawDaily = input.corporateDailyAnchorByState?.get(stateId) ?? 0;
    const activeCorporateDailyAnchor = Number.isFinite(rawDaily) && rawDaily > 0 ? rawDaily : 0;
    const econScale =
      halfYearGdpAnchor > 0 && activeCorporateDailyAnchor > 0
        ? clamp01(activeCorporateDailyAnchor / halfYearGdpAnchor)
        : 0;
    result.set(stateId, {
      econScale,
      annualGdpAnchor,
      halfYearGdpAnchor,
      activeCorporateDailyAnchor,
    });
  }
  return result;
}
