export interface SanctionsEvasionEmbargoFact {
  sourceCountry: string;
  targetCountry: string;
  commodity: string;
  mode: string;
  expiresTurn?: number;
}

export interface SanctionsEvasionChannel {
  id: string;
  enforcerCountry: string;
  sanctionedCountry: string;
  intermediaryCountry: string;
  commodity: string;
  /** Estimated share of blocked trade rerouted (0..0.45). */
  rerouteShare: number;
  /** Suspicion score (0..100); >= 50 unlocks secondary sanctions warning. */
  suspicionScore: number;
  /** True when eligible for secondary-sanctions retaliation. */
  secondarySanctionEligible: boolean;
}

/**
 * Pure detector identifying neutral transshipment corridors around active
 * embargoes. Neutral countries not enforcing the embargo against the target
 * and not themselves embargoed by the enforcer show up as potential rerouting
 * intermediaries.
 */
export function detectSanctionsEvasionChannels(params: {
  embargoes: readonly SanctionsEvasionEmbargoFact[];
  candidateCountries: readonly string[];
  currentTurn: number;
  /** Optional trade-volume hint per country (higher trade hub -> higher suspicion). */
  tradeVolumeByCountry?: Readonly<Record<string, number>>;
  /** Optional sanctions-enforcement multiplier scaling rerouteShare (<1 tighter). */
  evasionClampMult?: number;
  /** Optional per-enforcer-country multiplier scaling rerouteShare. */
  evasionClampMultByCountry?: Readonly<Record<string, number>>;
}): SanctionsEvasionChannel[] {
  const active = params.embargoes.filter(
    (e) =>
      e.mode === "block" && (e.expiresTurn === undefined || e.expiresTurn >= params.currentTurn)
  );
  if (active.length === 0) return [];

  const blocks = new Set(active.map((e) => `${e.sourceCountry}:${e.targetCountry}:${e.commodity}`));
  const isBlocked = (src: string, tgt: string, commodity: string) =>
    blocks.has(`${src}:${tgt}:all`) || blocks.has(`${src}:${tgt}:${commodity}`);

  const out: SanctionsEvasionChannel[] = [];
  const seen = new Set<string>();

  for (const embargo of active) {
    for (const intermediary of params.candidateCountries) {
      if (intermediary === embargo.sourceCountry || intermediary === embargo.targetCountry) {
        continue;
      }
      // Must trade openly with both enforcer and sanctioned target to act as a conduit.
      if (isBlocked(embargo.sourceCountry, intermediary, embargo.commodity)) continue;
      if (isBlocked(intermediary, embargo.targetCountry, embargo.commodity)) continue;

      const key = `${embargo.sourceCountry}:${embargo.targetCountry}:${intermediary}:${embargo.commodity}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const hubWeight = params.tradeVolumeByCountry?.[intermediary] ?? 1;
      const suspicionScore = Math.min(
        100,
        Math.round((embargo.commodity === "all" ? 55 : 35) + Math.min(40, hubWeight * 12))
      );
      const baseRerouteShare = Math.min(
        0.45,
        Math.round((0.12 + (suspicionScore / 100) * 0.25) * 100) / 100
      );
      const rawMult =
        params.evasionClampMultByCountry?.[embargo.sourceCountry] ?? params.evasionClampMult ?? 1;
      const mult = Number.isFinite(rawMult) ? rawMult : 1;
      const rerouteShare =
        mult === 1
          ? baseRerouteShare
          : Math.round(Math.max(0.05, Math.min(0.65, baseRerouteShare * mult)) * 1000) / 1000;

      out.push({
        id: key,
        enforcerCountry: embargo.sourceCountry,
        sanctionedCountry: embargo.targetCountry,
        intermediaryCountry: intermediary,
        commodity: embargo.commodity,
        rerouteShare,
        suspicionScore,
        secondarySanctionEligible: suspicionScore >= 50,
      });
    }
  }

  return out
    .sort((a, b) => b.suspicionScore - a.suspicionScore || a.id.localeCompare(b.id))
    .slice(0, 40);
}
