import { formatScore } from "@/lib/ui/numbers";

export function formatAmount(n: number): string {
  if (Number.isFinite(n)) {
    if (n >= 1_000_000) return `${formatScore(n / 1_000_000, 2)}M`;
    if (n >= 1_000) return `${formatScore(n / 1_000, 1)}K`;
  }
  return formatScore(n, 2).replace(/\.00$|(\.\d)0$/, "$1");
}

export function formatRate(v: number): string {
  if (v >= 10) return v.toFixed(2);
  return v.toFixed(4);
}

export function formatLimitRate(rate: number): string {
  return Number.isFinite(rate) && rate > 0 ? String(rate) : "n/a";
}

/** Internal units per one unit of a local currency, or null for invalid rates. */
export function internalPerCurrencyUnit(rate: number): number | null {
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const inverse = 1 / rate;
  return Number.isFinite(inverse) && inverse > 0 ? inverse : null;
}

export function formatInternalRate(value: number): string {
  return value > 0 && value < 0.0001 ? value.toPrecision(4) : formatRate(value);
}
