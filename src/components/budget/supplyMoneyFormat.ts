/**
 * Shared money formatter for appropriations statements: displays large values
 * at natural human scale ($T for trillions, $B for billions, $M for millions)
 * while keeping exact dollar figures for sub-$1M budgets and hover tooltips.
 */

export function usesCompactBudgetScale(referenceTotal: number | null | undefined): boolean {
  return (
    typeof referenceTotal === "number" &&
    Number.isFinite(referenceTotal) &&
    Math.abs(referenceTotal) >= 1_000_000
  );
}

export function currencySymbolFor(currencyCode: string): string {
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currencyCode,
      currencyDisplay: "narrowSymbol",
    }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? "$";
  } catch {
    return "$";
  }
}

export function formatExactCurrency(
  value: number | null | undefined,
  currencyCode: string
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "Unavailable";
  const roundedCents = Math.round(value * 100);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currencyCode,
    minimumFractionDigits: roundedCents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: roundedCents % 100 === 0 ? 0 : 2,
  }).format(roundedCents / 100);
}

export function formatScaledMagnitude(abs: number, sym: string): string {
  if (abs >= 1_000_000_000_000) {
    const t = abs / 1_000_000_000_000;
    return `${sym}${t.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}T`;
  }
  if (abs >= 1_000_000_000) {
    const b = abs / 1_000_000_000;
    return `${sym}${b.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}B`;
  }
  if (abs >= 1_000_000) {
    const m = abs / 1_000_000;
    return `${sym}${m.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
  }
  if (abs >= 1_000) {
    const k = abs / 1_000;
    return `${sym}${k.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}K`;
  }
  return `${sym}${Math.round(abs).toLocaleString("en-US")}`;
}

export function formatBudgetAmount(
  value: number | null | undefined,
  currencyCode: string,
  compactScale: boolean
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "Unavailable";
  if (!compactScale) return formatExactCurrency(value, currencyCode);
  const sym = currencySymbolFor(currencyCode);
  if (Math.abs(value) < 0.5) return `${sym}0`;
  const sign = value < 0 ? "-" : "";
  return `${sign}${formatScaledMagnitude(Math.abs(value), sym)}`;
}

export function formatSignedBudgetAmount(
  value: number | null | undefined,
  currencyCode: string,
  compactScale: boolean
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "Unavailable";
  if (!compactScale) {
    const formatted = formatExactCurrency(value, currencyCode);
    return value > 0 && !formatted.startsWith("+") ? `+${formatted}` : formatted;
  }
  const sym = currencySymbolFor(currencyCode);
  if (Math.abs(value) < 0.5) return `${sym}0`;
  const sign = value > 0 ? "+" : "-";
  return `${sign}${formatScaledMagnitude(Math.abs(value), sym)}`;
}
