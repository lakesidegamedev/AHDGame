/**
 * Corporate conduct score from public records.
 * Portable: no database, clock, rng, env, or network access.
 */
import type { BanJustification } from "./foreignOperatingLicense";

export type EthicsTier = "exemplary" | "sound" | "questionable" | "predatory";

export const ETHICS_BASELINE = 75;

export interface EthicsInputs {
  /** 0 to 100, set by boardroom events; absent on companies without any. */
  boardReputation?: number;
  hasAntitrustCase: boolean;
  hasDivestitureOrder: boolean;
  /** Bank loans the company has defaulted on. */
  loanDefaults: number;
  /** Supported reasons behind live licence actions, one per host country. */
  licenceActions: readonly BanJustification[];
}

export interface EthicsFactor {
  label: string;
  points: number;
}

export interface EthicsScore {
  score: number;
  tier: EthicsTier;
  /** Everything that moved the score away from the baseline. */
  factors: EthicsFactor[];
}

export function ethicsTierFor(score: number): EthicsTier {
  if (score >= 80) return "exemplary";
  if (score >= 60) return "sound";
  if (score >= 40) return "questionable";
  return "predatory";
}

/** A ban signed for commercial reasons says nothing about the company, so it does not count. */
export function computeCorporateEthicsScore(input: EthicsInputs): EthicsScore {
  const reputation = Math.max(0, Math.min(100, input.boardReputation ?? 50));
  const sanctioned = input.licenceActions.filter((reason) => reason !== "commercial").length;
  const factors = [
    { label: "Board reputation", points: Math.round((reputation - 50) * 0.4) },
    { label: "Open competition case", points: input.hasAntitrustCase ? -10 : 0 },
    { label: "Ordered to sell off holdings", points: input.hasDivestitureOrder ? -15 : 0 },
    { label: "Defaulted bank loans", points: -Math.min(30, Math.max(0, input.loanDefaults) * 10) },
    { label: "Foreign licence actions", points: -Math.min(21, sanctioned * 7) },
  ].filter((factor) => factor.points !== 0);
  const total = factors.reduce((sum, factor) => sum + factor.points, ETHICS_BASELINE);
  const score = Math.max(0, Math.min(100, total));
  return { score, tier: ethicsTierFor(score), factors };
}
