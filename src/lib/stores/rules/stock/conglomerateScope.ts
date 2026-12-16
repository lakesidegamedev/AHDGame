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

export const CALIBRATED_CONGLOMERATE_SCOPE_STAGE = 2;
const CALIBRATED_SURCHARGE_SCALE = 2.75;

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
   * conglomerate complexity surcharge bounded by the selected schedule.
   */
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
  const offFocus = Math.max(0, count - FREE_DISTINCT_SECTORS);
  let runningCostDelta = 0;
  if (stage >= 1) {
    const scale = stage === CALIBRATED_CONGLOMERATE_SCOPE_STAGE ? CALIBRATED_SURCHARGE_SCALE : 1;
    runningCostDelta =
      count === 1
        ? -PURE_SPECIALIST_COST_DISCOUNT
        : Math.min(MAX_SCOPE_SURCHARGE, offFocus * SCOPE_SURCHARGE_PER_SECTOR) * scale;
  }
  return {
    distinctSectorTypes: count,
    offFocusSectorTypes: offFocus,
    runningCostDelta,
    runningCostMultiplier: 1 + runningCostDelta,
  };
}

/** Computes each corporation's scope credit or surcharge from its active (non-mothballed) sectors. */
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
