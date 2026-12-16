/**
 * Sector-diversity surcharge (conglomerate complexity).
 *
 * Existing sprawl counts total sites, not distinct industries, and caps out at
 * 7.5 pp, which rewards putting every sector inside one self-supplying
 * corporation. This rule charges a running-cost surcharge for each distinct
 * sector type beyond a corporation's primary and secondary focus, and gives a
 * small efficiency edge to single-sector specialists.
 *
 * Spinning off unrelated divisions into focused subsidiaries avoids the
 * surcharge at the cost of trading at arm's length through supply contracts.
 */

/** Primary plus optional secondary sector types incur zero scope surcharge. */
export const FREE_DISTINCT_SECTORS = 2;
/** Running-cost efficiency credit for a pure single-sector corporation. */
export const PURE_SPECIALIST_COST_DISCOUNT = 0.12;
/** Extra running-cost share per distinct off-focus sector type beyond 2. */
export const SCOPE_SURCHARGE_PER_SECTOR = 0.045;
/** Ceiling on the running-cost surcharge (12+ distinct sector types). */
export const MAX_SCOPE_SURCHARGE = 0.45;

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
  /**
   * Running-cost adjustment as a signed fraction: negative is a specialist
   * efficiency credit (-0.12), zero is neutral (2 sectors), positive is a
   * conglomerate complexity surcharge (up to +0.45).
   */
  runningCostDelta: number;
  /** Multiplier applied to fixed and variable running costs (`1 + runningCostDelta`). */
  runningCostMultiplier: number;
}

export function conglomerateScopeEffect(distinctSectorTypes: number): ConglomerateScopeEffect {
  const count = Math.max(
    1,
    Math.floor(Number.isFinite(distinctSectorTypes) ? distinctSectorTypes : 1)
  );
  if (count === 1) {
    return {
      distinctSectorTypes: 1,
      offFocusSectorTypes: 0,
      runningCostDelta: -PURE_SPECIALIST_COST_DISCOUNT,
      runningCostMultiplier: 1 - PURE_SPECIALIST_COST_DISCOUNT,
    };
  }
  const offFocus = Math.max(0, count - FREE_DISTINCT_SECTORS);
  const surcharge = Math.min(MAX_SCOPE_SURCHARGE, offFocus * SCOPE_SURCHARGE_PER_SECTOR);
  return {
    distinctSectorTypes: count,
    offFocusSectorTypes: offFocus,
    runningCostDelta: surcharge,
    runningCostMultiplier: 1 + surcharge,
  };
}

/** Computes each corporation's scope credit or surcharge from its active (non-mothballed) sectors. */
export function conglomerateScopeByCorp(
  sectorsByCorp: ReadonlyMap<string, readonly { sectorType: string; mothballed?: boolean | null }[]>
): Map<string, ConglomerateScopeEffect> {
  const out = new Map<string, ConglomerateScopeEffect>();
  for (const [corpId, sectors] of sectorsByCorp) {
    const distinct = new Set<string>();
    for (const s of sectors) {
      if (s.mothballed === true) continue;
      distinct.add(s.sectorType);
    }
    if (distinct.size > 0) out.set(corpId, conglomerateScopeEffect(distinct.size));
  }
  return out;
}
