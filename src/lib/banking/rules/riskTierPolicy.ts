/**
 * Risk-tiered lending policy rules for private banks.
 *
 * Allows bank CEOs to configure risk-tier spread add-ons, minimum debt-service
 * coverage multipliers, and collateral/leverage cap factors by borrower credit
 * tier (`clean`, `priorDefault`, `activePenalty`). Unconfigured charters use
 * neutral defaults (0 pp spread, 1.0x coverage, 1.0 collateral factor) so
 * existing banks keep identical underwriting behavior.
 */

import type { BorrowerCreditFlag } from "./loanRecourse";

export type BorrowerCreditTier = "clean" | "priorDefault" | "activePenalty";

export const BORROWER_CREDIT_TIERS: readonly BorrowerCreditTier[] = [
  "clean",
  "priorDefault",
  "activePenalty",
] as const;

export const BORROWER_CREDIT_TIER_LABELS: Record<BorrowerCreditTier, string> = {
  clean: "Clean",
  priorDefault: "Prior default",
  activePenalty: "Active penalty",
};

export interface RiskTierTerms {
  /** Additional spread in percentage points added to the bank's lending rate (0..25). */
  spreadAddOnPp: number;
  /** Minimum debt-service coverage multiplier (1.0..5.0; 1.0 = standard DTI cap). */
  minCoverageMultiplier: number;
  /** Corporate equity/collateral cap factor (0.1..1.0; 1.0 = full standard cap). */
  collateralCapFactor: number;
}

export type RiskTierLendingPolicy = Record<BorrowerCreditTier, RiskTierTerms>;

export const RISK_TIER_SPREAD_MIN_PP = 0;
export const RISK_TIER_SPREAD_MAX_PP = 25;
export const RISK_TIER_COVERAGE_MIN = 1;
export const RISK_TIER_COVERAGE_MAX = 5;
export const RISK_TIER_COLLATERAL_MIN = 0.1;
export const RISK_TIER_COLLATERAL_MAX = 1;

export const DEFAULT_RISK_TIER_TERMS: Readonly<RiskTierTerms> = {
  spreadAddOnPp: 0,
  minCoverageMultiplier: 1,
  collateralCapFactor: 1,
};

export const DEFAULT_RISK_TIER_LENDING_POLICY: Readonly<RiskTierLendingPolicy> = {
  clean: { ...DEFAULT_RISK_TIER_TERMS },
  priorDefault: { ...DEFAULT_RISK_TIER_TERMS },
  activePenalty: { ...DEFAULT_RISK_TIER_TERMS },
};

