/**
 * Consumer-centered healthcare coverage demand rules.
 * Insured households purchase private care while federal and state healthcare
 * budgets fund local `healthcare_services` and `pharmaceuticals` coverage,
 * pulling upstream medical supply chains through healthcare corporations.
 * Pure: plain data in, coverage weights and purchase lines out.
 */
import type { PublicPurchaseLine } from "./publicBuyerRules";

/** Share of normal private healthcare visits an uninsured resident accesses without coverage. */
export const UNINSURED_PRIVATE_UTILIZATION = 0.3;
/** Default uninsured rate (%) when a state's healthcare metric is absent. */
export const DEFAULT_UNINSURED_RATE_PCT = 10;
/** Extra federal healthcare allocation weight placed on uninsured population. */
export const FEDERAL_UNINSURED_NEED_WEIGHT = 1.5;
/** Share of public healthcare coverage funding buying local healthcare_services visits. */
export const PUBLIC_HEALTHCARE_SERVICES_SHARE = 0.8;
/** Share of public healthcare coverage funding covering pharmaceuticals (e.g. drug plans). */
export const PUBLIC_HEALTHCARE_PHARMA_SHARE = 0.2;

export interface StateHealthcareCoverageInput {
  stateId: string;
  countryId: string;
  /** State population (people). */
  population: number;
  /** Uninsured share of residents (0-100); absent uses DEFAULT_UNINSURED_RATE_PCT. */
  uninsuredRatePct?: number;
  /** State government annual healthcare budget in anchor currency. */
  stateHealthcareAnnualAnchor: number;
}

export interface FederalHealthcareBudgetInput {
  countryId: string;
  /** Federal government annual healthcare budget in anchor currency. */
  federalHealthcareAnnualAnchor: number;
  /** Active market capture share for this country (>0). */
  effectiveScale: number;
}

export interface HealthcareCoverageResult {
  /** Per-state multiplier applied to household out-of-pocket healthcare_services weight (0.3..1.0). */
  privateAccessFactorByState: Map<string, number>;
  /** Per-country funded public healthcare purchase lines (local healthcare_services + pharmaceuticals). */
  publicLinesByCountry: Map<string, PublicPurchaseLine[]>;
  /** Summary per state for diagnostics and telemetry. */
  byState: Array<{
    stateId: string;
    countryId: string;
    uninsuredFraction: number;
    privateAccessFactor: number;
    federalCoveragePerTurnAnchor: number;
    stateCoveragePerTurnAnchor: number;
    totalCoveragePerTurnAnchor: number;
  }>;
}

