import {
  externalSupplyProgram,
  regionalSupplyLine,
  residualSupplyCategories,
  standingSupplyCategory,
  type RegionalSupplyRow,
  type SupplyBudgetLine,
} from "./programFunding";
import { nationalAnnualSecurityProgram } from "@/lib/countries/us/appropriations";
import { statementLabel, type StatementBook, type StatementInputLine } from "./statement";

export interface StatementSpending {
  total?: number;
  byCategory?: Record<string, number>;
  supplyPrograms?: SupplyBudgetLine[];
  debtInterest?: number;
  stateGrants?: number;
  interestPayments?: number;
  resourceProspecting?: number;
}

const labels: Record<string, string> = {
  programmes: "Other government programs",
  other: "Other services",
  healthcare: "Healthcare",
  resetLegislation: "Legislated programs",
  ubi: "Universal basic income",
  sectorSubsidies: "Sector subsidies",
};

function label(key: string) {
  return labels[key] ?? statementLabel(key);
}

function fixed(id: string, title: string, amount: number, category: string): StatementInputLine {
  return {
    id,
    programId: null,
    title,
    category,
    baselineAnnual: amount,
    fixed: true,
    kind: amount < 0 ? "credit" : "standing",
    source: "obligation",
  };
}

function programLine(line: SupplyBudgetLine, i: number, roundAnnual: boolean): StatementInputLine {
  const external = externalSupplyProgram(line.programId, line.category);
  return {
    id: "program:" + line.category + ":" + line.programId + ":" + i,
    programId: line.programId,
    title: statementLabel(line.programId),
    category: label(line.category),
    kind: external ? "external" : line.protected ? "standing" : "annual",
    source: "program",
    baselineAnnual: Math.max(0, line.annual),
    fixed: external || line.protected,
    roundAnnual,
  };
}

// Suppress addition-order noise while retaining genuine signed budget adjustments.
function negligibleDifference(amount: number, reference: number, terms: number) {
  const tolerance = Math.min(
    0.005,
    Math.max(1, Math.abs(reference)) * Number.EPSILON * Math.max(1, terms)
  );
  return Math.abs(amount) <= tolerance;
}

function categoryLines(spending: StatementSpending, programs: SupplyBudgetLine[]) {
  const byCategory = spending.byCategory ?? {};
  const rows = programs.map((p, i) => programLine(p, i, false));
  const itemized = new Set(programs.map((p) => p.category));
  for (const [key, amount] of Object.entries(residualSupplyCategories(byCategory, programs))) {
    if (itemized.has(key) && negligibleDifference(amount, byCategory[key] ?? 0, programs.length))
      continue;
    const external = externalSupplyProgram(key, key);
    const standing = amount <= 0 || standingSupplyCategory(key);
    const aggregate = standing && ["healthcare", "health", "programmes"].includes(key);
    rows.push({
      id: "category:" + key,
      programId: key,
      title: label(key),
      category: label(key),
      baselineAnnual: amount,
      kind:
        amount < 0
          ? "credit"
          : external
            ? "external"
            : aggregate
              ? "unitemized"
              : standing
                ? "standing"
                : "annual",
      source: "category",
      fixed: standing || external,
    });
  }
  return rows;
}

function totalOf(lines: readonly StatementInputLine[]) {
  return lines.reduce((sum, line) => sum + (line.baselineAnnual ?? 0), 0);
}

function reconcile(lines: StatementInputLine[], total: number | null) {
  const difference = total === null ? 0 : total - totalOf(lines);
  if (!negligibleDifference(difference, total ?? 0, lines.length)) {
    lines.push({
      ...fixed(
        "reconciliation",
        difference < 0 ? "Budget reconciliation credit" : "Other booked spending",
        difference,
        "Budget reconciliation"
      ),
      kind: difference < 0 ? "credit" : "unitemized",
      source: "reconciliation",
    });
  }
}

function numberOrNull(amount: number | undefined) {
  return typeof amount === "number" && Number.isFinite(amount) ? amount : null;
}

