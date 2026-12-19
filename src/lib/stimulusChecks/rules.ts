/**
 * Pure rules for legislative Stimulus Checks (`stimulus_checks` bill provision).
 *
 * Plain data in, plain data out: no DB access, no RNG, no side effects.
 * Isolated completely from crisis-system stimulus actions, crisis v2 levers,
 * and player wallet stimulus claims.
 */
import type { ActiveModifier } from "@/lib/approval/activeModifier";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { BillProvision, StimulusChecksProvision } from "@/lib/db/types/legislation";

export const STIMULUS_CHECKS_MIN_GDP_PCT = 0.25;
export const STIMULUS_CHECKS_MAX_GDP_PCT = 2.0;
export const STIMULUS_CHECKS_GDP_PCT_STEP = 0.25;
export const STIMULUS_CHECKS_GDP_PCT_PRESETS = [0.25, 0.5, 1.0, 1.5, 2.0] as const;

export const STIMULUS_CHECKS_MIN_DURATION_TURNS = 1;
export const STIMULUS_CHECKS_MAX_DURATION_TURNS = 12;
export const STIMULUS_CHECKS_DEFAULT_DURATION_TURNS = 12;

/** Turns after a program's final disbursement turn before another may be filed or enacted. */
export const STIMULUS_CHECKS_COOLDOWN_TURNS = 12;

/** Upper cap on the legacy/commodity household demand multiplier delta (+20%). */
export const STIMULUS_CHECKS_MAX_COMMODITY_DEMAND_DELTA = 0.2;

/** Approval points per 1% of annual GDP (2% GDP = +4.0 approval points). */
export const STIMULUS_CHECKS_APPROVAL_PER_GDP_PCT = 2.0;
/** Maximum short-term national approval boost from stimulus checks. */
export const STIMULUS_CHECKS_APPROVAL_MAX_POINTS = 4.0;
/** Number of turns after `endTurn` over which the approval boost tapers to zero. */
export const STIMULUS_CHECKS_APPROVAL_TAPER_TURNS = 4;

export const STIMULUS_CHECKS_BILL_CATEGORIES: ReadonlySet<string> = new Set(["economy"]);

export interface StimulusCheckTurnDisbursement<TId = string> {
  turn: number;
  targetBookLocal: number;
  targetCashOutlayLocal: number;
  paidLocal: number;
  fromCashLocal: number;
  fromBondsLocal: number;
  bondFaceIssuedLocal: number;
  bondId?: TId;
  walletDistributedLocal: number;
  wideEconomyBurnLocal: number;
  unfundedShortfallLocal: number;
  /** Settled per-wallet anchor credits persisted for lossless crash-retry replay. */
  walletCreditsAnchor?: Record<string, number>;
  settledAt: Date;
}

export interface StimulusCheckProgram<TId = string> {
  _id: TId;
  countryId: CountryId;
  billId: TId;
  billTitle: string;
  currencyCode: CurrencyCode;
  gdpPercent: number;
  durationTurns: number;
  gdpBaseLocal: number;
  totalAuthorizedLocal: number;
  enactedTurn: number;
  startTurn: number;
  endTurn: number;
  cooldownUntilTurn: number;
  status: "active" | "completed";
  disbursedTurns: number;
  totalDisbursedLocal: number;
  totalFromCashLocal: number;
  totalFromBondsLocal: number;
  totalWalletDistributedLocal: number;
  totalUnfundedShortfallLocal: number;
  disbursements: StimulusCheckTurnDisbursement<TId>[];
  createdAt: Date;
  updatedAt: Date;
}

export function isStimulusChecksProvision(p: BillProvision): p is StimulusChecksProvision {
  return p.type === "stimulus_checks";
}

export type StimulusChecksValidationResult =
  { ok: true; provision: StimulusChecksProvision } | { ok: false; error: string };

