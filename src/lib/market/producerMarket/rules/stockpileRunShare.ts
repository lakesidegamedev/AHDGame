/**
 * Option B stockpiling override for funded producers: when a CEO enables
 * `stockpileUnsold` on a sector with at least one storable output, the demand
 * planner runs active capacity in full even through gluts or losses to build
 * warehouse stock. Non-storable service sectors ignore the toggle.
 *
 * Pure: plain data in, plain data out.
 */

export function applyStockpileRunOverride(input: {
  normalRunShare: number;
  stockpileUnsold?: boolean;
  hasStorableOutput: boolean;
}): number {
  const normal = Number.isFinite(input.normalRunShare)
    ? Math.max(0, Math.min(1, input.normalRunShare))
    : 0;
  if (input.stockpileUnsold === true && input.hasStorableOutput) {
    return 1;
  }
  return normal;
}