function finiteNonNegative(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

function uninsuredFractionOf(pct: number | undefined): number {
  const raw =
    typeof pct === "number" && Number.isFinite(pct) ? pct / 100 : DEFAULT_UNINSURED_RATE_PCT / 100;
  return Math.min(0.95, Math.max(0, raw));
}

/**
 * Private out-of-pocket healthcare utilization factor for a state's households:
 * 1.0 at 0% uninsured, dropping smoothly toward UNINSURED_PRIVATE_UTILIZATION
 * as more residents lack insurance.
 */
export function privateHealthcareAccessFactor(uninsuredRatePct: number | undefined): number {
  const u = uninsuredFractionOf(uninsuredRatePct);
  return 1 - u * (1 - UNINSURED_PRIVATE_UTILIZATION);
}

/**
 * Computes consumer healthcare coverage demand from both federal and state
 * healthcare budgets, weighted by state population and uninsured need.
 */
export function computeHealthcareCoverageDemand(input: {
  federalBudgets: readonly FederalHealthcareBudgetInput[];
  states: readonly StateHealthcareCoverageInput[];
  turnsPerYear: number;
  /** Optional scale multiplier (0..1) when phasing in. Defaults to 1. */
  share?: number;
}): HealthcareCoverageResult {
  if (!Number.isFinite(input.turnsPerYear) || input.turnsPerYear <= 0)
    throw new Error("Invalid turns per year");
  const share = Math.min(1, Math.max(0, input.share ?? 1));
  const privateAccessFactorByState = new Map<string, number>();
  const publicLinesByCountry = new Map<string, PublicPurchaseLine[]>();
  const byState: HealthcareCoverageResult["byState"] = [];

  const statesByCountry = new Map<string, StateHealthcareCoverageInput[]>();
  for (const s of [...input.states].sort((a, b) => (a.stateId < b.stateId ? -1 : 1))) {
    const list = statesByCountry.get(s.countryId) ?? [];
    list.push(s);
    statesByCountry.set(s.countryId, list);
  }

  const federalByCountry = new Map<string, FederalHealthcareBudgetInput>();
  for (const f of input.federalBudgets) federalByCountry.set(f.countryId, f);

  const countries = new Set([...statesByCountry.keys(), ...federalByCountry.keys()]);
  for (const countryId of [...countries].sort()) {
    const countryStates = statesByCountry.get(countryId) ?? [];
    const federal = federalByCountry.get(countryId);
    const scale = Math.max(0, finiteNonNegative(federal?.effectiveScale));
    const federalPerTurn =
      (finiteNonNegative(federal?.federalHealthcareAnnualAnchor) / input.turnsPerYear) *
      scale *
      share;

    const weights = countryStates.map((s) => {
      const pop = Math.max(1, finiteNonNegative(s.population));
      const u = uninsuredFractionOf(s.uninsuredRatePct);
      return { state: s, u, needWeight: pop * (1 + FEDERAL_UNINSURED_NEED_WEIGHT * u) };
    });
    const totalNeedWeight = weights.reduce((sum, w) => sum + w.needWeight, 0);

    const lines: PublicPurchaseLine[] = [];
    let countryPharma = 0;

    for (const { state, u, needWeight } of weights) {
      const accessBase = privateHealthcareAccessFactor(state.uninsuredRatePct);
      // Blend toward the access factor as the consumer-economy share phases in.
      const privateAccessFactor = 1 + (accessBase - 1) * share;
      privateAccessFactorByState.set(state.stateId, privateAccessFactor);

      const federalSlice =
        totalNeedWeight > 0 && federalPerTurn > 0
          ? (federalPerTurn * needWeight) / totalNeedWeight
          : 0;
      const stateSlice =
        (finiteNonNegative(state.stateHealthcareAnnualAnchor) / input.turnsPerYear) * scale * share;
      const totalCoverage = federalSlice + stateSlice;

      if (totalCoverage > 0) {
        const servicesSpend = totalCoverage * PUBLIC_HEALTHCARE_SERVICES_SHARE;
        const pharmaSpend = totalCoverage * PUBLIC_HEALTHCARE_PHARMA_SHARE;
        if (servicesSpend > 0) {
          lines.push({
            commodity: "healthcare_services",
            book: `state:${state.stateId}`,
            amountLocal: servicesSpend,
          });
        }
        countryPharma += pharmaSpend;
      }

      byState.push({
        stateId: state.stateId,
        countryId,
        uninsuredFraction: u,
        privateAccessFactor,
        federalCoveragePerTurnAnchor: federalSlice,
        stateCoveragePerTurnAnchor: stateSlice,
        totalCoveragePerTurnAnchor: totalCoverage,
      });
    }

    // Fallback when a country has federal healthcare budget but no state rows.
    if (countryStates.length === 0 && federalPerTurn > 0) {
      countryPharma += federalPerTurn * PUBLIC_HEALTHCARE_PHARMA_SHARE;
    }

    if (countryPharma > 0) {
      lines.push({
        commodity: "pharmaceuticals",
        book: "world",
        amountLocal: countryPharma,
      });
    }

    if (lines.length > 0) publicLinesByCountry.set(countryId, lines);
  }

  return { privateAccessFactorByState, publicLinesByCountry, byState };
}