/** Validate raw client input for a `stimulus_checks` provision. */
export function validateStimulusChecksInput(
  raw: { gdpPercent?: unknown; durationTurns?: unknown },
  category: string,
  allowCustomCategory = false
): StimulusChecksValidationResult {
  const allowedCategory =
    STIMULUS_CHECKS_BILL_CATEGORIES.has(category) || (allowCustomCategory && category === "custom");
  if (!allowedCategory) {
    return {
      ok: false,
      error: "Stimulus checks provisions can only be included in economy bills.",
    };
  }
  const gdpPercentRaw = raw.gdpPercent;
  if (typeof gdpPercentRaw !== "number" || !Number.isFinite(gdpPercentRaw)) {
    return { ok: false, error: "Stimulus checks require a numeric GDP percentage." };
  }
  const gdpPercent = Math.round(gdpPercentRaw * 100) / 100;
  if (gdpPercent < STIMULUS_CHECKS_MIN_GDP_PCT || gdpPercent > STIMULUS_CHECKS_MAX_GDP_PCT) {
    return {
      ok: false,
      error: `Stimulus checks size must be between ${STIMULUS_CHECKS_MIN_GDP_PCT}% and ${STIMULUS_CHECKS_MAX_GDP_PCT}% of GDP.`,
    };
  }
  const durationRaw = raw.durationTurns ?? STIMULUS_CHECKS_DEFAULT_DURATION_TURNS;
  if (
    typeof durationRaw !== "number" ||
    !Number.isInteger(durationRaw) ||
    durationRaw < STIMULUS_CHECKS_MIN_DURATION_TURNS ||
    durationRaw > STIMULUS_CHECKS_MAX_DURATION_TURNS
  ) {
    return {
      ok: false,
      error: `Stimulus checks duration must be a whole number between ${STIMULUS_CHECKS_MIN_DURATION_TURNS} and ${STIMULUS_CHECKS_MAX_DURATION_TURNS} turns.`,
    };
  }
  return {
    ok: true,
    provision: {
      type: "stimulus_checks",
      gdpPercent,
      durationTurns: durationRaw,
    },
  };
}

export type StimulusEligibilityResult =
  | { eligible: true }
  | { eligible: false; reason: "active_program" | "cooldown"; untilTurn: number; error: string };

/** Enforce one active program per country plus a 12-turn cooldown after completion. */
export function stimulusChecksEligibility(
  programs: ReadonlyArray<
    Pick<
      StimulusCheckProgram,
      "status" | "endTurn" | "cooldownUntilTurn" | "disbursedTurns" | "durationTurns"
    >
  >,
  currentTurn: number
): StimulusEligibilityResult {
  for (const program of programs) {
    const stillRunning =
      program.status === "active" &&
      currentTurn <= program.endTurn &&
      program.disbursedTurns < program.durationTurns;
    if (stillRunning) {
      return {
        eligible: false,
        reason: "active_program",
        untilTurn: program.endTurn,
        error: `A stimulus checks program is already active through turn ${program.endTurn}. Wait for it to finish before enacting another.`,
      };
    }
  }
  let latestCooldown = -1;
  for (const program of programs) {
    const cooldownEnd =
      program.cooldownUntilTurn ?? program.endTurn + STIMULUS_CHECKS_COOLDOWN_TURNS;
    if (cooldownEnd > latestCooldown) latestCooldown = cooldownEnd;
  }
  if (latestCooldown > currentTurn) {
    const remaining = latestCooldown - currentTurn;
    return {
      eligible: false,
      reason: "cooldown",
      untilTurn: latestCooldown,
      error: `Stimulus checks are on cooldown until turn ${latestCooldown} (${remaining} turn${remaining === 1 ? "" : "s"} remaining).`,
    };
  }
  return { eligible: true };
}

/** Freeze total authorized spending and disbursement schedule at enactment. */
export function buildStimulusCheckSchedule(input: {
  gdpBaseLocal: number;
  gdpPercent: number;
  durationTurns: number;
  enactedTurn: number;
}): {
  gdpBaseLocal: number;
  totalAuthorizedLocal: number;
  startTurn: number;
  endTurn: number;
  cooldownUntilTurn: number;
} {
  const gdpBaseLocal =
    Number.isFinite(input.gdpBaseLocal) && input.gdpBaseLocal > 0 ? input.gdpBaseLocal : 0;
  const clampedPct = Math.max(
    STIMULUS_CHECKS_MIN_GDP_PCT,
    Math.min(STIMULUS_CHECKS_MAX_GDP_PCT, input.gdpPercent)
  );
  const durationTurns = Math.max(
    STIMULUS_CHECKS_MIN_DURATION_TURNS,
    Math.min(STIMULUS_CHECKS_MAX_DURATION_TURNS, Math.trunc(input.durationTurns))
  );
  const totalAuthorizedLocal = Math.round(gdpBaseLocal * (clampedPct / 100));
  const startTurn = input.enactedTurn + 1;
  const endTurn = input.enactedTurn + durationTurns;
  const cooldownUntilTurn = endTurn + STIMULUS_CHECKS_COOLDOWN_TURNS;
  return {
    gdpBaseLocal,
    totalAuthorizedLocal,
    startTurn,
    endTurn,
    cooldownUntilTurn,
  };
}

