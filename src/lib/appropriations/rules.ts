import { TURNS_PER_YEAR } from "@/lib/constants/calendar";

export interface SupplyLine {
  programId: string;
  percent: number;
}

export interface SupplyPlan {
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

function lastGrant(state: SupplyState | undefined, turn: number, period?: number) {
  return state?.grants.reduce<SupplyGrant | undefined>(
    (best, grant) =>
      grant.effectiveTurn <= turn &&
      (period === undefined || grant.periodStart === period) &&
      (!best || grant.effectiveTurn >= best.effectiveTurn)
        ? grant
        : best,
    undefined
  );
}

export function supplyStatus(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number
) {
  const period = fiscalPeriod(turn, fiscalStart);
  const grant = lastGrant(state, turn, period.periodStart);
  if (startTurn === null || turn < startTurn) {
    return { ...period, status: "opening" as const, fundedThrough: null };
  }
  if (grant && turn <= grant.through) {
    const opening = turn < fiscalPeriod(startTurn, fiscalStart).nextPeriodStart;
    if (opening && grant.kind === "continuation")
      return { ...period, status: "opening" as const, fundedThrough: period.nextPeriodStart - 1 };
    return {
      ...period,
      status: grant.kind === "annual" ? ("funded" as const) : ("continuation" as const),
      fundedThrough: grant.through,
    };
  }
  if (turn < fiscalPeriod(startTurn, fiscalStart).nextPeriodStart) {
    return { ...period, status: "opening" as const, fundedThrough: period.nextPeriodStart - 1 };
  }
  return { ...period, status: "shutdown" as const, fundedThrough: null };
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
  const status = supplyStatus(state, turn, startTurn, fiscalStart);
  if (status.status === "shutdown") return 0;
  const grant = lastGrant(state, turn, status.periodStart);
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
  const prior = lastGrant(state, effectiveTurn, periodStart) ?? lastGrant(state, effectiveTurn);
  return prior?.lines.find((line) => line.programId === programId)?.percent ?? 100;
}

export function validateDocketPlan(
  plan: SupplyPlan,
  docket: { periodStart: number; nextPeriodStart: number; programs: readonly SupplyProgram[] }
): string | null {
  if (plan.periodStart !== docket.periodStart && plan.periodStart !== docket.nextPeriodStart)
    return "This fiscal period is closed or too far ahead.";
  if (plan.kind !== "annual" && plan.kind !== "continuation")
    return "Choose annual or temporary funding.";
  if (plan.kind === "continuation" && plan.lines.length)
    return "Temporary funding preserves existing program levels.";
  const programs = new Map(docket.programs.map((program) => [program.programId, program]));
  const seen = new Set<string>();
  for (const line of plan.lines) {
    const program = programs.get(line.programId);
    if (!program) return "Only approved programs in this jurisdiction can receive funding.";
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
  const existing = lastGrant(state, effectiveTurn, periodStart);
  const previous = existing ?? lastGrant(state, effectiveTurn);
  const requested = new Map(previous?.lines.map((line) => [line.programId, line.percent]));
  for (const line of plan.lines) requested.set(line.programId, line.percent);
  const lines = Array.from(requested, ([programId, percent]) => ({ programId, percent })).filter(
    (line) => line.percent !== 100
  );
  const annual = plan.kind === "annual" || existing?.kind === "annual";
  const through = annual
    ? nextPeriodStart - 1
    : Math.min(nextPeriodStart - 1, effectiveTurn + CONTINUATION_TURNS - 1);
  const grant: SupplyGrant = {
    kind: annual ? "annual" : "continuation",
    periodStart,
    effectiveTurn,
    through,
    lines,
    billId,
  };
  // Keep a last enacted schedule across a multi-year lapse so a late renewal can restore it.
  const retained = (state?.grants ?? []).filter(
    (item) =>
      item.periodStart >= fiscalPeriod(turn, fiscalStart).periodStart - TURNS_PER_YEAR ||
      item === previous
  );
  return { revision: (state?.revision ?? 0) + 1, grants: [...retained, grant] };
}
