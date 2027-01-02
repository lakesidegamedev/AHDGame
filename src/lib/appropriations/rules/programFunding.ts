import { supplyPercent, supplyStatus, type SupplyState } from "../rules";
import { nationalAnnualSecurityProgram } from "@/lib/countries/us/appropriations";
import { usesNationalOmnibus } from "./countryBudgetProfile";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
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

const HEALTHCARE_RESET_FAMILY_IDS: ReadonlySet<string> = new Set([
  "L16",
  "L17",
  "L18",
  "L19",
  "L20",
  "L21",
  "L51",
]);

const EDUCATION_RESET_FAMILY_IDS: ReadonlySet<string> = new Set([
  "L10",
  "L11",
  "L12",
  "L13",
  "L14",
]);

function isResetFamilyId(id: string): boolean {
  return (
    id.length === 3 &&
    id.charCodeAt(0) === 76 &&
    id.charCodeAt(1) >= 48 &&
    id.charCodeAt(1) <= 57 &&
    id.charCodeAt(2) >= 48 &&
    id.charCodeAt(2) <= 57
  );
}

/** Consumer-market accounts for reviewed programs with a separately booked annual allocation. */
export function fundedProgramCategory(familyId: string): string {
  if (familyId === "L01" || familyId === "L02") return "welfare";
  if (HEALTHCARE_RESET_FAMILY_IDS.has(familyId)) return "healthcare";
  if (EDUCATION_RESET_FAMILY_IDS.has(familyId)) return "education";
  if (familyId === "L26") return "publicTransit";
  return "resetLegislation";
}

