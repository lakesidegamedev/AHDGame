import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import {
  US_APPROPRIATIONS,
  isUSAppropriationId,
  usAppropriationForProgram,
  type USAppropriationId,
} from "./rules/usAppropriations";

export interface SupplyLine {
  programId: string;
  percent: number;
}

export interface SupplyPlan {
  packageId?: USAppropriationId;
  periodStart: number;
  kind: "annual" | "continuation";
  lines: SupplyLine[];
}

export interface SupplyGrant extends SupplyPlan {
  billId: string;
  effectiveTurn: number;
  through: number;
}

export interface SupplyState {
  revision: number;
  grants: SupplyGrant[];
}

export interface SupplyProgram {
  programId: string;
  protected: boolean;
}

export const CONTINUATION_TURNS = 4;
export const MAX_SUPPLY_PERCENT = 200;

export function fiscalPeriod(turn: number, fiscalStart: number) {
  if (
    !Number.isSafeInteger(turn) ||
    turn < 0 ||
    !Number.isInteger(fiscalStart) ||
    fiscalStart < 1 ||
    fiscalStart > TURNS_PER_YEAR
  )
    throw new Error("Invalid fiscal calendar");
  const boundary =
    fiscalStart + TURNS_PER_YEAR * Math.floor((Math.max(1, turn) - fiscalStart) / TURNS_PER_YEAR);
  return { periodStart: Math.max(1, boundary), nextPeriodStart: boundary + TURNS_PER_YEAR };
}

function lastGrant(
  state: SupplyState | undefined,
  turn: number,
  period: number | undefined,
  packageId?: USAppropriationId
) {
  return state?.grants.reduce<SupplyGrant | undefined>(
    (best, grant) =>
      (!grant.packageId || grant.packageId === packageId) &&
      grant.effectiveTurn <= turn &&
      (period === undefined || grant.periodStart === period) &&
      (!best || grant.effectiveTurn >= best.effectiveTurn)
        ? grant
        : best,
    undefined
  );
}

function grantCoverage(
  grant: SupplyGrant | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number,
  nextPeriodStart: number
): { status: "opening" | "funded" | "continuation" | "shutdown"; fundedThrough: number | null } {
  if (startTurn === null || turn < startTurn) return { status: "opening", fundedThrough: null };
  if (grant?.kind === "annual" && turn <= grant.through)
    return { status: "funded", fundedThrough: grant.through };
  if (turn < fiscalPeriod(startTurn, fiscalStart).nextPeriodStart)
    return { status: "opening", fundedThrough: nextPeriodStart - 1 };
  if (grant && turn <= grant.through)
    return { status: "continuation", fundedThrough: grant.through };
  return { status: "shutdown", fundedThrough: null };
}

export function federalSupplyPackages(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number
) {
  const period = fiscalPeriod(turn, fiscalStart);
  return US_APPROPRIATIONS.map((bill) => {
    const grant = lastGrant(state, turn, period.periodStart, bill.id);
    return {
      ...bill,
      ...grantCoverage(grant, turn, startTurn, fiscalStart, period.nextPeriodStart),
    };
  });
}

function federalCoverage(packages: ReturnType<typeof federalSupplyPackages>) {
  const lapsed = packages.filter((bill) => bill.status === "shutdown").length;
  if (lapsed === packages.length) return { status: "shutdown" as const, fundedThrough: null };
  if (lapsed) return { status: "partial" as const, fundedThrough: null };
  const dates = packages.flatMap((bill) =>
    bill.fundedThrough === null ? [] : [bill.fundedThrough]
  );
  const fundedThrough = dates.length ? Math.min(...dates) : null;
  if (packages.some((bill) => bill.status === "continuation"))
    return { status: "continuation" as const, fundedThrough };
  if (packages.some((bill) => bill.status === "opening"))
    return { status: "opening" as const, fundedThrough };
  return { status: "funded" as const, fundedThrough };
}

export function supplyStatus(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number,
  packageId?: USAppropriationId
) {
  const period = fiscalPeriod(turn, fiscalStart);
  if (!packageId && state?.grants.some((grant) => grant.packageId))
    return {
      ...period,
      ...federalCoverage(federalSupplyPackages(state, turn, startTurn, fiscalStart)),
    };
  const grant = lastGrant(state, turn, period.periodStart, packageId);
  return {
    ...period,
    ...grantCoverage(grant, turn, startTurn, fiscalStart, period.nextPeriodStart),
  };
}

function scopeForProgram(state: SupplyState | undefined, programId: string) {
  return state?.grants.some((grant) => grant.packageId)
    ? usAppropriationForProgram(programId)
    : undefined;
}

export function supplyPercent(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number,
  programId: string,
  protectedProgram: boolean
) {
  if (protectedProgram || startTurn === null || turn < startTurn) return 100;
  const packageId = scopeForProgram(state, programId);
  const period = fiscalPeriod(turn, fiscalStart);
  const grant = lastGrant(state, turn, period.periodStart, packageId);
  if (
    grantCoverage(grant, turn, startTurn, fiscalStart, period.nextPeriodStart).status === "shutdown"
  )
    return 0;
  return grant?.lines.find((line) => line.programId === programId)?.percent ?? 100;
}

