import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { annualProgramFundingRequest } from "@/lib/resetFinance/rules/programRequest";
import {
  MAX_SUPPLY_PERCENT,
  OMNIBUS_YEARS,
  clampEconomicEscalationRate,
  escalatedSupplyPercent,
  fiscalPeriod,
  renewalPercent,
  supplyPercent,
  type SupplyEscalation,
  type SupplyPlan,
  type SupplyState,
} from "../rules";
import { appropriationEffectStrength } from "./effectStrength";
import type { ProgramBonusSpec } from "./bonuses";
import { statementForUSAppropriation } from "@/lib/countries/us/appropriations";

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
  domain?: string;
  enactedLevel?: number;
  enactedLevelName?: string;
  description?: string;
  bonuses?: ProgramBonusSpec[];
}

export interface SupplyStatementLine extends StatementInputLine {
  editable: boolean;
  currentPercent: number | null;
  currentPeriodPercent: number | null;
  nextPeriodPercent: number | null;
  proposedPercent: number | null;
  currentAnnual: number | null;
  proposedAnnual: number | null;
  yearFourPercent?: number | null;
  yearFourAnnual?: number | null;
  proposedEffectStrength?: number | null;
  cancelled?: boolean;
}

export interface OmnibusYearProjection {
  yearIndex: number;
  yearNumber: number;
  fiscalYear: number | null;
  periodStart: number;
  annualTotal: number | null;
  deltaFromYearOne: number | null;
}

export interface OmnibusScheduleSummary {
  years: OmnibusYearProjection[];
  durationYears?: number;
  fourYearTotal: number | null;
  escalation: SupplyEscalation;
  economicRateUsed: number | null;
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
  economicEscalationRate?: number | null;
  multiYearSchedule?: OmnibusScheduleSummary | null;
  lines: SupplyStatementLine[];
  bookedReference: NonNullable<StatementBook["bookedReference"]> | null;
}

export interface StatementProgram {
  programId: string;
  title: string;
  protected: boolean;
}

export function statementLabel(key: string): string {
  const parts: string[] = [];
  let current = "";
  let prevCode = -1;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    const isSep = code === 46 || code === 95 || code === 58 || code === 45; // . _ : -
    if (isSep) {
      if (current) {
        parts.push(current);
        current = "";
      }
      prevCode = code;
      continue;
    }
    const isUpper = code >= 65 && code <= 90;
    const prevLowerOrDigit =
      (prevCode >= 97 && prevCode <= 122) || (prevCode >= 48 && prevCode <= 57);
    if (isUpper && prevLowerOrDigit && current) {
      parts.push(current);
      current = key[i]!;
    } else {
      current += key[i]!;
    }
    prevCode = code;
  }
  if (current) parts.push(current);
  const spaced = parts.join(" ").trim();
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
  lines: ReadonlyArray<{ baselineAnnual: number | null; amount: number | null }>
) {
  if (baseline === null) return null;
  return (
    baseline +
    lines.reduce((delta, line) => delta + ((line.amount ?? 0) - (line.baselineAnnual ?? 0)), 0)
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
  presidentialAnchorTurn?: number;
  electionCycleTurns?: number;
  economicEscalationRate?: number | null;
}): SupplyStatement {
  const { book, turn, state, startTurn, fiscalStart, presidentialAnchorTurn, electionCycleTurns } =
    input;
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
    const percent = id
      ? supplyPercent(
          state,
          turn,
          startTurn,
          fiscalStart,
          id,
          line.fixed,
          presidentialAnchorTurn,
          electionCycleTurns
        )
      : 100;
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
      proposedEffectStrength: line.fixed ? 1 : appropriationEffectStrength(percent / 100),
    };
  });
  const currentTotal = fundedTotal(
    book.baselineTotal,
    lines.map((line) => ({ baselineAnnual: line.baselineAnnual, amount: line.currentAnnual }))
  );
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
    ...(input.economicEscalationRate !== undefined
      ? { economicEscalationRate: input.economicEscalationRate }
      : {}),
    lines,
    bookedReference: book.bookedReference ?? null,
  };
}

