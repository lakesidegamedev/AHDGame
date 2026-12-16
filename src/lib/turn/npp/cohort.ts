/** Spread corporation state changes across turns to avoid supply cliffs. */
export const GLUT_STATE_CHANGE_STAGGER = 8;

function corpTailHash(corpId: string): number {
  const tail = parseInt(corpId.slice(-6), 16);
  return Number.isFinite(tail) ? tail : 0;
}

/** Deterministic per-corporation turn slot. */
export function glutStaggerEligible(corpId: string, turn: number): boolean {
  return (corpTailHash(corpId) + turn) % GLUT_STATE_CHANGE_STAGGER === 0;
}

/**
 * An ObjectId ends in a hexadecimal digit. The other five digits of
 * corpTailHash add a multiple of 16, so they cannot affect an eight-turn
 * slot. Keep the application check for legacy IDs and as the final authority.
 */
export function glutStaggerFilter(turn: number, field: "_id" | "corporationId" = "_id") {
  if (
    16 % GLUT_STATE_CHANGE_STAGGER !== 0 ||
    !Number.isSafeInteger(turn) ||
    Math.abs(turn) > Number.MAX_SAFE_INTEGER - 0xffffff
  )
    return {};
  const suffixes = Array.from("0123456789abcdef").filter((digit) =>
    glutStaggerEligible(digit, turn)
  );
  const id = "$" + field;
  return {
    $expr: {
      $cond: [
        { $eq: [{ $type: id }, "objectId"] },
        { $in: [{ $substrBytes: [{ $toString: id }, 23, 1] }, suffixes] },
        true,
      ],
    },
  };
}

/**
 * Cohort parity check aligned with `glutStaggerEligible` so every sub-modulus
 * dividing `GLUT_STATE_CHANGE_STAGGER` (such as 2 or 4) includes 100% of each
 * corporation's stagger slots without starving any cohort slice.
 */
export function cohortTailModulusEligible(corpId: string, turn: number, modulus: number): boolean {
  const safeMod = Number.isSafeInteger(modulus) && modulus > 0 ? modulus : 1;
  return (corpTailHash(corpId) + turn) % safeMod === 0;
}

/**
 * Cohort slot multiplier for logistics during a critical freight shortage.
 * Freight is not tradeable, so a national shortfall cannot be answered from
 * abroad; a corporation gets widened slots across the 8-turn cycle.
 */
export const CRITICAL_LOGISTICS_COHORT_WIDENING = 3;

/**
 * Widened deterministic slot: slots 0, 1, and 4 mod 8 so both full-cadence
 * turns (3 of 8 slots) and modulus-4 cohort turns (slots 0 and 4) get widened
 * entry frequency for critical shortages.
 */
export function criticalLogisticsStaggerEligible(corpId: string, turn: number): boolean {
  const slot = (corpTailHash(corpId) + turn) % GLUT_STATE_CHANGE_STAGGER;
  return slot === 0 || slot === 1 || slot === 4;
}
