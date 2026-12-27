/**
 * Pure foreign operating license conditions and national-security ban rules (S#263, S#57).
 * Portable: no database, clock, rng, env, or network access.
 */

export type OperatingLicenseStatus = "active" | "suspended" | "revoked";

export type BanJustification = "national_security" | "sanctions" | "antitrust" | "commercial";

export const LICENSE_REVOCATION_FREEZE_TURNS = 12;
export const LICENSE_REVOCATION_REENTRY_BAN_TURNS = 48;
export const LICENSE_SUSPENSION_MIN_TURNS = 12;
export const LICENSE_SUSPENSION_MAX_TURNS = 24;

export interface OperatingLicenseConditions {
  marketShareCapPct?: number;
  reinvestmentFloorPct?: number;
  minimumWageFloor?: number;
  requireFinancialDisclosure?: boolean;
}

export interface OperatingLicenseState {
  status: OperatingLicenseStatus;
  conditions: OperatingLicenseConditions;
  suspendedUntilTurn?: number;
  freezeEndsTurn?: number;
  reentryBanUntilTurn?: number;
}

export function suspendOperatingLicense(
  current: OperatingLicenseState,
  currentTurn: number,
  durationTurns: number
): OperatingLicenseState {
  const clamped = Math.max(
    LICENSE_SUSPENSION_MIN_TURNS,
    Math.min(LICENSE_SUSPENSION_MAX_TURNS, Math.trunc(durationTurns))
  );
  return {
    ...current,
    status: "suspended",
    suspendedUntilTurn: currentTurn + clamped,
  };
}

export function revokeOperatingLicense(
  current: OperatingLicenseState,
  currentTurn: number
): OperatingLicenseState {
  return {
    ...current,
    status: "revoked",
    freezeEndsTurn: currentTurn + LICENSE_REVOCATION_FREEZE_TURNS,
    reentryBanUntilTurn: currentTurn + LICENSE_REVOCATION_REENTRY_BAN_TURNS,
  };
}

/** True when a foreign corporation is barred from opening/acquiring sites on `turn`. */
export function isLicenseBlockingEntry(state: OperatingLicenseState, turn: number): boolean {
  if (state.status === "suspended") {
    return state.suspendedUntilTurn == null || turn < state.suspendedUntilTurn;
  }
  if (state.status === "revoked") {
    return state.reentryBanUntilTurn == null || turn < state.reentryBanUntilTurn;
  }
  return false;
}

/** Checks active license conditions against a corporation's local metrics. */
export function evaluateLicenseBreaches(
  conditions: OperatingLicenseConditions,
  metrics: {
    marketSharePct?: number;
    reinvestmentPct?: number;
    sectorWage?: number;
    disclosesFinancials?: boolean;
  }
): string[] {
  const breaches: string[] = [];
  if (
    conditions.marketShareCapPct != null &&
    metrics.marketSharePct != null &&
    metrics.marketSharePct > conditions.marketShareCapPct
  ) {
    breaches.push("market_share_cap");
  }
  if (
    conditions.reinvestmentFloorPct != null &&
    metrics.reinvestmentPct != null &&
    metrics.reinvestmentPct < conditions.reinvestmentFloorPct
  ) {
    breaches.push("reinvestment_floor");
  }
  if (
    conditions.minimumWageFloor != null &&
    metrics.sectorWage != null &&
    metrics.sectorWage < conditions.minimumWageFloor
  ) {
    breaches.push("minimum_wage_floor");
  }
  if (conditions.requireFinancialDisclosure && metrics.disclosesFinancials === false) {
    breaches.push("financial_disclosure");
  }
  return breaches;
}

/**
 * Infamy impact on the banning leader (President/Governor) depending on stated
 * justification and whether the target is a hostile-state actor or clean company.
 */
export function computeCompanyBanInfamyDelta(input: {
  justification: BanJustification;
  targetIsForeign: boolean;
  targetEthicsScore?: number;
  enactedByStateLevel?: boolean;
}): number {
  const base: Record<BanJustification, number> = {
    national_security: input.targetIsForeign ? 1 : 4,
    sanctions: input.targetIsForeign ? 1.5 : 5,
    antitrust: 0.5,
    commercial: 6,
  };
  let delta = base[input.justification];
  if (typeof input.targetEthicsScore === "number" && Number.isFinite(input.targetEthicsScore)) {
    if (input.targetEthicsScore < 40) delta -= 1;
    else if (input.targetEthicsScore >= 80) delta += 2;
  }
  if (input.enactedByStateLevel) delta += 1;
  return Math.max(0, Math.round(delta * 10) / 10);
}
