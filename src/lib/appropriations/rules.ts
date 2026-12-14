import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import {
  MAX_OMNIBUS_YEARS,
  MAX_SUPPLY_PERCENT,
  MIN_OMNIBUS_YEARS,
  OMNIBUS_YEARS,
  PRESIDENTIAL_CYCLE_TURNS,
  clampEconomicEscalationRate,
  escalatedSupplyPercent,
  grantYearIndex,
  isValidSupplyEscalation,
  postElectionTransitionThrough,
  type SupplyDrafterDelegation,
  type SupplyEscalation,
} from "./rules/omnibus";
import {
  isValidOmnibusTaxType,
  subsidyKey,
  type OmnibusProgramStart,
  type OmnibusSubsidyChange,
  type OmnibusTaxChange,
} from "./rules/fiscalPackage";
import {
  US_APPROPRIATIONS,
  isUSAppropriationId,
  usAppropriationForProgram,
  type USAppropriationId,
} from "@/lib/countries/us/appropriations";

export type { SupplyDrafterDelegation, SupplyEscalation } from "./rules/omnibus";
export {
  MAX_ESCALATION_PERCENT,
  MAX_OMNIBUS_YEARS,
  MAX_SUPPLY_PERCENT,
  MIN_OMNIBUS_YEARS,
  OMNIBUS_PRESET_ANNUAL_RATES,
  OMNIBUS_QUICK_SET_PERCENTS,
  OMNIBUS_TURNS,
  OMNIBUS_YEARS,
  POST_ELECTION_MIN_RUNWAY_TURNS,
  PRESIDENTIAL_CYCLE_TURNS,
  clampEconomicEscalationRate,
  combinedEconomicEscalationRate,
  escalatedSupplyPercent,
  escalationFactorForYear,
  firstFiscalStartWithRunway,
  grantYearIndex,
  isValidSupplyEscalation,
  nextPresidentialElection,
  postElectionTransitionThrough,
  recentPresidentialElection,
  staggeredOmnibusDeadline,
} from "./rules/omnibus";

export interface SupplyLine {
  programId: string;
  percent: number;
}

export interface SupplyPlan {
  packageId?: USAppropriationId;
  periodStart: number;
  kind: "annual" | "continuation" | "omnibus";
  durationYears?: number;
  escalation?: SupplyEscalation;
  lines: SupplyLine[];
  taxChanges?: OmnibusTaxChange[];
  cancelledPrograms?: string[];
  startedPrograms?: OmnibusProgramStart[];
  subsidyChanges?: OmnibusSubsidyChange[];
}

export interface SupplyGrant extends SupplyPlan {
  billId: string;
  effectiveTurn: number;
  through: number;
  baselineEconomicRate?: number;
  annualEconomicRates?: number[];
}

export interface SupplyState {
  revision: number;
  /** Continue the last authorized rate at renewal until a replacement is enacted. */
  carryForwardOnLapse?: boolean;
  grants: SupplyGrant[];
  presidentialAnchorTurn?: number;
  electionCycleTurns?: number;
  drafterDelegation?: SupplyDrafterDelegation;
}

export interface SupplyProgram {
  programId: string;
  protected: boolean;
}

export type SupplyStatusKind =
  "opening" | "funded" | "continuation" | "transition" | "partial" | "shutdown";

export const CONTINUATION_TURNS = 4;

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

function activeGrant(
  state: SupplyState | undefined,
  turn: number,
  packageId?: USAppropriationId
): SupplyGrant | undefined {
  return state?.grants.reduce<SupplyGrant | undefined>(
    (best, grant) =>
      (!grant.packageId || grant.packageId === packageId) &&
      grant.effectiveTurn <= turn &&
      turn <= grant.through &&
      (!best || grant.effectiveTurn >= best.effectiveTurn)
        ? grant
        : best,
    undefined
  );
}

function latestPriorGrant(
  state: SupplyState | undefined,
  turn: number,
  packageId?: USAppropriationId
): SupplyGrant | undefined {
  return state?.grants.reduce<SupplyGrant | undefined>(
    (best, grant) =>
      (!grant.packageId || grant.packageId === packageId) &&
      grant.effectiveTurn <= turn &&
      (!best || grant.effectiveTurn >= best.effectiveTurn)
        ? grant
        : best,
    undefined
  );
}

