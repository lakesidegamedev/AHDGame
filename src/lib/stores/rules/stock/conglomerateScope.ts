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

export function scopeCostsEnabled(stage?: number): boolean {
  return Number.isFinite(stage) && (stage ?? 0) >= 1;
}

/** Primary plus optional secondary sector types incur zero scope surcharge. */
export const FREE_DISTINCT_SECTORS = 2;
/** Running-cost efficiency credit for a pure single-sector corporation. */
export const PURE_SPECIALIST_COST_DISCOUNT = 0.12;
/** Extra running-cost share per distinct off-focus sector type beyond 2. */
export const SCOPE_SURCHARGE_PER_SECTOR = 0.045;
/** Ceiling on the running-cost surcharge (12+ distinct sector types). */
export const MAX_SCOPE_SURCHARGE = 0.45;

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

export interface ConglomerateScopeOverrides {
  specialistDiscount: number;
  freeDistinctSectors: number;
  surchargePerSector: number;
  maxSurcharge: number;
}

export function conglomerateScopeEffect(
  distinctSectorTypes: number,
  policy?: ConglomerateScopeOverrides
): ConglomerateScopeEffect {
  const count = Math.max(
    1,
    Math.floor(Number.isFinite(distinctSectorTypes) ? distinctSectorTypes : 1)
  );
  const specialistDiscount = policy
    ? Math.abs(policy.specialistDiscount)
    : PURE_SPECIALIST_COST_DISCOUNT;
  const freeDistinct = policy ? Math.max(1, policy.freeDistinctSectors) : FREE_DISTINCT_SECTORS;
  const perSector = policy ? Math.max(0, policy.surchargePerSector) : SCOPE_SURCHARGE_PER_SECTOR;
  const maxSurcharge = policy ? Math.max(0, policy.maxSurcharge) : MAX_SCOPE_SURCHARGE;
  if (count === 1) {
    return {
      distinctSectorTypes: 1,
      offFocusSectorTypes: 0,
      runningCostDelta: -specialistDiscount,
      runningCostMultiplier: 1 - specialistDiscount,
    };
  }
  const offFocus = Math.max(0, count - freeDistinct);
  const surcharge = Math.min(maxSurcharge, offFocus * perSector);
  return {
    distinctSectorTypes: count,
    offFocusSectorTypes: offFocus,
    runningCostDelta: surcharge,
    runningCostMultiplier: 1 + surcharge,
  };
}

/** An absent owner count means the independent scope stage is off, even under strict laws. */
export function storeScopeMultiplier(
  distinctSectorTypes?: number,
  policy?: ConglomerateScopeOverrides
): number {
  return distinctSectorTypes == null
    ? 1
    : conglomerateScopeEffect(distinctSectorTypes, policy).runningCostMultiplier;
}

/** Computes each corporation's scope credit or surcharge from its active (non-mothballed) sectors. */
export function conglomerateScopeByCorp(
  sectorsByCorp: ReadonlyMap<
    string,
    readonly { sectorType: string; mothballed?: boolean | null }[]
  >,
  policy?: ConglomerateScopeOverrides
): Map<string, ConglomerateScopeEffect> {
  const out = new Map<string, ConglomerateScopeEffect>();
  for (const [corpId, sectors] of sectorsByCorp) {
    const distinct = new Set<string>();
    for (const s of sectors) {
      if (s.mothballed === true) continue;
      distinct.add(s.sectorType);
    }
    if (distinct.size > 0) out.set(corpId, conglomerateScopeEffect(distinct.size, policy));
  }
  return out;
}