export function nationalStatementBook(
  spending?: StatementSpending,
  nationalCountryId: string | boolean = false
): StatementBook {
  const lines = spending ? categoryLines(spending, spending.supplyPrograms ?? []) : [];
  const securityCountry =
    typeof nationalCountryId === "string" ? nationalCountryId : nationalCountryId ? "US" : null;
  if (securityCountry) {
    for (const line of lines) {
      if (
        line.source === "program" &&
        line.programId &&
        nationalAnnualSecurityProgram(line.programId, securityCountry)
      ) {
        line.fixed = false;
        line.kind = "annual";
      }
    }
  }
  if (spending?.stateGrants !== undefined) {
    lines.push({
      ...fixed("grants", "Intergovernmental grants", spending.stateGrants, "Grants"),
      kind: "external",
    });
  }
  if (spending?.debtInterest !== undefined) {
    lines.push(fixed("interest", "Debt interest", spending.debtInterest, "Debt service"));
  }
  const baselineTotal = numberOrNull(spending?.total);
  reconcile(lines, baselineTotal);
  return { basis: "national-budget", lines, baselineTotal };
}

interface StateBookInput {
  spending?: StatementSpending;
  authorizedSpending?: StatementSpending;
  regionalProgramSettlements?: Record<string, RegionalSupplyRow>;
  financing?: { annualInterest: number };
}

export function stateStatementBook(state?: StateBookInput): StatementBook {
  const base = state?.authorizedSpending ?? state?.spending;
  const programs = Object.values(state?.regionalProgramSettlements ?? {}).map(regionalSupplyLine);
  const lines = base ? categoryLines(base, programs) : [];
  const interest =
    state?.financing?.annualInterest ?? state?.spending?.interestPayments ?? base?.interestPayments;
  if (interest !== undefined)
    lines.push(fixed("interest", "Debt interest", interest, "Debt service"));
  if (base?.resourceProspecting !== undefined) {
    lines.push({
      ...fixed(
        "prospecting",
        "Resource prospecting",
        base.resourceProspecting,
        "Resource prospecting"
      ),
      kind: "external",
    });
  }
  const total = numberOrNull(base?.total);
  const baselineTotal =
    total === null ? null : total - (base?.interestPayments ?? 0) + (interest ?? 0);
  reconcile(lines, baselineTotal);
  return { basis: "state-budget", baselineTotal, lines };
}

interface RegionalBookInput {
  enactedBillCosts?: number;
  programSettlements?: Record<string, RegionalSupplyRow>;
  subsidyCosts?: number;
  financing?: { annualInterest: number };
  interestPayments?: number;
}

export function regionalStatementBook(region: RegionalBookInput): StatementBook {
  const programs = Object.values(region.programSettlements ?? {}).map(regionalSupplyLine);
  const lines = programs.map((p, i) => programLine(p, i, true));
  const total = numberOrNull(region.enactedBillCosts);
  if (total !== null) {
    const remainder = total - totalOf(lines);
    const subsidies = region.subsidyCosts ?? 0;
    const fixedRemainder = remainder <= 0;
    const addOperations = (id: string, title: string, amount: number) => {
      lines.push({
        id,
        programId: "regionalOperations",
        title,
        category: "Regional operations",
        baselineAnnual: amount,
        fixed: fixedRemainder,
        source: "category",
        kind: amount < 0 ? "credit" : fixedRemainder ? "standing" : "annual",
      });
    };
    if (subsidies) addOperations("regionalSubsidies", "Regional subsidies", subsidies);
    if (remainder !== subsidies || !lines.length) {
      addOperations("regionalOperations", "Other regional operations", remainder - subsidies);
    }
  }
  const interest = region.financing?.annualInterest ?? region.interestPayments;
  if (interest !== undefined)
    lines.push(fixed("interest", "Debt interest", interest, "Debt service"));
  return {
    basis: "regional-budget",
    baselineTotal: total === null ? null : total + (interest ?? 0),
    lines,
  };
}