/** Exact integer book tranche for `turn`; final tranche absorbs any rounding remainder. */
export function stimulusTrancheBookLocal(input: {
  totalAuthorizedLocal: number;
  durationTurns: number;
  startTurn: number;
  turn: number;
}): number {
  const { totalAuthorizedLocal, durationTurns, startTurn, turn } = input;
  if (!(totalAuthorizedLocal > 0) || !Number.isInteger(durationTurns) || durationTurns < 1) {
    return 0;
  }
  const index = turn - startTurn;
  if (index < 0 || index >= durationTurns) return 0;
  const base = Math.floor(totalAuthorizedLocal / durationTurns);
  if (index === durationTurns - 1) {
    return totalAuthorizedLocal - base * (durationTurns - 1);
  }
  return base;
}

export interface StimulusTurnFundingPlan {
  targetCashOutlayLocal: number;
  availableCashBeforeLocal: number;
  shortfallCashLocal: number;
  requiredBondFaceLocal: number;
}

/**
 * Plan cash-first funding and shortfall sovereign bond face for one turn's
 * stimulus tranche. Respects `treasuryCashScale` (fiscalScale stage >= 2 on
 * non-reset treasuries) and `poolCashPerFace` (fiscalScale stage >= 3).
 */
export function planStimulusTurnFunding(input: {
  trancheBookLocal: number;
  treasuryCashScale: number;
  availableCashLocal: number;
  poolCashPerFace: number;
  bondUnitFaceValue: number;
  treasuryCashLedgerEnabled: boolean;
}): StimulusTurnFundingPlan {
  const book = Number.isFinite(input.trancheBookLocal) ? Math.max(0, input.trancheBookLocal) : 0;
  const scale =
    Number.isFinite(input.treasuryCashScale) && input.treasuryCashScale > 0
      ? Math.min(1, input.treasuryCashScale)
      : 1;
  const targetCashOutlayLocal = input.treasuryCashLedgerEnabled
    ? Math.round(book * scale * 100) / 100
    : book;
  const availableCashBeforeLocal = Number.isFinite(input.availableCashLocal)
    ? Math.max(0, input.availableCashLocal)
    : 0;
  const shortfallCashLocal = Math.max(0, targetCashOutlayLocal - availableCashBeforeLocal);
  const unitFace = input.bondUnitFaceValue > 0 ? input.bondUnitFaceValue : 1000;
  const cashPerFace =
    Number.isFinite(input.poolCashPerFace) && input.poolCashPerFace > 0
      ? Math.min(1, input.poolCashPerFace)
      : 1;
  const cashPerUnit = unitFace * cashPerFace;
  const requiredUnits = shortfallCashLocal > 0 ? Math.ceil(shortfallCashLocal / cashPerUnit) : 0;
  const requiredBondFaceLocal = requiredUnits * unitFace;
  return {
    targetCashOutlayLocal,
    availableCashBeforeLocal,
    shortfallCashLocal,
    requiredBondFaceLocal,
  };
}

export interface StimulusWalletAllocation {
  walletCredits: Array<{ walletId: string; stateId: string; amountLocal: number }>;
  walletDistributedLocal: number;
  wideEconomyBurnLocal: number;
}

/**
 * Distribute a turn's funded stimulus outlay across a country's state household
 * wallets weighted by population/state weight, scaled by `plantShare` so a
 * ramping producer economy receives a proportional demand boost without
 * over-injecting book-scale cash into a partial-scale market.
 */
