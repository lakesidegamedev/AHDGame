import { supplyPercent, type SupplyState } from "../rules";
import { nationalAnnualSecurityProgram } from "./usAppropriations";
import { usesNationalOmnibus } from "./countryBudgetProfile";
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import type { CountryId } from "@/lib/constants/countriesCore";
import { enactedLawFundingControl } from "@/lib/resetLegislation/rules/fundingControl";
import type { LawChoice } from "@/lib/resetLegislation/rules/eligibility";

export interface SupplyBudgetLine {
  programId: string;
  category: string;
  deliveryCategory?: string;
  annual: number;
  protected: boolean;
}

export function scaledSupplyPrograms(
  lines: readonly SupplyBudgetLine[] | undefined,
  ratio: number
) {
  return lines
    ? { supplyPrograms: lines.map((line) => ({ ...line, annual: line.annual * ratio })) }
    : {};
}

/** Consumer-market accounts for reviewed programs with a separately booked annual allocation. */
export function fundedProgramCategory(familyId: string): string {
  if (familyId === "L01" || familyId === "L02") return "welfare";
  if (/^L(?:1[6-9]|2[01]|51)$/.test(familyId)) return "healthcare";
  if (/^L1[0-4]$/.test(familyId)) return "education";
  if (familyId === "L26") return "publicTransit";
  return "resetLegislation";
}

const benefitCategories = new Set([
  "socialSecurity",
  "pensions",
  "welfare",
  "unemployment",
  "publicAssistance",
  "cashAssistance",
  "directPayments",
  "ubi",
  "medicare",
  "medicaid",
  "debtInterest",
]);

export function externalSupplyProgram(legislationTypeId: string, budgetCategory = "") {
  return (
    ["defense", "defence", "military", "intelligence"].includes(budgetCategory) ||
    legislationTypeId === "L48" ||
    legislationTypeId === "L53"
  );
}

/** A statutory transfer keeps its entitlement. Annual administration and new facilities need supply. */
export function legacyProgramProtected(
  legislationTypeId: string,
  budgetCategory = "",
  fundingSemantics?: string
): boolean {
  if (
    fundingSemantics === "standing_mandatory" ||
    externalSupplyProgram(legislationTypeId, budgetCategory)
  )
    return true;
  const id = legislationTypeId.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  if (/(?:admin|enforcement|research|outreach|construction|integrity)/.test(id)) return false;
  const benefit =
    /(?:^|[._:-])(?:social_security|social_insurance|pensions?|medicare|medicaid|universal_care|health_insurance|medical_insurance|nhs_funding|federal_healthcare_funding|universal_credit|food_assistance|cash_assistance|direct_payments|unemployment_benefits|child_benefit)(?:[._:-]|$)/;
  return benefit.test(id) || benefitCategories.has(budgetCategory);
}

export interface RegionalSupplyRow {
  legislationTypeId: string;
  policyOptionId: string;
  authorizedCost: number;
  budgetCategory?: string;
  supplyProgramId?: string;
  standingSupply?: boolean;
}

export function regionalSupplyLine(row: RegionalSupplyRow): SupplyBudgetLine {
  const id = row.legislationTypeId;
  const openingCategory = id.startsWith("opening-services:")
    ? id.slice("opening-services:".length)
    : undefined;
  const reset = /^L\d\d$/.test(id);
  const category = row.budgetCategory ?? openingCategory ?? (reset ? "resetLegislation" : "other");
  const resetControl =
    reset && ROW_CHOICES.has(row.policyOptionId)
      ? enactedLawFundingControl({
          familyId: id,
          choice: row.policyOptionId as LawChoice,
          annualAllocation: row.authorizedCost,
        })
      : undefined;
  const protectedProgram =
    row.supplyProgramId && row.standingSupply !== undefined
      ? row.standingSupply
      : row.standingSupply === true ||
        (resetControl !== undefined && resetControl !== "adjustable") ||
        (openingCategory !== undefined && (category === "healthcare" || category === "health")) ||
        legacyProgramProtected(id, category);
  return {
    programId: row.supplyProgramId ?? id,
    category,
    ...(category === "resetLegislation" && reset
      ? { deliveryCategory: fundedProgramCategory(id) }
      : {}),
    annual: row.authorizedCost,
    protected: protectedProgram,
  };
}

