/**
 * Pure corporate ethics scoring and ranking rules (S#173).
 * Portable: no database, clock, rng, env, or network access.
 */

export type EthicsTier = "exemplary" | "sound" | "questionable" | "predatory";

export interface EthicsInputs {
  corporationId: string;
  name: string;
  boardReputation?: number | null;
  boardScandals?: number | null;
  hasActiveAntitrustCase?: boolean;
  hasAntitrustDivestiture?: boolean;
  dilutiveIssuances?: number | null;
  operatingRestrictions?: number | null;
  shareBuybackAbuseCount?: number | null;
}

export interface EthicsScore {
  corporationId: string;
  name: string;
  score: number;
  tier: EthicsTier;
  penalties: {
    scandals: number;
    antitrust: number;
    dilutionAndBuybacks: number;
    restrictions: number;
    reputationAdjustment: number;
  };
}

function safeNonNeg(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

export function ethicsTierFor(score: number): EthicsTier {
  if (score >= 80) return "exemplary";
  if (score >= 60) return "sound";
  if (score >= 35) return "questionable";
  return "predatory";
}

/**
 * Scores a corporation's ethics on a 0..100 scale starting from 75 baseline,
 * adjusted by board reputation and penalized for scandals, antitrust actions,
 * dilutive/manipulative equity actions, and host-country operating restrictions.
 */
export function computeCorporateEthicsScore(input: EthicsInputs): EthicsScore {
  const repRaw =
    typeof input.boardReputation === "number" && Number.isFinite(input.boardReputation)
      ? Math.max(0, Math.min(100, input.boardReputation))
      : 50;
  const reputationAdjustment = Math.round((repRaw - 50) * 0.4 * 10) / 10;
  const scandals = Math.min(35, Math.round(safeNonNeg(input.boardScandals) * 8 * 10) / 10);
  const antitrust =
    (input.hasActiveAntitrustCase ? 10 : 0) + (input.hasAntitrustDivestiture ? 15 : 0);
  const dilutionAndBuybacks = Math.min(
    25,
    Math.round(
      (safeNonNeg(input.dilutiveIssuances) * 4 + safeNonNeg(input.shareBuybackAbuseCount) * 6) * 10
    ) / 10
  );
  const restrictions = Math.min(
    20,
    Math.round(safeNonNeg(input.operatingRestrictions) * 7 * 10) / 10
  );

  const raw = 75 + reputationAdjustment - scandals - antitrust - dilutionAndBuybacks - restrictions;
  const score = Math.max(0, Math.min(100, Math.round(raw * 10) / 10));

  return {
    corporationId: input.corporationId,
    name: input.name,
    score,
    tier: ethicsTierFor(score),
    penalties: {
      scandals,
      antitrust,
      dilutionAndBuybacks,
      restrictions,
      reputationAdjustment,
    },
  };
}

/** Ranks corporations from highest ethics score to lowest (name tie-break). */
export function rankCorporationsByEthics(items: readonly EthicsInputs[]): EthicsScore[] {
  return items
    .map(computeCorporateEthicsScore)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