function hasScopedPackageGrantsOnly(state: SupplyState | undefined, turn: number): boolean {
  if (!state?.grants.some((grant) => grant.packageId)) return false;
  const latestUnscoped = state.grants.reduce<SupplyGrant | undefined>(
    (best, grant) =>
      !grant.packageId &&
      grant.effectiveTurn <= turn &&
      (!best || grant.effectiveTurn >= best.effectiveTurn)
        ? grant
        : best,
    undefined
  );
  if (latestUnscoped?.kind === "omnibus") return false;
  return true;
}

function grantCoverage(
  grant: SupplyGrant | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number,
  nextPeriodStart: number,
  presidentialAnchorTurn?: number,
  electionCycleTurns = PRESIDENTIAL_CYCLE_TURNS,
  carryForwardOnLapse = false
): {
  status: "opening" | "funded" | "continuation" | "transition" | "shutdown";
  fundedThrough: number | null;
} {
  if (startTurn === null || turn < startTurn) return { status: "opening", fundedThrough: null };
  if ((grant?.kind === "annual" || grant?.kind === "omnibus") && turn <= grant.through)
    return { status: "funded", fundedThrough: grant.through };
  if (turn < fiscalPeriod(startTurn, fiscalStart).nextPeriodStart)
    return { status: "opening", fundedThrough: nextPeriodStart - 1 };
  if (grant && turn <= grant.through)
    return { status: "continuation", fundedThrough: grant.through };
  const bridgeThrough = postElectionTransitionThrough(
    turn,
    fiscalStart,
    presidentialAnchorTurn,
    electionCycleTurns
  );
  if (bridgeThrough !== null) return { status: "transition", fundedThrough: bridgeThrough };
  if (carryForwardOnLapse) {
    return { status: "continuation", fundedThrough: null };
  }
  return { status: "shutdown", fundedThrough: null };
}

export function activeSupplyGrant(
  state: SupplyState | undefined,
  turn: number,
  packageId?: USAppropriationId
): SupplyGrant | undefined {
  return activeGrant(state, turn, packageId);
}