export function projectSupplyStatement(
  statement: SupplyStatement,
  plan: SupplyPlan,
  options?: { economicEscalationRate?: number | null }
): SupplyStatement {
  if (plan.packageId) statement = statementForUSAppropriation(statement, plan.packageId);
  const next = plan.periodStart === statement.nextPeriodStart;
  const isOmnibus = plan.kind === "omnibus";
  const durationYears = isOmnibus ? (plan.durationYears ?? OMNIBUS_YEARS) : 1;
  const escalation: SupplyEscalation = isOmnibus
    ? (plan.escalation ?? { mode: "none" })
    : { mode: "none" };
  const rawEconomicRate =
    options?.economicEscalationRate !== undefined
      ? options.economicEscalationRate
      : statement.economicEscalationRate;
  const economicRateUsed =
    typeof rawEconomicRate === "number" && Number.isFinite(rawEconomicRate)
      ? clampEconomicEscalationRate(rawEconomicRate)
      : null;
  const grantPreview = isOmnibus
    ? {
        periodStart: plan.periodStart,
        durationYears,
        escalation,
        baselineEconomicRate: economicRateUsed ?? 0,
      }
    : undefined;
  const overrides = new Map(
    plan.kind === "annual" || plan.kind === "omnibus"
      ? plan.lines.map((l) => [l.programId, l.percent])
      : []
  );
  const cancelledSet = new Set(plan.kind === "omnibus" ? (plan.cancelledPrograms ?? []) : []);
  let unpricedChanges = false;
  const baseFiscalYear =
    statement.currentFiscalYear === null ? null : statement.currentFiscalYear + Number(next);
  const lines = statement.lines.map((line) => {
    const renewal = (next ? line.nextPeriodPercent : line.currentPeriodPercent) ?? 100;
    const isCancelled = !line.fixed && line.programId !== null && cancelledSet.has(line.programId);
    const percent = line.fixed
      ? 100
      : isCancelled
        ? 0
        : ((line.programId ? overrides.get(line.programId) : undefined) ?? renewal);
    if (line.baselineAnnual === null && percent !== line.currentPercent) unpricedChanges = true;
    const yearFourPercent =
      isOmnibus && !line.fixed
        ? isCancelled
          ? 0
          : escalatedSupplyPercent(
              percent,
              grantPreview,
              plan.periodStart + (durationYears - 1) * TURNS_PER_YEAR,
              MAX_SUPPLY_PERCENT
            )
        : isOmnibus
          ? 100
          : undefined;
    return {
      ...line,
      proposedPercent: percent,
      proposedAnnual: isCancelled ? 0 : atRate(line, percent),
      proposedEffectStrength: line.fixed
        ? 1
        : isCancelled
          ? 0
          : appropriationEffectStrength(percent / 100),
      ...(isCancelled ? { cancelled: true } : { cancelled: false }),
      ...(isOmnibus && yearFourPercent !== undefined
        ? { yearFourPercent, yearFourAnnual: isCancelled ? 0 : atRate(line, yearFourPercent) }
        : {}),
    };
  });
  const proposedTotal = fundedTotal(
    statement.baselineTotal,
    lines.map((line) => ({ baselineAnnual: line.baselineAnnual, amount: line.proposedAnnual }))
  );

  let multiYearSchedule: OmnibusScheduleSummary | null = null;
  if (isOmnibus) {
    const roundCents = (value: number) => Math.round(value * 100) / 100;
    const roundedYearOne = proposedTotal === null ? null : roundCents(proposedTotal);
    const years: OmnibusYearProjection[] = [];
    for (let yearIndex = 0; yearIndex < durationYears; yearIndex++) {
      const yearPeriodStart = plan.periodStart + yearIndex * TURNS_PER_YEAR;
      const annualTotal = fundedTotal(
        statement.baselineTotal,
        lines.map((line) => {
          const yearPercent = line.fixed
            ? 100
            : escalatedSupplyPercent(
                line.proposedPercent ?? 100,
                grantPreview,
                yearPeriodStart,
                MAX_SUPPLY_PERCENT
              );
          return {
            baselineAnnual: line.baselineAnnual,
            amount: atRate(line, yearPercent),
          };
        })
      );
      const roundedAnnualTotal = annualTotal === null ? null : roundCents(annualTotal);
      years.push({
        yearIndex,
        yearNumber: yearIndex + 1,
        fiscalYear: baseFiscalYear === null ? null : baseFiscalYear + yearIndex,
        periodStart: yearPeriodStart,
        annualTotal: roundedAnnualTotal,
        deltaFromYearOne:
          roundedAnnualTotal === null || roundedYearOne === null
            ? null
            : roundCents(roundedAnnualTotal - roundedYearOne),
      });
    }
    const fourYearTotal = years.every((entry) => entry.annualTotal !== null)
      ? years.reduce((sum, entry) => sum + Math.round((entry.annualTotal ?? 0) * 100), 0) / 100
      : null;
    multiYearSchedule = {
      years,
      durationYears,
      fourYearTotal,
      escalation,
      economicRateUsed: escalation.mode === "economic" ? (economicRateUsed ?? 0) : null,
    };
  }

  return {
    ...statement,
    lines,
    proposalPeriodStart: plan.periodStart,
    unpricedChanges,
    fiscalYear: baseFiscalYear,
    proposedTotal,
    multiYearSchedule,
  };
}
