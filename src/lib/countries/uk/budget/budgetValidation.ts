import { getCatalog, getCoreCatalog } from "@/lib/politicalLegislation/catalog";
import { UK_LAWS } from "@/lib/countries/uk/data/ukLaws";

/**
 * Pure validation for a UK Budget.
 * No DB, no side effects; reused by the API and the vote path.
 */

/**
 * Real UK tax lever ids the annual Budget can compile. These come from the
 * political-law catalog rather than the raw law book: the catalog expands the
 * consolidated income-tax law into its separate low, middle and high
 * income-tax and capital-gains levers, and those expanded ids are the
 * legislation types the bill pipeline resolves against. Sending the
 * unexpanded `uk.tax.incomeTax` id validated here but then failed to compile.
 */
const UK_TAX_LAWS = getCatalog("UK").filter((law) => law.kind === "tax" && law.taxPolicy);
export const UK_TAX_LEVER_IDS = new Set(UK_TAX_LAWS.map((law) => law.id));
const UK_TAX_LAWS_BY_ID = new Map(UK_TAX_LAWS.map((law) => [law.id, law]));

/** Consolidated income-tax law ids that only exist as separate tier levers. */
const LEGACY_INCOME_TAX_IDS = new Set(
  getCoreCatalog("UK")
    .filter((law) => law.taxPolicy?.taxType === "incomeTax")
    .map((law) => law.id)
);

export const LEGACY_INCOME_TAX_ERROR =
  "Choose a separate low, middle, or high income-tax provision.";

/** True when a lever id is a consolidated income-tax law that must be split by tier. */
export function isLegacyIncomeTaxLever(leverId: string): boolean {
  return LEGACY_INCOME_TAX_IDS.has(leverId);
}

export interface ValidationResult {
  ok: boolean;
  error?: string;
}

export function validateTaxRates(rates: Record<string, number>): ValidationResult {
  for (const [leverId, rate] of Object.entries(rates)) {
    const law = UK_TAX_LAWS_BY_ID.get(leverId);
    if (!law?.taxPolicy) {
      if (LEGACY_INCOME_TAX_IDS.has(leverId)) {
        return { ok: false, error: LEGACY_INCOME_TAX_ERROR };
      }
      return { ok: false, error: `unknown tax lever: ${leverId}` };
    }
    const { minRate, maxRate, step } = law.taxPolicy;
    if (!Number.isFinite(rate) || rate < minRate || rate > maxRate) {
      return { ok: false, error: `invalid rate for ${leverId}` };
    }
    const gridSteps = (rate - minRate) / step;
    if (Math.abs(gridSteps - Math.round(gridSteps)) > 1e-9) {
      return { ok: false, error: `${leverId} must move in steps of ${step}` };
    }
  }
  return { ok: true };
}

export function validateProgramLevels(levels: Record<string, number>): ValidationResult {
  const lawsById = new Map(UK_LAWS.map((law) => [law.id, law]));
  for (const [lawId, level] of Object.entries(levels)) {
    const law = lawsById.get(lawId);
    if (!law || law.kind === "tax" || law.allowedScope === "regional") {
      return { ok: false, error: `unknown UK national programme: ${lawId}` };
    }
    if (!Number.isInteger(level) || level < 0 || level > 4) {
      return { ok: false, error: `${law.title} level must be between 0 and 4` };
    }
  }
  return { ok: true };
}

export function validateBudget(args: {
  taxRates: Record<string, number>;
  programLevels: Record<string, number>;
}): ValidationResult {
  const tax = validateTaxRates(args.taxRates);
  if (!tax.ok) return tax;
  return validateProgramLevels(args.programLevels);
}