export function federalSupplyPackages(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number
) {
  const period = fiscalPeriod(turn, fiscalStart);
  return US_APPROPRIATIONS.map((bill) => {
    const grant = activeGrant(state, turn, bill.id);
    return {
      ...bill,
      ...grantCoverage(
        grant,
        turn,
        startTurn,
        fiscalStart,
        period.nextPeriodStart,
        undefined,
        undefined,
        state?.carryForwardOnLapse
      ),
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
  packageId?: USAppropriationId,
  presidentialAnchorTurn?: number,
  electionCycleTurns?: number,
  carryForwardOnLapse = state?.carryForwardOnLapse === true
) {
  const period = fiscalPeriod(turn, fiscalStart);
  const anchor = presidentialAnchorTurn ?? state?.presidentialAnchorTurn;
  const cycleTurns = electionCycleTurns ?? state?.electionCycleTurns ?? PRESIDENTIAL_CYCLE_TURNS;
  if (!packageId && hasScopedPackageGrantsOnly(state, turn))
    return {
      ...period,
      ...federalCoverage(federalSupplyPackages(state, turn, startTurn, fiscalStart)),
    };
  const grant = activeGrant(state, turn, packageId);
  return {
    ...period,
    ...grantCoverage(
      grant,
      turn,
      startTurn,
      fiscalStart,
      period.nextPeriodStart,
      anchor,
      cycleTurns,
      carryForwardOnLapse
    ),
  };
}

function scopeForProgram(state: SupplyState | undefined, turn: number, programId: string) {
  return hasScopedPackageGrantsOnly(state, turn) ? usAppropriationForProgram(programId) : undefined;
}

export function supplyPercent(
  state: SupplyState | undefined,
  turn: number,
  startTurn: number | null,
  fiscalStart: number,
  programId: string,
  protectedProgram: boolean,
  presidentialAnchorTurn?: number,
  electionCycleTurns?: number,
  carryForwardOnLapse = state?.carryForwardOnLapse === true
) {
  if (protectedProgram || startTurn === null || turn < startTurn) return 100;
  const anchor = presidentialAnchorTurn ?? state?.presidentialAnchorTurn;
  const cycleTurns = electionCycleTurns ?? state?.electionCycleTurns ?? PRESIDENTIAL_CYCLE_TURNS;
  const packageId = scopeForProgram(state, turn, programId);
  const period = fiscalPeriod(turn, fiscalStart);
  const grant = activeGrant(state, turn, packageId);
  const prior = grant ? undefined : latestPriorGrant(state, turn, packageId);
  const coverage = grantCoverage(
    grant,
    turn,
    startTurn,
    fiscalStart,
    period.nextPeriodStart,
    anchor,
    cycleTurns,
    carryForwardOnLapse
  );
  if (coverage.status === "shutdown") return 0;
  const source =
    grant ?? (coverage.status === "transition" || carryForwardOnLapse ? prior : undefined);
  if (!source) return 100;
  const base = source.lines.find((line) => line.programId === programId)?.percent ?? 100;
  // A missed vote holds the last authorized rate. Further increases require a new grant.
  return escalatedSupplyPercent(
    base,
    source,
    carryForwardOnLapse ? Math.min(source.through, turn) : turn,
    MAX_SUPPLY_PERCENT
  );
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
  const packageId = scopeForProgram(state, effectiveTurn, programId);
  const prior =
    activeGrant(state, effectiveTurn, packageId) ??
    latestPriorGrant(state, effectiveTurn, packageId);
  if (!prior) return 100;
  const base = prior.lines.find((line) => line.programId === programId)?.percent ?? 100;
  return escalatedSupplyPercent(base, prior, effectiveTurn, MAX_SUPPLY_PERCENT);
}

export function validateDocketPlan(
  plan: SupplyPlan,
  docket: {
    periodStart: number;
    nextPeriodStart: number;
    programs: readonly SupplyProgram[];
    expectedDurationYears?: number;
  }
): string | null {
  if (plan.periodStart !== docket.periodStart && plan.periodStart !== docket.nextPeriodStart)
    return "This fiscal period is closed or too far ahead.";
  if (plan.kind !== "annual" && plan.kind !== "continuation" && plan.kind !== "omnibus")
    return "Choose a valid funding measure.";
  const requiredYears = docket.expectedDurationYears ?? OMNIBUS_YEARS;
  if (plan.kind === "omnibus") {
    if (plan.packageId !== undefined)
      return "National omnibus appropriations must be filed as a single bill.";
    if (
      plan.durationYears !== undefined &&
      (!Number.isInteger(plan.durationYears) ||
        plan.durationYears < MIN_OMNIBUS_YEARS ||
        plan.durationYears > MAX_OMNIBUS_YEARS ||
        plan.durationYears !== requiredYears)
    )
      return `An omnibus appropriations bill must cover ${requiredYears} fiscal years.`;
    if (plan.escalation !== undefined && !isValidSupplyEscalation(plan.escalation))
      return "Choose a valid annual increase option.";
  } else {
    if (plan.durationYears !== undefined && plan.durationYears !== 1)
      return "Only a multi-year omnibus bill can span multiple fiscal years.";
    if (plan.escalation !== undefined && plan.escalation.mode !== "none")
      return "Annual auto-increase is available only on a multi-year omnibus bill.";
    if (plan.packageId !== undefined && !isUSAppropriationId(plan.packageId))
      return "Choose one of the twelve federal appropriations bills.";
  }
  if (plan.kind === "continuation" && plan.lines.length)
    return "Temporary funding preserves existing program levels.";
  const hasReconciliationExtras =
    Boolean(plan.taxChanges?.length) ||
    Boolean(plan.cancelledPrograms?.length) ||
    Boolean(plan.startedPrograms?.length) ||
    Boolean(plan.subsidyChanges?.length);
  if (plan.kind !== "omnibus" && hasReconciliationExtras)
    return "Tax, subsidy, and program changes are available only on a multi-year omnibus bill.";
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
  const cancelledSet = new Set<string>();
  for (const programId of plan.cancelledPrograms ?? []) {
    const program = programs.get(programId);
    if (!program) return "Only active programs in this jurisdiction can be cancelled.";
    if (program.protected) return "This program is funded by standing law and cannot be cancelled.";
    if (cancelledSet.has(programId)) return "Each cancelled program can appear only once.";
    cancelledSet.add(programId);
  }
  const seenTaxes = new Set<string>();
  for (const change of plan.taxChanges ?? []) {
    if (!isValidOmnibusTaxType(change.taxType)) return "Choose a valid federal tax lever.";
    if (seenTaxes.has(change.taxType)) return "Each federal tax can appear only once.";
    if (!Number.isFinite(change.rate) || change.rate < 0 || change.rate > 100)
      return "Tax rates must be between 0% and 100%.";
    seenTaxes.add(change.taxType);
  }
  const seenStarts = new Set<string>();
  for (const start of plan.startedPrograms ?? []) {
    if (!start.programId || seenStarts.has(start.programId))
      return "Each newly started program can appear only once.";
    if (programs.has(start.programId)) return "An already enacted program cannot be started again.";
    if (cancelledSet.has(start.programId))
      return "A program cannot be both started and cancelled in the same bill.";
    if (![1, 2, 3, 4].includes(start.level))
      return "New programs must choose a statutory tier from Level 1 to Level 4.";
    if (
      start.percent !== undefined &&
      (!Number.isInteger(start.percent) || start.percent < 0 || start.percent > MAX_SUPPLY_PERCENT)
    )
      return "New program funding must be a whole percentage from 0 to 200.";
    seenStarts.add(start.programId);
  }
  const seenSubsidies = new Set<string>();
  for (const sub of plan.subsidyChanges ?? []) {
    if (sub.scopeType !== "economy_wide" && sub.scopeType !== "sector")
      return "Choose a valid subsidy scope.";
    if (sub.scopeType === "sector" && !sub.targetSectorType)
      return "Sector subsidies must specify a target corporate sector.";
    const key = subsidyKey(sub.scopeType, sub.targetSectorType);
    if (seenSubsidies.has(key)) return "Each subsidy target can appear only once.";
    if (!Number.isInteger(sub.percent) || sub.percent < 0 || sub.percent > MAX_SUPPLY_PERCENT)
      return "Subsidy funding must be a whole percentage from 0 to 200.";
    seenSubsidies.add(key);
  }
  return null;
}

export function validateSupplyPlan(
  plan: SupplyPlan,
  turn: number,
  startTurn: number,
  fiscalStart: number,
  programs: readonly SupplyProgram[],
  expectedDurationYears?: number
) {
  if (turn < startTurn) return "The appropriations process has not opened.";
  return validateDocketPlan(plan, {
    ...fiscalPeriod(turn, fiscalStart),
    programs,
    expectedDurationYears,
  });
}

export function grantSupply(
  state: SupplyState | undefined,
  plan: SupplyPlan,
  turn: number,
  fiscalStart: number,
  billId: string,
  options?: {
    presidentialAnchorTurn?: number;
    electionCycleTurns?: number;
    baselineEconomicRate?: number;
  }
): SupplyState {
  if (state?.grants.some((grant) => grant.billId === billId)) return state;
  const effectiveTurn = Math.max(turn, plan.periodStart);
  const { periodStart, nextPeriodStart } = fiscalPeriod(effectiveTurn, fiscalStart);
  if (periodStart !== plan.periodStart)
    throw new Error("Supply cannot be enacted for an expired period");
  const isOmnibus = plan.kind === "omnibus";
  // A government-wide annual/CR bill can reach assent after a legacy scoped measure became law.
  const scopes =
    !isOmnibus && !plan.packageId && hasScopedPackageGrantsOnly(state, effectiveTurn)
      ? US_APPROPRIATIONS.map((bill) => bill.id)
      : [plan.packageId];
  const grants = scopes.map((packageId): SupplyGrant => {
    const existing = activeGrant(state, effectiveTurn, packageId);
    const previous = existing ?? latestPriorGrant(state, effectiveTurn, packageId);
    const requested = new Map<string, number>();
    for (const line of previous?.lines ?? []) {
      if (!packageId || usAppropriationForProgram(line.programId) === packageId) {
        requested.set(
          line.programId,
          escalatedSupplyPercent(line.percent, previous, effectiveTurn, MAX_SUPPLY_PERCENT)
        );
      }
    }
    for (const line of plan.lines) {
      if (!packageId || usAppropriationForProgram(line.programId) === packageId) {
        requested.set(line.programId, line.percent);
      }
    }
    for (const cancelledId of plan.cancelledPrograms ?? []) {
      requested.delete(cancelledId);
    }
    for (const started of plan.startedPrograms ?? []) {
      if (started.percent !== undefined) {
        requested.set(started.programId, started.percent);
      }
    }
    const lines = Array.from(requested, ([programId, percent]) => ({ programId, percent })).filter(
      (line) => line.percent !== 100
    );
    if (isOmnibus) {
      const durationYears = plan.durationYears ?? OMNIBUS_YEARS;
      const escalation = plan.escalation ?? { mode: "none" };
      return {
        kind: "omnibus",
        durationYears,
        escalation,
        ...(escalation.mode === "economic"
          ? {
              baselineEconomicRate: clampEconomicEscalationRate(options?.baselineEconomicRate ?? 0),
              annualEconomicRates: [],
            }
          : {}),
        periodStart,
        effectiveTurn,
        through: periodStart + durationYears * TURNS_PER_YEAR - 1,
        lines,
        ...(plan.taxChanges?.length ? { taxChanges: plan.taxChanges } : {}),
        ...(plan.cancelledPrograms?.length ? { cancelledPrograms: plan.cancelledPrograms } : {}),
        ...(plan.startedPrograms?.length ? { startedPrograms: plan.startedPrograms } : {}),
        ...(plan.subsidyChanges?.length ? { subsidyChanges: plan.subsidyChanges } : {}),
        billId,
      };
    }
    const annual = plan.kind === "annual" || existing?.kind === "annual";
    const preserveOmnibus = plan.kind === "continuation" && existing?.kind === "omnibus";
    return {
      ...(packageId ? { packageId } : {}),
      kind: preserveOmnibus ? "omnibus" : annual ? "annual" : "continuation",
      ...(preserveOmnibus && existing
        ? {
            durationYears: existing.durationYears,
            escalation: existing.escalation,
            ...(existing.baselineEconomicRate !== undefined
              ? { baselineEconomicRate: existing.baselineEconomicRate }
              : {}),
            ...(existing.annualEconomicRates
              ? { annualEconomicRates: existing.annualEconomicRates }
              : {}),
          }
        : {}),
      periodStart,
      effectiveTurn,
      through:
        preserveOmnibus && existing
          ? existing.through
          : annual
            ? nextPeriodStart - 1
            : Math.min(nextPeriodStart - 1, effectiveTurn + CONTINUATION_TURNS - 1),
      lines,
      billId,
    };
  });
  const cutoff = fiscalPeriod(turn, fiscalStart).periodStart - TURNS_PER_YEAR;
  const retained = (state?.grants ?? []).filter(
    (grant) => grant.periodStart >= cutoff || grant.through >= cutoff
  );
  // Keep one anchor grant per scope when earlier periods fall behind the retention window.
  const previous = new Map<USAppropriationId | undefined, SupplyGrant>();
  for (const grant of state?.grants ?? []) {
    if (grant.periodStart >= cutoff || grant.through >= cutoff) continue;
    const last = previous.get(grant.packageId);
    if (!last || grant.effectiveTurn >= last.effectiveTurn) previous.set(grant.packageId, grant);
  }
  const anchors = new Set(previous.values());
  const history = (state?.grants ?? []).filter((grant) => anchors.has(grant));
  const presidentialAnchorTurn = options?.presidentialAnchorTurn ?? state?.presidentialAnchorTurn;
  const electionCycleTurns = options?.electionCycleTurns ?? state?.electionCycleTurns;
  return {
    revision: (state?.revision ?? 0) + 1,
    grants: [...history, ...retained, ...grants],
    ...(state?.carryForwardOnLapse ? { carryForwardOnLapse: true } : {}),
    ...(presidentialAnchorTurn !== undefined ? { presidentialAnchorTurn } : {}),
    ...(electionCycleTurns !== undefined ? { electionCycleTurns } : {}),
    ...(state?.drafterDelegation ? { drafterDelegation: state.drafterDelegation } : {}),
  };
}

/** Record the realized annual GDP + inflation rate onto an active economic-escalation omnibus. */
export function recordRealizedEconomicRate(
  state: SupplyState | undefined,
  turn: number,
  realizedRate: number
): SupplyState | undefined {
  if (!state?.grants.length) return state;
  const active = activeGrant(state, turn);
  if (!active || active.kind !== "omnibus" || active.escalation?.mode !== "economic") return state;
  const yearIndex = grantYearIndex(active, turn);
  if (yearIndex < 1) return state;
  const clamped = clampEconomicEscalationRate(realizedRate);
  const existing = active.annualEconomicRates ?? [];
  if (existing[yearIndex - 1] === clamped) return state;
  const nextRates = [...existing];
  const fallback = clampEconomicEscalationRate(active.baselineEconomicRate ?? clamped);
  for (let i = 0; i < yearIndex - 1; i++) {
    if (typeof nextRates[i] !== "number" || !Number.isFinite(nextRates[i])) {
      nextRates[i] = fallback;
    }
  }
  nextRates[yearIndex - 1] = clamped;
  return {
    ...state,
    revision: state.revision + 1,
    grants: state.grants.map((grant) =>
      grant === active ? { ...grant, annualEconomicRates: nextRates } : grant
    ),
  };
}
