/** Display helpers for the guided legislation modal. */
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatLocalAmount } from "@/lib/utils/formattersCore";

const AGENCY_COUNTRY_PREFIXES = ["us_", "uk_", "jp_", "ca_", "ie_", "sco_", "wls_"] as const;

const POSITION_RUNG_LABELS: Readonly<Record<string, string>> = {
  far_left: "Far Left",
  center_left: "Center-Left",
  center: "Center",
  center_right: "Center-Right",
  far_right: "Far Right",
  leave_to_states: "Leave it to the States",
};

export function money(
  value: number,
  currencyCode: CurrencyCode = "USD",
  options?: { signed?: boolean }
): string {
  const signed = options?.signed ?? true;
  const prefix = signed ? (value < 0 ? "-" : value > 0 ? "+" : "") : value < 0 ? "-" : "";
  return `${prefix}${formatLocalAmount(Math.abs(value), currencyCode)}/yr`;
}

export function positionRungLabel(choice: string): string {
  return POSITION_RUNG_LABELS[choice] ?? "Policy option";
}

export function formatConditionPointsDelta(points: number): string {
  if (!Number.isFinite(points) || Math.abs(points) < 0.05) return "";
  return `${points > 0 ? "+" : "-"}${Math.abs(points).toFixed(1)} pts`;
}

export function stripCountryAgencyPrefix(agencyId: string): string {
  for (const prefix of AGENCY_COUNTRY_PREFIXES) {
    if (agencyId.startsWith(prefix)) return agencyId.slice(prefix.length);
  }
  return agencyId;
}

export function changeClass(value: number, lowerIsGood: boolean): string {
  if (Math.abs(value) < 0.0001) return "text-muted";
  const good = lowerIsGood ? value < 0 : value > 0;
  return good ? "text-success" : "text-error";
}

export function observedDirection(delta: number): string {
  if (Math.abs(delta) < 0.000001) return "At equilibrium";
  return delta > 0 ? "▲" : "▼";
}

export function metricDirectionClass(indicator: string): string {
  return indicator === "▲" || indicator === "▼" ? "inline-block text-body leading-none" : "";
}
