import { formatCurrencyCompactChip } from "@/lib/utils/formattersCore";
import { costLines } from "@/lib/crises/v2/ledgerView";
import type { LeverCost } from "@/lib/crises/v2/types";

export const SPARKLINE_WIDTH = 96;
export const SPARKLINE_HEIGHT = 24;

/** SVG polyline points for values on the 0..100 severity scale. */
export function sparklinePoints(
  values: readonly number[],
  startIndex = 0,
  totalPoints = values.length,
  width = SPARKLINE_WIDTH,
  height = SPARKLINE_HEIGHT
): string {
  if (values.length === 0) return "";
  const span = Math.max(1, totalPoints - 1);
  return values
    .map((value, i) => {
      const x = ((startIndex + i) / span) * width;
      const y = height - (Math.min(100, Math.max(0, value)) / 100) * height;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function leverCostLines(cost: LeverCost): string[] {
  return costLines(cost, (amount) => formatCurrencyCompactChip(amount));
}

export function leverCooldownText(cooldownTurns: number): string {
  if (cooldownTurns <= 0) return "Can be used every turn";
  return `Then waits ${cooldownTurns} ${cooldownTurns === 1 ? "turn" : "turns"} before reuse`;
}

export function threatLevelLabel(severity: number): "Critical" | "High" | "Moderate" {
  if (severity >= 70) return "Critical";
  if (severity >= 40) return "High";
  return "Moderate";
}

export function forecastText(
  severity: number,
  forecast: readonly number[],
  graceTurns?: number | null
): string | null {
  if (forecast.length === 0) return null;
  const end = Math.round(forecast[forecast.length - 1]);
  const now = Math.round(severity);
  const turns = forecast.length;
  const period = `${turns} ${turns === 1 ? "turn" : "turns"}`;
  const grace =
    graceTurns != null && graceTurns > 0
      ? ` After ${graceTurns} idle ${graceTurns === 1 ? "turn" : "turns"}, inaction can add to severity.`
      : "";
  if (Math.abs(end - now) <= 1) {
    return `If nobody acts: holds near ${now} for ${period}.`;
  }
  return `If nobody acts: ${now} now, about ${end} in ${period}.${grace}`;
}

export function forecastHeadline(
  severity: number,
  forecast: readonly number[],
  graceTurns?: number | null
): string | null {
  if (forecast.length === 0) return null;
  const end = forecast[forecast.length - 1];
  const turns = forecast.length;
  const period = `${turns} ${turns === 1 ? "turn" : "turns"}`;
  const delta = end - severity;
  const delayNote =
    graceTurns != null && graceTurns > 0 && delta > 1
      ? ` Delaying longer than ${graceTurns} ${graceTurns === 1 ? "turn" : "turns"} lets it worsen.`
      : "";
  if (delta >= 4) {
    return `If leaders stay on the sidelines, pressure builds over the next ${period}.${delayNote}`;
  }
  if (delta <= -4) {
    return `Pressure is fading and on track to ease over the next ${period}.`;
  }
  return `Holding steady over the next ${period}.${delayNote}`;
}

export interface ResponderView {
  role: string;
  actions: readonly string[];
}

/** Why the viewer has no lever here, and who does. */
export function noResponseText(
  responders: readonly ResponderView[],
  decisionClosed = false
): string {
  if (responders.length === 0) {
    if (decisionClosed) {
      return "The response decision is closed. The crisis and its effects can continue.";
    }
    return "Nobody can respond to this crisis directly. It runs its course and eases as its causes fade.";
  }
  const who = responders.map((r) => `${r.role.toLowerCase()} (${r.actions.join(", ")})`);
  const list =
    who.length === 1 ? who[0] : `${who.slice(0, -1).join("; ")} and ${who[who.length - 1]}`;
  return `Your office has no response to this crisis. It can be answered by the ${list}.`;
}
