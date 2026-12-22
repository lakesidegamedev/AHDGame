/**
 * Slate-level split of a demographic group's vote pool.
 *
 * Per-candidate splitting scales seat count with ballot slots rather than
 * support. A slate's weight is the MEAN of its candidates' appeals, then
 * divided among them by within-slate share, so slate size cancels while weak
 * co-partisans still drag the mean.
 *
 * When candidates carry ideological coordinates, nearby slates also share a
 * spatial niche via similarity-weighted de-crowding (`max(sim*w) / sum(sim*w)`),
 * preventing N similar parties in the same ideological wing from inflating
 * their combined vote share at the expense of distinct wings.
 *
 * Independents are never pooled; each is its own slate, mirroring
 * `eligibilityGroupKey` so eligibility and vote split agree on "party".
 *
 * Byte-identical for one-candidate-per-party races when positions are distant
 * or omitted.
 */

/** Gaussian bandwidth (in -5..+5 policy grid units) for multi-slate niche overlap. */
export const IDEOLOGY_SPLIT_BANDWIDTH = 0.62;

/** Slate key: same-party candidates pool; independents stand alone. */
export function slateKey(party: string | undefined, candidateId: string): string {
  return party && party !== "independent" ? `party:${party}` : `cand:${candidateId}`;
}

export function resolveEffectiveCandidatePosition(
  candidate: {
    charEP: number;
    charSP: number;
    party?: string;
    partyEcon?: number;
    partySocial?: number;
  },
  options?: { useAveragedPositions?: boolean; partyPositionWeight?: number }
): { economicLean: number; socialLean: number } {
  const useAvg =
    options?.useAveragedPositions &&
    candidate.partyEcon != null &&
    candidate.partySocial != null &&
    candidate.party !== "independent";
  if (!useAvg) {
    return { economicLean: candidate.charEP, socialLean: candidate.charSP };
  }
  const pw = options?.partyPositionWeight ?? 1;
  return {
    economicLean: (pw * candidate.partyEcon! + candidate.charEP) / (pw + 1),
    socialLean: (pw * candidate.partySocial! + candidate.charSP) / (pw + 1),
  };
}

export interface SlateSplitMember {
  candidateId: string;
  party?: string;
  /** Per-candidate appeal weight for this group, as computed by the engine. */
  weight: number;
  /** Effective candidate economic position (-5..+5) for ideological clone de-crowding. */
  economicLean?: number;
  /** Effective candidate social position (-5..+5) for ideological clone de-crowding. */
  socialLean?: number;
}

/**
 * Split `groupPool` across `members` by slate, returning per-candidate votes.
 *
 * Returns an even per-candidate split when every weight is zero, matching the
 * `groupTotalWeight <= 0` fallback both engines already used.
 */
export function splitGroupPoolBySlate(
  groupPool: number,
  members: SlateSplitMember[]
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of members) out[m.candidateId] = 0;
  if (members.length === 0) return out;

  const memberIdsBySlate = new Map<string, string[]>();
  const weightSumBySlate = new Map<string, number>();
  const epSumBySlate = new Map<string, number>();
  const spSumBySlate = new Map<string, number>();
  const posCountBySlate = new Map<string, number>();
  const weightByCandidate = new Map<string, number>();

  for (const m of members) {
    const key = slateKey(m.party, m.candidateId);
    const ids = memberIdsBySlate.get(key);
    if (ids) ids.push(m.candidateId);
    else memberIdsBySlate.set(key, [m.candidateId]);
    weightSumBySlate.set(key, (weightSumBySlate.get(key) ?? 0) + m.weight);
    weightByCandidate.set(m.candidateId, m.weight);
    if (Number.isFinite(m.economicLean) && Number.isFinite(m.socialLean)) {
      epSumBySlate.set(key, (epSumBySlate.get(key) ?? 0) + m.economicLean!);
      spSumBySlate.set(key, (spSumBySlate.get(key) ?? 0) + m.socialLean!);
      posCountBySlate.set(key, (posCountBySlate.get(key) ?? 0) + 1);
    }
  }

  // A slate's base weight is the MEAN of its candidates' weights, so slate size
  // cancels and only slate quality moves the share.
  let rawTotalSlateWeight = 0;
  const slateRawWeight = new Map<string, number>();
  const slatePosition = new Map<string, { ep: number; sp: number }>();
  for (const [key, ids] of memberIdsBySlate) {
    const mean = (weightSumBySlate.get(key) ?? 0) / ids.length;
    slateRawWeight.set(key, mean);
    rawTotalSlateWeight += mean;
    const posCount = posCountBySlate.get(key) ?? 0;
    if (posCount > 0) {
      slatePosition.set(key, {
        ep: (epSumBySlate.get(key) ?? 0) / posCount,
        sp: (spSumBySlate.get(key) ?? 0) / posCount,
      });
    }
  }

  if (rawTotalSlateWeight <= 0) {
    for (const m of members) out[m.candidateId] = groupPool / members.length;
    return out;
  }

  // Spatial clone de-crowding: scale each positive-weight slate by max(sim*w) / sum(sim*w)
  // across ideologically similar slates, preventing N clones in one wing from stealing
  // total coalition share away from distinct wings while leaving single-per-wing races intact.
  const positiveKeys = [...slateRawWeight.keys()].filter((k) => (slateRawWeight.get(k) ?? 0) > 0);
  const allPositioned = positiveKeys.length > 1 && positiveKeys.every((k) => slatePosition.has(k));

  const slateEffectiveWeight = new Map<string, number>();
  let totalEffectiveWeight = 0;
  const twoSigmaSq = 2 * IDEOLOGY_SPLIT_BANDWIDTH * IDEOLOGY_SPLIT_BANDWIDTH;

  for (const key of memberIdsBySlate.keys()) {
    const w = slateRawWeight.get(key) ?? 0;
    if (w <= 0) {
      slateEffectiveWeight.set(key, 0);
      continue;
    }
    if (!allPositioned) {
      slateEffectiveWeight.set(key, w);
      totalEffectiveWeight += w;
      continue;
    }
    const posI = slatePosition.get(key)!;
    let simSum = 0;
    let simMax = 0;
    for (const otherKey of positiveKeys) {
      const otherW = slateRawWeight.get(otherKey) ?? 0;
      const posJ = slatePosition.get(otherKey)!;
      const dep = posI.ep - posJ.ep;
      const dsp = posI.sp - posJ.sp;
      const sim = Math.exp(-(dep * dep + dsp * dsp) / twoSigmaSq);
      const contrib = sim * otherW;
      simSum += contrib;
      if (contrib > simMax) simMax = contrib;
    }
    const eff = simSum > 0 ? w * (simMax / simSum) : w;
    slateEffectiveWeight.set(key, eff);
    totalEffectiveWeight += eff;
  }

  for (const [key, ids] of memberIdsBySlate) {
    const slatePool = groupPool * ((slateEffectiveWeight.get(key) ?? 0) / totalEffectiveWeight);
    const sum = weightSumBySlate.get(key) ?? 0;
    for (const id of ids) {
      // A slate whose members all weigh 0 still splits its (zero) pool evenly
      // rather than dividing by zero.
      const within = sum > 0 ? (weightByCandidate.get(id) ?? 0) / sum : 1 / ids.length;
      out[id] = slatePool * within;
    }
  }

  return out;
}
