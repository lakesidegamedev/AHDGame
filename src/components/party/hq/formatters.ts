import { formatMoney, formatScore } from "@/lib/ui/numbers";

export function fmtMoney(v: number): string {
  if (!Number.isFinite(v)) return formatMoney(v);
  if (v <= -0.5) {
    return `$${formatScore(v, 0).replaceAll(",", "")}`;
  }
  if (v >= 1_000_000) return `$${formatScore(v / 1_000_000, 1).replaceAll(",", "")}M`;
  if (v >= 1_000) return `${formatMoney(v / 1_000)}K`;
  return formatMoney(v);
}