const benefitCategories = new Set([
  "socialSecurity",
  "pensions",
  "welfare",
  "incomeSecurity",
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

const DISCRETIONARY_ADMIN_FRAGMENTS: readonly string[] = [
  "admin",
  "enforcement",
  "research",
  "outreach",
  "construction",
  "integrity",
];

const STANDING_BENEFIT_SEQUENCES: readonly (readonly string[])[] = [
  ["social", "security"],
  ["social", "insurance"],
  ["pension"],
  ["pensions"],
  ["medicare"],
  ["medicaid"],
  ["universal", "care"],
  ["health", "insurance"],
  ["medical", "insurance"],
  ["nhs", "funding"],
  ["federal", "healthcare", "funding"],
  ["universal", "credit"],
  ["food", "assistance"],
  ["cash", "assistance"],
  ["direct", "payments"],
  ["unemployment", "benefits"],
  ["child", "benefit"],
];

function isDelimiterChar(code: number): boolean {
  return code === 46 || code === 95 || code === 58 || code === 45; // . _ : -
}

function isLowerAscii(code: number): boolean {
  return code >= 97 && code <= 122;
}

function isUpperAscii(code: number): boolean {
  return code >= 65 && code <= 90;
}

function tokenizeProgramId(raw: string): { normalized: string; tokens: string[] } {
  const parts: string[] = [];
  let current = "";
  let prevCode = -1;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (isDelimiterChar(code)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      prevCode = code;
      continue;
    }
    if (isUpperAscii(code) && isLowerAscii(prevCode) && current) {
      parts.push(current);
      current = String.fromCharCode(code + 32);
    } else {
      current += isUpperAscii(code) ? String.fromCharCode(code + 32) : raw[i]!;
    }
    prevCode = code;
  }
  if (current) parts.push(current);
  return { normalized: parts.join("_"), tokens: parts };
}

function matchesTokenSequence(tokens: readonly string[], sequence: readonly string[]): boolean {
  if (sequence.length > tokens.length) return false;
  for (let start = 0; start <= tokens.length - sequence.length; start++) {
    let matched = true;
    for (let offset = 0; offset < sequence.length; offset++) {
      if (tokens[start + offset] !== sequence[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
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
  const { normalized, tokens } = tokenizeProgramId(legislationTypeId);
  if (DISCRETIONARY_ADMIN_FRAGMENTS.some((fragment) => normalized.includes(fragment))) return false;
  if (benefitCategories.has(budgetCategory)) return true;
  return STANDING_BENEFIT_SEQUENCES.some((sequence) => matchesTokenSequence(tokens, sequence));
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
  const reset = isResetFamilyId(id);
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

/**
 * Supply that limits the cash a national treasury pays out. Programmes are still paid in full in an
 * annual-appropriation country whose cabinet sets the limits or whose legislature has voted none,
 * so payments and borrowing must both resolve it here.
 */
export function treasuryFiscalSupply(
  countryId: string | undefined,
  state: SupplyState | undefined,
  turn: number,
  start: number | null,
  cabinetOwnsFunding: boolean
): FiscalSupply | undefined {
  if (
    countryId &&
    isAnnualAppropriationCountry(countryId) &&
    (cabinetOwnsFunding || !state?.grants.length)
  )
    return undefined;
  return fiscalSupply(countryId, state, turn, start, "national");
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
  return deliveryCategories(byCategory, lines, supply);
}

// Group the plan and the current authority by the same service, including redirected programmes.
function deliveryCategories(
  byCategory: Readonly<Record<string, number>>,
  lines: readonly SupplyBudgetLine[] | undefined,
  supply?: FiscalSupply
) {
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

export interface EffectiveSpendingBudget {
  countryId?: string;
  spending?: { byCategory?: Record<string, number>; supplyPrograms?: SupplyBudgetLine[] };
  authorizedSpending?: { byCategory?: Record<string, number>; supplyPrograms?: SupplyBudgetLine[] };
  legislativeSupply?: SupplyState;
  regionalProgramSettlements?: Record<string, RegionalSupplyRow>;
}

/**
 * Single source of truth for effective category spending after legislative supply.
 * Uses authorizedSpending (unmodified baseline) + supply programs whenever supply is active,
 * falling back cleanly to booked spending.byCategory before appropriations activate.
 */
export function effectiveByCategory(
  budget: EffectiveSpendingBudget,
  turn: number,
  start: number | null,
  level: "national" | "regional" = "national"
): Record<string, number> {
  const booked = budget.spending?.byCategory ?? {};
  const countryId = budget.countryId ?? (level === "regional" ? "US" : undefined);
  const supply = fiscalSupply(countryId, budget.legislativeSupply, turn, start, level);
  if (!supply) return booked;
  const authorized = budget.authorizedSpending?.byCategory ?? booked;
  const lines =
    level === "regional" && budget.regionalProgramSettlements
      ? Object.values(budget.regionalProgramSettlements).map(regionalSupplyLine)
      : (budget.authorizedSpending?.supplyPrograms ?? budget.spending?.supplyPrograms);
  return suppliedCategories(authorized, lines, supply);
}

/** Annual spending allowed by the vote. Cash paid is reported by the treasury separately. */
export function nationalServiceFunding(
  budget: EffectiveSpendingBudget,
  turn: number,
  start: number | null
) {
  const supply = fiscalSupply(budget.countryId, budget.legislativeSupply, turn, start, "national");
  if (!supply || !budget.spending?.byCategory) return undefined;
  const planned = deliveryCategories(
    budget.authorizedSpending?.byCategory ?? budget.spending.byCategory,
    budget.authorizedSpending?.supplyPrograms ?? budget.spending.supplyPrograms
  );
  const available = effectiveByCategory(budget, turn, start, "national");
  const lines = Object.entries(planned)
    .flatMap(([category, amount]) => {
      const limit = available[category];
      if (!(amount > 0) || !Number.isFinite(amount) || !Number.isFinite(limit) || limit < 0)
        return [];
      return [{ category, planned: amount, available: limit }];
    })
    .sort(
      (a, b) =>
        Math.abs(b.available - b.planned) - Math.abs(a.available - a.planned) ||
        b.planned - a.planned
    );
  if (!lines.length) return undefined;
  const { status } = supplyStatus(budget.legislativeSupply, turn, start, supply.fiscalStart);
  return { turn, status, lines };
}