export function renewalPercent(
  state: SupplyState | undefined,
  periodStart: number,
  turn: number,
  programId: string,
  protectedProgram: boolean
) {
  if (protectedProgram) return 100;
  const effectiveTurn = Math.max(turn, periodStart);
  const packageId = scopeForProgram(state, programId);
  const prior =
    lastGrant(state, effectiveTurn, periodStart, packageId) ??
    lastGrant(state, effectiveTurn, undefined, packageId);
  return prior?.lines.find((line) => line.programId === programId)?.percent ?? 100;
}

export function validateDocketPlan(
  plan: SupplyPlan,
  docket: { periodStart: number; nextPeriodStart: number; programs: readonly SupplyProgram[] }
): string | null {
  if (plan.periodStart !== docket.periodStart && plan.periodStart !== docket.nextPeriodStart)
    return "This fiscal period is closed or too far ahead.";
  if (plan.packageId !== undefined && !isUSAppropriationId(plan.packageId))
    return "Choose one of the twelve federal appropriations bills.";
  if (plan.kind !== "annual" && plan.kind !== "continuation")
    return "Choose annual or temporary funding.";
  if (plan.kind === "continuation" && plan.lines.length)
    return "Temporary funding preserves existing program levels.";
  const programs = new Map(docket.programs.map((program) => [program.programId, program]));
  const seen = new Set<string>();
  for (const line of plan.lines) {
    const program = programs.get(line.programId);
    if (!program) return "Only approved programs in this jurisdiction can receive funding.";
    if (plan.packageId && usAppropriationForProgram(line.programId) !== plan.packageId)
      return "This program belongs to a different appropriations bill.";
    if (program.protected) return "This program is funded by standing law.";
    if (seen.has(line.programId)) return "Each program can appear only once.";
    if (!Number.isInteger(line.percent) || line.percent < 0 || line.percent > MAX_SUPPLY_PERCENT)
      return "Funding must be a whole percentage from 0 to 200.";
    seen.add(line.programId);
  }
  return null;
}

export function validateSupplyPlan(
  plan: SupplyPlan,
  turn: number,
  startTurn: number,
  fiscalStart: number,
  programs: readonly SupplyProgram[]
) {
  if (turn < startTurn) return "The appropriations process has not opened.";
  return validateDocketPlan(plan, { ...fiscalPeriod(turn, fiscalStart), programs });
}

export function grantSupply(
  state: SupplyState | undefined,
  plan: SupplyPlan,
  turn: number,
  fiscalStart: number,
  billId: string
): SupplyState {
  if (state?.grants.some((grant) => grant.billId === billId)) return state;
  const effectiveTurn = Math.max(turn, plan.periodStart);
  const { periodStart, nextPeriodStart } = fiscalPeriod(effectiveTurn, fiscalStart);
  if (periodStart !== plan.periodStart)
    throw new Error("Supply cannot be enacted for an expired period");
  // A government-wide bill can reach assent after a scoped measure has already become law.
  const scopes =
    !plan.packageId && state?.grants.some((grant) => grant.packageId)
      ? US_APPROPRIATIONS.map((bill) => bill.id)
      : [plan.packageId];
  const grants = scopes.map((packageId): SupplyGrant => {
    const existing = lastGrant(state, effectiveTurn, periodStart, packageId);
    const previous = existing ?? lastGrant(state, effectiveTurn, undefined, packageId);
    const requested = new Map<string, number>();
    for (const line of [...(previous?.lines ?? []), ...plan.lines])
      if (!packageId || usAppropriationForProgram(line.programId) === packageId)
        requested.set(line.programId, line.percent);
    const lines = Array.from(requested, ([programId, percent]) => ({ programId, percent })).filter(
      (line) => line.percent !== 100
    );
    const annual = plan.kind === "annual" || existing?.kind === "annual";
    return {
      ...(packageId ? { packageId } : {}),
      kind: annual ? "annual" : "continuation",
      periodStart,
      effectiveTurn,
      through: annual
        ? nextPeriodStart - 1
        : Math.min(nextPeriodStart - 1, effectiveTurn + CONTINUATION_TURNS - 1),
      lines,
      billId,
    };
  });
  const cutoff = fiscalPeriod(turn, fiscalStart).periodStart - TURNS_PER_YEAR;
  const retained = (state?.grants ?? []).filter((grant) => grant.periodStart >= cutoff);
  // Each subcommittee can miss several years while the others continue renewing.
  const previous = new Map<USAppropriationId | undefined, SupplyGrant>();
  for (const grant of state?.grants ?? []) {
    if (grant.periodStart >= cutoff) continue;
    const last = previous.get(grant.packageId);
    if (!last || grant.effectiveTurn >= last.effectiveTurn) previous.set(grant.packageId, grant);
  }
  const anchors = new Set(previous.values());
  const history = (state?.grants ?? []).filter((grant) => anchors.has(grant));
  return { revision: (state?.revision ?? 0) + 1, grants: [...history, ...retained, ...grants] };
}
