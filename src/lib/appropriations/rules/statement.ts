import { annualProgramFundingRequest } from "@/lib/resetFinance/rules/programRequest";
import {
  fiscalPeriod,
  renewalPercent,
  supplyPercent,
  type SupplyPlan,
  type SupplyState,
} from "../rules";

import { statementForUSAppropriation } from "./usAppropriations";

export type StatementBasis =
  "national-budget" | "department-authority" | "state-budget" | "regional-budget";
export type StatementKind =
  "annual" | "standing" | "external" | "credit" | "unitemized" | "unpriced";
export type StatementSource = "program" | "category" | "obligation" | "reconciliation" | "unpriced";

export interface StatementInputLine {
  id: string;
  programId: string | null;
  title: string;
  category: string;
  kind: StatementKind;
  source: StatementSource;
  baselineAnnual: number | null;
  fixed: boolean;
  roundAnnual?: boolean;
  departmentRequest?: boolean;
}

export interface SupplyStatementLine extends StatementInputLine {
  editable: boolean;
  currentPercent: number | null;
  currentPeriodPercent: number | null;
  nextPeriodPercent: number | null;
  proposedPercent: number | null;
  currentAnnual: number | null;
  proposedAnnual: number | null;
}

export interface StatementBook {
  basis: StatementBasis;
  baselineTotal: number | null;
  lines: StatementInputLine[];
  bookedReference?: { total: number | null; lines: { title: string; annual: number }[] };
}

export interface SupplyStatement {
  currencyCode: string;
  asOfTurn: number;
  periodStart: number;
  nextPeriodStart: number;
  currentFiscalYear: number | null;
  fiscalYear: number | null;
  proposalPeriodStart: number | null;
  basis: StatementBasis;
  complete: boolean;
  baselineTotal: number | null;
  currentTotal: number | null;
  proposedTotal: number | null;
  unpricedChanges: boolean;
  lines: SupplyStatementLine[];
  bookedReference: NonNullable<StatementBook["bookedReference"]> | null;
}

export interface StatementProgram {
  programId: string;
  title: string;
  protected: boolean;
}

export function statementLabel(key: string): string {
  const spaced = key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[._:-]+/g, " ")
    .trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function atRate(line: StatementInputLine, percent: number): number | null {
  if (line.baselineAnnual === null) return null;
  if (line.fixed || percent === 100) return line.baselineAnnual;
  if (line.departmentRequest) return annualProgramFundingRequest(line.baselineAnnual, percent);
  const amount = (line.baselineAnnual * percent) / 100;
  return line.roundAnnual ? Math.round(amount) : amount;
}

// Work from the exact recorded total, so a neutral schedule preserves it down to the last unit.
function fundedTotal(
  baseline: number | null,
  lines: SupplyStatementLine[],
  field: "currentAnnual" | "proposedAnnual"
) {
  if (baseline === null) return null;
  return (
    baseline +
    lines.reduce((delta, line) => delta + ((line[field] ?? 0) - (line.baselineAnnual ?? 0)), 0)
  );
}

export function buildSupplyStatement(input: {
  book: StatementBook;
  programs?: readonly StatementProgram[];
  currencyCode: string;
  fiscalYear: number | null;
  state?: SupplyState;
  turn: number;
  startTurn: number | null;
  fiscalStart: number;
}): SupplyStatement {
  const { book, turn, state, startTurn, fiscalStart } = input;
  const period = fiscalPeriod(turn, fiscalStart);
  const programs = new Map(input.programs?.map((p) => [p.programId, p]));
  const bookedIds = new Set(book.lines.map((l) => l.programId));
  const raw = [...book.lines];
  for (const p of programs.values()) {
    if (bookedIds.has(p.programId)) continue;
    raw.push({
      id: "unpriced:" + p.programId,
      programId: p.programId,
      title: p.title,
      category: "Programs without a separate booked amount",
      kind: "unpriced",
      source: "unpriced",
      baselineAnnual: null,
      fixed: p.protected,
    });
  }
  const lines = raw.map((line): SupplyStatementLine => {
    const id = line.programId;
    const program = id ? programs.get(id) : undefined;
    const percent = id ? supplyPercent(state, turn, startTurn, fiscalStart, id, line.fixed) : 100;
    const currentAnnual = atRate(line, percent);
    return {
      ...line,
      title: line.source === "program" && program?.title ? program.title : line.title,
      editable:
        !!id &&
        !line.fixed &&
        line.kind !== "credit" &&
        (input.programs === undefined || (!!program && !program.protected)),
      currentPercent: percent,
      proposedPercent: percent,
      currentPeriodPercent: id
        ? renewalPercent(state, period.periodStart, turn, id, line.fixed)
        : 100,
      nextPeriodPercent: id
        ? renewalPercent(state, period.nextPeriodStart, turn, id, line.fixed)
        : 100,
      currentAnnual,
      proposedAnnual: currentAnnual,
    };
  });
  const currentTotal = fundedTotal(book.baselineTotal, lines, "currentAnnual");
  return {
    ...period,
    currencyCode: input.currencyCode,
    asOfTurn: turn,
    fiscalYear: input.fiscalYear,
    currentFiscalYear: input.fiscalYear,
    proposalPeriodStart: null,
    basis: book.basis,
    complete: book.baselineTotal !== null,
    baselineTotal: book.baselineTotal,
    currentTotal,
    proposedTotal: currentTotal,
    unpricedChanges: false,
    lines,
    bookedReference: book.bookedReference ?? null,
  };
}

export function projectSupplyStatement(
  statement: SupplyStatement,
  plan: SupplyPlan
): SupplyStatement {
  if (plan.packageId) statement = statementForUSAppropriation(statement, plan.packageId);
  const next = plan.periodStart === statement.nextPeriodStart;
  const amendments = new Map(
    plan.kind === "annual" ? plan.lines.map((l) => [l.programId, l.percent]) : []
  );
  let unpricedChanges = false;
  const lines = statement.lines.map((line) => {
    const renewal = (next ? line.nextPeriodPercent : line.currentPeriodPercent) ?? 100;
    const percent = line.fixed
      ? 100
      : ((line.programId ? amendments.get(line.programId) : undefined) ?? renewal);
    if (line.baselineAnnual === null && percent !== line.currentPercent) unpricedChanges = true;
    return { ...line, proposedPercent: percent, proposedAnnual: atRate(line, percent) };
  });
  return {
    ...statement,
    lines,
    proposalPeriodStart: plan.periodStart,
    unpricedChanges,
    fiscalYear:
      statement.currentFiscalYear === null ? null : statement.currentFiscalYear + Number(next),
    proposedTotal: fundedTotal(statement.baselineTotal, lines, "proposedAnnual"),
  };
}