const ROW_CHOICES: ReadonlySet<string> = new Set([
  "far_left",
  "center_left",
  "center",
  "center_right",
  "far_right",
  "leave_to_states",
]);

export interface FiscalSupply {
  countryId?: CountryId;
  usFederal?: boolean;
  nationalOmnibus?: boolean;
  state?: SupplyState;
  turn: number;
  start: number;
  fiscalStart: number;
}

export function fiscalSupply(
  countryId: string | undefined,
  state: SupplyState | undefined,
  turn: number,
  start: number | null,
  level?: "national" | "regional"
): FiscalSupply | undefined {
  if (start === null || turn < start || !countryId || !Object.hasOwn(COUNTRY_CONFIGS, countryId))
    return undefined;
  const national = level === "national" && usesNationalOmnibus({ countryId });
  return {
    countryId: countryId as CountryId,
    state,
    turn,
    start,
    fiscalStart: COUNTRY_CONFIGS[countryId as CountryId].fiscalYearStartTurnInYear,
    usFederal: national,
    nationalOmnibus: national,
  };
}

export function hasStandingProgramSupply(
  supply: FiscalSupply | undefined,
  id: string,
  protectedProgram: boolean
): boolean {
  const national = supply?.nationalOmnibus ?? supply?.usFederal;
  return protectedProgram && !(national && nationalAnnualSecurityProgram(id, supply?.countryId));
}

export function programPercent(
  supply: FiscalSupply | undefined,
  id: string,
  protectedProgram: boolean
) {
  return supply
    ? supplyPercent(
        supply.state,
        supply.turn,
        supply.start,
        supply.fiscalStart,
        id,
        hasStandingProgramSupply(supply, id, protectedProgram)
      )
    : 100;
}

export function standingSupplyCategory(category: string) {
  return (
    category === "programmes" ||
    category === "healthcare" ||
    category === "health" ||
    legacyProgramProtected(category, category)
  );
}

export function residualSupplyCategories(
  byCategory: Readonly<Record<string, number>>,
  lines: readonly SupplyBudgetLine[] | undefined
) {
  const remaining = { ...byCategory };
  for (const line of lines ?? []) {
    remaining[line.category] = (remaining[line.category] ?? 0) - Math.max(0, line.annual);
  }
  return remaining;
}

/** Keep debt service and other separately booked obligations in the treasury's total. */
export function suppliedSpendingTotal(
  spending:
    | { total: number; byCategory?: Record<string, number>; supplyPrograms?: SupplyBudgetLine[] }
    | undefined,
  supply: FiscalSupply | undefined
): number {
  const total = spending?.total ?? 0;
  if (!supply) return total;
  const booked = spending?.byCategory ?? {};
  const funded = suppliedCategories(booked, spending?.supplyPrograms, supply);
  return (
    total +
    Object.entries(funded).reduce(
      (delta, [category, amount]) => delta + amount - (booked[category] ?? 0),
      0
    )
  );
}

/** Resolve booked categories from their unmodified authorizations, preserving credits and standing benefits. */
export function suppliedCategories(
  byCategory: Readonly<Record<string, number>>,
  lines: readonly SupplyBudgetLine[] | undefined,
  supply: FiscalSupply | undefined
): Record<string, number> {
  if (!supply) return byCategory;
  const remaining = residualSupplyCategories(byCategory, lines);
  const out: Record<string, number> = {};
  for (const line of lines ?? []) {
    const amount = Math.max(0, line.annual);
    const delivered = line.deliveryCategory ?? line.category;
    out[delivered] =
      (out[delivered] ?? 0) +
      (amount * programPercent(supply, line.programId, line.protected)) / 100;
  }
  for (const [category, amount] of Object.entries(remaining)) {
    const standing = amount <= 0 || standingSupplyCategory(category);
    out[category] =
      (out[category] ?? 0) + (amount * programPercent(supply, category, standing)) / 100;
  }
  if (out.health !== undefined && out.healthcare !== undefined) {
    out.healthcare += out.health;
    out.health = 0;
  }
  return out;
}