export function allocateStimulusToWallets(input: {
  fundedCashLocal: number;
  trancheBookLocal: number;
  targetCashOutlayLocal: number;
  plantShare: number;
  wallets: ReadonlyArray<{ accountId: string; stateId: string }>;
  stateWeights?: ReadonlyMap<string, number>;
  treasuryCashLedgerEnabled: boolean;
}): StimulusWalletAllocation {
  const fundedCash = Number.isFinite(input.fundedCashLocal)
    ? Math.max(0, input.fundedCashLocal)
    : 0;
  if (!(fundedCash > 0) || input.wallets.length === 0) {
    return { walletCredits: [], walletDistributedLocal: 0, wideEconomyBurnLocal: fundedCash };
  }
  const share =
    Number.isFinite(input.plantShare) && input.plantShare > 0 ? Math.min(1, input.plantShare) : 0;
  if (!(share > 0)) {
    return { walletCredits: [], walletDistributedLocal: 0, wideEconomyBurnLocal: fundedCash };
  }
  const fundedRatio =
    input.targetCashOutlayLocal > 0 ? Math.min(1, fundedCash / input.targetCashOutlayLocal) : 1;
  const desiredWalletTotal = input.trancheBookLocal * share * fundedRatio;
  // Never credit more real cash to wallets than was debited from the Treasury.
  const walletBudgetLocal = input.treasuryCashLedgerEnabled
    ? Math.min(fundedCash, desiredWalletTotal)
    : desiredWalletTotal;
  const roundedBudget = Math.round(walletBudgetLocal * 100) / 100;
  if (!(roundedBudget > 0)) {
    return { walletCredits: [], walletDistributedLocal: 0, wideEconomyBurnLocal: fundedCash };
  }
  const sorted = [...input.wallets].sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
  const weightOf = (stateId: string) => {
    const w = input.stateWeights?.get(stateId);
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0;
  };
  const totalWeight = sorted.reduce((sum, w) => sum + weightOf(w.stateId), 0);
  const walletCredits: Array<{ walletId: string; stateId: string; amountLocal: number }> = [];
  let distributed = 0;
  for (let i = 0; i < sorted.length; i++) {
    const w = sorted[i];
    const frac = totalWeight > 0 ? weightOf(w.stateId) / totalWeight : 1 / sorted.length;
    const raw = i === sorted.length - 1 ? roundedBudget - distributed : roundedBudget * frac;
    const amountLocal = Math.max(0, Math.round(raw * 100) / 100);
    if (amountLocal > 0) {
      walletCredits.push({ walletId: w.accountId, stateId: w.stateId, amountLocal });
      distributed = Math.round((distributed + amountLocal) * 100) / 100;
    }
  }
  // Guard against floating-point overshoot vs fundedCash.
  if (input.treasuryCashLedgerEnabled && distributed > fundedCash && walletCredits.length > 0) {
    const excess = Math.round((distributed - fundedCash) * 100) / 100;
    const last = walletCredits[walletCredits.length - 1];
    last.amountLocal = Math.max(0, Math.round((last.amountLocal - excess) * 100) / 100);
    distributed = Math.round((distributed - excess) * 100) / 100;
  }
  const wideEconomyBurnLocal = Math.max(0, Math.round((fundedCash - distributed) * 100) / 100);
  return {
    walletCredits: walletCredits.filter((c) => c.amountLocal > 0),
    walletDistributedLocal: distributed,
    wideEconomyBurnLocal,
  };
}

/**
 * Legacy / commodity-market household demand multiplier for one turn's settled
 * legislative stimulus checks. Composes independently beside crisis
 * `financialDemandByCountry` without modifying or colliding with it.
 */
export function stimulusCommodityDemandMultiplier(input: {
  gdpLocal: number;
  disbursedBookLocal: number;
  turnsPerYear?: number;
}): number {
  const turnsPerYear = input.turnsPerYear ?? TURNS_PER_YEAR;
  if (
    !Number.isFinite(input.gdpLocal) ||
    input.gdpLocal <= 0 ||
    !Number.isFinite(input.disbursedBookLocal) ||
    input.disbursedBookLocal <= 0 ||
    !Number.isFinite(turnsPerYear) ||
    turnsPerYear <= 0
  ) {
    return 1;
  }
  const annualizedGdpShare = (input.disbursedBookLocal * turnsPerYear) / input.gdpLocal;
  const delta = Math.max(
    0,
    Math.min(STIMULUS_CHECKS_MAX_COMMODITY_DEMAND_DELTA, annualizedGdpShare)
  );
  return 1 + delta;
}

/**
 * NPP ideological alignment for stimulus checks on the economic axis (-5 left
 * to +5 right). Direct fiscal stimulus leans Keynesian/left-of-center, with
 * larger packages drawing stronger fiscal-hawk opposition on the right.
 */
export function stimulusChecksIdeologyAlignment(economicAxis: number, gdpPercent: number): number {
  const econ = Number.isFinite(economicAxis) ? Math.max(-5, Math.min(5, economicAxis)) : 0;
  const sizeScale = Math.max(0.35, Math.min(1, gdpPercent / STIMULUS_CHECKS_MAX_GDP_PCT));
  // Center legislators remain mildly receptive (+15), left supports strongly,
  // right fiscal hawks resist proportionally to package size.
  const score = (-econ * 14 + 12) * sizeScale;
  return Math.max(-100, Math.min(100, score));
}

