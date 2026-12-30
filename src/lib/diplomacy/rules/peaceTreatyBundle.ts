import type { PeaceTerm } from "@/lib/military/peaceTerm";

export interface PeaceTreatyBundleValidation {
  ok: boolean;
  error?: string;
}

/**
 * Validate a multi-clause peace treaty bundle for mediation and future
 * multi-term offers. Prevents duplicate/conflicting clause kinds while allowing
 * realistic combinations like `indemnity + demilitarisation + region_cession`.
 */
export function validatePeaceTreatyBundle(
  clauses: readonly PeaceTerm[]
): PeaceTreatyBundleValidation {
  if (clauses.length === 0) {
    return { ok: false, error: "A peace treaty package must contain at least one clause." };
  }
  if (clauses.length > 4) {
    return { ok: false, error: "A peace treaty package may contain at most 4 clauses." };
  }

  const kinds = new Set<PeaceTerm["kind"]>();
  for (const clause of clauses) {
    if (clause.kind !== "region_cession" && kinds.has(clause.kind)) {
      return { ok: false, error: `Duplicate clause kind in bundle: ${clause.kind}.` };
    }
    kinds.add(clause.kind);
  }

  if (kinds.has("white_peace") && clauses.length > 1) {
    return {
      ok: false,
      error: "White peace cannot be combined with punitive clauses in the same package.",
    };
  }

  return { ok: true };
}

export interface LeverageInput {
  /** Side's front control share (0..100). */
  ownControlPct: number;
  /** Own war exhaustion (-25..1; more negative = more exhausted). */
  ownExhaustion: number;
  /** Enemy war exhaustion (-25..1; more negative = more exhausted). */
  enemyExhaustion: number;
  /** Severity score of clauses demanded against the enemy (0..100). */
  demandSeverity: number;
}

/**
 * Estimate acceptance probability (0..100) for AI/UI negotiation feedback.
 * Pure heuristic so players see clearly *why* a treaty package is likely to fly.
 */
export function estimatePeaceAcceptance(input: LeverageInput): number {
  const frontDelta = input.ownControlPct - 50; // -50..+50
  const exhaustionAdvantage = input.ownExhaustion - input.enemyExhaustion; // positive = enemy more tired
  const raw = 50 + frontDelta * 0.7 + exhaustionAdvantage * 1.4 - input.demandSeverity * 0.55;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export function demandSeverityForClauses(clauses: readonly PeaceTerm[]): number {
  let score = 0;
  for (const clause of clauses) {
    switch (clause.kind) {
      case "white_peace":
        score += 5;
        break;
      case "indemnity":
        score += 25;
        break;
      case "demilitarisation":
        score += 20;
        break;
      case "region_cession":
        score += 40;
        break;
      case "regime_change":
        score += 55;
        break;
      case "reunification":
        score += 50;
        break;
    }
  }
  return Math.min(100, score);
}
