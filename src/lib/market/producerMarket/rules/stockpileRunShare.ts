/**
 * Full-run stockpiling override for funded producers: when a CEO opts into
 * `runFullToStockpile` on a sector with at least one storable output, the
 * demand planner runs active capacity in full even through gluts or losses to
 * build warehouse stock. Non-storable service sectors and sectors without the
 * explicit opt-in keep their planned run share.
 *
 * Pure: plain data in, plain data out.
 */

export function applyStockpileRunOverride(input: {
  normalRunShare: number;
  runFullToStockpile?: boolean;
  hasStorableOutput: boolean;
}): number {
  const normal = Number.isFinite(input.normalRunShare)
    ? Math.max(0, Math.min(1, input.normalRunShare))
    : 0;
  if (input.runFullToStockpile === true && input.hasStorableOutput) {
    return 1;
  }
  return normal;
}