export function classifyBorrowerCreditTier(
  flag: BorrowerCreditFlag | null | undefined
): BorrowerCreditTier {
  if (flag?.active) return "activePenalty";
  if ((flag?.defaultCount ?? 0) > 0) return "priorDefault";
  return "clean";
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function normalizeTierTerms(raw?: Partial<RiskTierTerms> | null): RiskTierTerms {
  return {
    spreadAddOnPp:
      Math.round(
        clamp(
          raw?.spreadAddOnPp ?? DEFAULT_RISK_TIER_TERMS.spreadAddOnPp,
          RISK_TIER_SPREAD_MIN_PP,
          RISK_TIER_SPREAD_MAX_PP,
          DEFAULT_RISK_TIER_TERMS.spreadAddOnPp
        ) * 100
      ) / 100,
    minCoverageMultiplier:
      Math.round(
        clamp(
          raw?.minCoverageMultiplier ?? DEFAULT_RISK_TIER_TERMS.minCoverageMultiplier,
          RISK_TIER_COVERAGE_MIN,
          RISK_TIER_COVERAGE_MAX,
          DEFAULT_RISK_TIER_TERMS.minCoverageMultiplier
        ) * 100
      ) / 100,
    collateralCapFactor:
      Math.round(
        clamp(
          raw?.collateralCapFactor ?? DEFAULT_RISK_TIER_TERMS.collateralCapFactor,
          RISK_TIER_COLLATERAL_MIN,
          RISK_TIER_COLLATERAL_MAX,
          DEFAULT_RISK_TIER_TERMS.collateralCapFactor
        ) * 100
      ) / 100,
  };
}

export function normalizeRiskTierPolicy(
  raw?: Partial<Record<BorrowerCreditTier, Partial<RiskTierTerms>>> | null
): RiskTierLendingPolicy {
  return {
    clean: normalizeTierTerms(raw?.clean),
    priorDefault: normalizeTierTerms(raw?.priorDefault),
    activePenalty: normalizeTierTerms(raw?.activePenalty),
  };
}

export function validateRiskTierPolicy(
  raw: Partial<Record<BorrowerCreditTier, Partial<RiskTierTerms>>> | null | undefined
): { ok: true; policy: RiskTierLendingPolicy } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Risk-tier lending policy payload is required." };
  }
  for (const tier of BORROWER_CREDIT_TIERS) {
    const entry = raw[tier];
    if (!entry) continue;
    if (
      entry.spreadAddOnPp !== undefined &&
      (!Number.isFinite(entry.spreadAddOnPp) ||
        entry.spreadAddOnPp < RISK_TIER_SPREAD_MIN_PP ||
        entry.spreadAddOnPp > RISK_TIER_SPREAD_MAX_PP)
    ) {
      return {
        ok: false,
        error: `${BORROWER_CREDIT_TIER_LABELS[tier]} spread add-on must be between ${RISK_TIER_SPREAD_MIN_PP} and ${RISK_TIER_SPREAD_MAX_PP} pp.`,
      };
    }
    if (
      entry.minCoverageMultiplier !== undefined &&
      (!Number.isFinite(entry.minCoverageMultiplier) ||
        entry.minCoverageMultiplier < RISK_TIER_COVERAGE_MIN ||
        entry.minCoverageMultiplier > RISK_TIER_COVERAGE_MAX)
    ) {
      return {
        ok: false,
        error: `${BORROWER_CREDIT_TIER_LABELS[tier]} minimum coverage multiplier must be between ${RISK_TIER_COVERAGE_MIN}x and ${RISK_TIER_COVERAGE_MAX}x.`,
      };
    }
    if (
      entry.collateralCapFactor !== undefined &&
      (!Number.isFinite(entry.collateralCapFactor) ||
        entry.collateralCapFactor < RISK_TIER_COLLATERAL_MIN ||
        entry.collateralCapFactor > RISK_TIER_COLLATERAL_MAX)
    ) {
      return {
        ok: false,
        error: `${BORROWER_CREDIT_TIER_LABELS[tier]} collateral cap factor must be between ${Math.round(RISK_TIER_COLLATERAL_MIN * 100)}% and ${Math.round(RISK_TIER_COLLATERAL_MAX * 100)}%.`,
      };
    }
  }
  return { ok: true, policy: normalizeRiskTierPolicy(raw) };
}

export interface AppliedRiskTierTerms {
  tier: BorrowerCreditTier;
  terms: RiskTierTerms;
  adjustedRatePercent: number;
  adjustedIncomeCap: number;
  adjustedEquityCap: number | undefined;
}

export function applyRiskTierTerms(input: {
  baseRatePercent: number;
  baseIncomeCap: number;
  baseEquityCap?: number;
  tier?: BorrowerCreditTier | null;
  policy?: Partial<Record<BorrowerCreditTier, Partial<RiskTierTerms>>> | null;
}): AppliedRiskTierTerms {
  const tier: BorrowerCreditTier = input.tier ?? "clean";
  const policy = normalizeRiskTierPolicy(input.policy);
  const terms = policy[tier];
  const adjustedRatePercent = Math.max(
    0,
    Math.round((input.baseRatePercent + terms.spreadAddOnPp) * 100) / 100
  );
  const adjustedIncomeCap =
    Number.isFinite(input.baseIncomeCap) && input.baseIncomeCap > 0
      ? Math.floor(input.baseIncomeCap / terms.minCoverageMultiplier)
      : 0;
  const adjustedEquityCap =
    input.baseEquityCap === undefined
      ? undefined
      : Number.isFinite(input.baseEquityCap) && input.baseEquityCap > 0
        ? Math.floor(input.baseEquityCap * terms.collateralCapFactor)
        : 0;

  return {
    tier,
    terms,
    adjustedRatePercent,
    adjustedIncomeCap,
    adjustedEquityCap,
  };
}
