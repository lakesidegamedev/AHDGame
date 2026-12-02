const STORE_RUN_RELATIVE_TOLERANCE = 1e-7;

export function storeRunNeedsReduction(planned: number, resold: number): boolean {
  return planned - resold > STORE_RUN_RELATIVE_TOLERANCE * Math.max(1, planned);
}