export function describeStimulusChecksProvision(provision: StimulusChecksProvision): string {
  const pct = Number(provision.gdpPercent.toFixed(2));
  const turns = provision.durationTurns;
  return `${pct}% of GDP spread over ${turns} turn${turns === 1 ? "" : "s"}`;
}

export type StimulusApprovalProgramInput<TId = string> = Pick<
  StimulusCheckProgram<TId>,
  "_id" | "countryId" | "gdpPercent" | "durationTurns" | "startTurn" | "endTurn"
> & {
  disbursements?: ReadonlyArray<
    Pick<StimulusCheckTurnDisbursement<TId>, "turn" | "paidLocal" | "targetCashOutlayLocal">
  >;
};

/**
 * Short-term national government approval modifier for an active or recently
 * completed legislative stimulus checks program. Scales with package size
 * (up to +4.0 points at 2% of GDP), weights by the share actually funded so
 * unfunded announcements cannot farm free approval, holds full strength during
 * disbursement (`startTurn`..`endTurn`), and tapers linearly to zero over
 * `STIMULUS_CHECKS_APPROVAL_TAPER_TURNS` turns afterward.
 */
export function stimulusChecksApprovalModifier<TId = string>(
  program: StimulusApprovalProgramInput<TId>,
  turn: number
): ActiveModifier | null {
  if (
    !Number.isFinite(turn) ||
    !Number.isFinite(program.gdpPercent) ||
    !(program.gdpPercent > 0) ||
    turn < program.startTurn
  ) {
    return null;
  }
  const expiresTurn = program.endTurn + STIMULUS_CHECKS_APPROVAL_TAPER_TURNS;
  if (turn >= expiresTurn) return null;

  const settled = (program.disbursements ?? []).filter(
    (entry) => entry.turn <= turn && entry.targetCashOutlayLocal > 0
  );
  if (settled.length === 0) return null;

  let totalPaid = 0;
  let totalTarget = 0;
  for (const entry of settled) {
    totalPaid += Math.max(0, entry.paidLocal);
    totalTarget += Math.max(0, entry.targetCashOutlayLocal);
  }
  if (!(totalPaid > 0) || !(totalTarget > 0)) return null;

  const fundedRatio = Math.min(1, totalPaid / totalTarget);
  const taperFactor =
    turn <= program.endTurn
      ? 1
      : Math.max(0, 1 - (turn - program.endTurn) / STIMULUS_CHECKS_APPROVAL_TAPER_TURNS);
  const maxBoost = Math.min(
    STIMULUS_CHECKS_APPROVAL_MAX_POINTS,
    program.gdpPercent * STIMULUS_CHECKS_APPROVAL_PER_GDP_PCT
  );
  const effect = Math.round(maxBoost * fundedRatio * taperFactor * 10) / 10;
  if (!(effect > 0)) return null;

  const pct = Number(program.gdpPercent.toFixed(2));
  const turnWord = program.durationTurns === 1 ? "turn" : "turns";
  return {
    id: `stimulus_checks:${String(program._id)}`,
    label: "Stimulus checks",
    effect,
    marginEffect: 0,
    source: "fiscal",
    detail:
      turn <= program.endTurn
        ? `Temporary household stimulus checks (${pct}% of GDP over ${program.durationTurns} ${turnWord}) boosting public sentiment while payments are active.`
        : `Residual public goodwill from recent stimulus checks (${pct}% of GDP), tapering off through turn ${expiresTurn - 1}.`,
    sinceTurn: program.startTurn,
    expiresTurn,
  };
}

/** Group active and tapering stimulus checks approval modifiers by country. */
export function collectStimulusChecksApprovalModifiers<TId = string>(
  programs: ReadonlyArray<StimulusApprovalProgramInput<TId>>,
  turn: number
): Map<string, ActiveModifier[]> {
  const byCountry = new Map<string, ActiveModifier[]>();
  for (const program of programs) {
    const mod = stimulusChecksApprovalModifier(program, turn);
    if (!mod) continue;
    const list = byCountry.get(program.countryId) ?? [];
    list.push(mod);
    byCountry.set(program.countryId, list);
  }
  return byCountry;
}
