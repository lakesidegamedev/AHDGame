/** Single-industry discount on running costs. Sector fit is settled separately on sales. */
export const PURE_SPECIALIST_COST_DISCOUNT = 0.12;

export function isConglomerateScopeEnabled(
  config: { conglomerateScopeStage?: number; retailV2Enabled?: boolean } | null | undefined
): boolean {
  return config?.conglomerateScopeStage !== undefined
    ? config.conglomerateScopeStage >= 1
    : config?.retailV2Enabled === true;
}

export interface ConglomerateScopeEffect {
  distinctSectorTypes: number;
  offFocusSectorTypes: number;
  /** Signed fraction of running costs credited to a specialist. */
  runningCostDelta: number;
  /** Multiplier applied to fixed and variable running costs (`1 + runningCostDelta`). */
  runningCostMultiplier: number;
}

export function conglomerateScopeEffect(
  distinctSectorTypes: number,
  stage = 1
): ConglomerateScopeEffect {
  const count = Math.max(
    1,
    Math.floor(Number.isFinite(distinctSectorTypes) ? distinctSectorTypes : 1)
  );
  const runningCostDelta = stage >= 1 && count === 1 ? -PURE_SPECIALIST_COST_DISCOUNT : 0;
  return {
    distinctSectorTypes: count,
    offFocusSectorTypes: Math.max(0, count - 2),
    runningCostDelta,
    runningCostMultiplier: 1 + runningCostDelta,
  };
}

/** Computes each corporation's specialist discount from its active (non-mothballed) sectors. */
export function conglomerateScopeByCorp(
  sectorsByCorp: ReadonlyMap<
    string,
    readonly { sectorType: string; mothballed?: boolean | null }[]
  >,
  stage?: number
): Map<string, ConglomerateScopeEffect> {
  const out = new Map<string, ConglomerateScopeEffect>();
  for (const [corpId, sectors] of sectorsByCorp) {
    const distinct = new Set<string>();
    for (const s of sectors) {
      if (s.mothballed === true) continue;
      distinct.add(s.sectorType);
    }
    if (distinct.size > 0) out.set(corpId, conglomerateScopeEffect(distinct.size, stage));
  }
  return out;
}
