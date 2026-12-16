import { THROUGHPUT_MIN } from "@/lib/market/throughput";

export function perUnitAnchorAmount(amountAnchor: number | null, units: number): number | null {
  return amountAnchor != null && units > 0 ? amountAnchor / units : null;
}

export function computeCapitalUsage(
  stock: number | null,
  impliedUnits: number
): { utilization: number | null; capacityUsed: number | null } {
  if (stock == null) return { utilization: null, capacityUsed: null };
  if (stock <= 0) return { utilization: 0, capacityUsed: 0 };
  return {
    utilization: Math.min(1, Math.max(0, impliedUnits) / stock),
    capacityUsed: Math.min(stock, Math.max(0, impliedUnits)),
  };
}

/**
 * Pair the bottleneck with the throttle it explains. When an applied throttle
 * exists, its persisted input is authoritative; the current world projection
 * may differ after regional delivery or internal supply.
 */
export function resolveThroughputBindingInput(
  applied: number | null,
  recorded: string | null | undefined,
  projected: string | null
): string | null {
  return applied == null ? projected : (recorded ?? null);
}

/** The throughput floor has to satisfy both the raw minimum and the governor cap. */
export function appliedThroughputFloor(governorCap: number): number {
  const cap = Number.isFinite(governorCap) ? Math.min(1, Math.max(0, governorCap)) : 1;
  return Math.max(THROUGHPUT_MIN, 1 - cap);
}
