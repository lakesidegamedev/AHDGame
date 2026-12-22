/**
 * Pure presentation helpers for own-truck freight haul counts.
 */

export const OWN_TRUCK_HAUL_TITLE =
  "Goods hauled out of this state on your own trucks last turn, in TEU, for any buyer. This is separate from 'to your sites', which counts only freight your own plants buy as input.";

/** TEU the given route identities (company id, `group:<root>`) hauled on own trucks, per state. */
export function ownTruckTeuByStateFor(
  covered: Record<string, Record<string, number>> | undefined,
  routeIds: readonly string[]
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [stateId, byRoute] of Object.entries(covered ?? {})) {
    const teu = routeIds.reduce((sum, id) => sum + (byRoute[id] ?? 0), 0);
    if (Number.isFinite(teu) && teu > 0) out[stateId] = teu;
  }
  return out;
}

/** Row label, or null when nothing was hauled. */
export function ownTruckHaulLabel(teu: number | null | undefined): string | null {
  if (teu == null || !Number.isFinite(teu) || teu <= 0) return null;
  const rounded = teu < 10 ? Math.round(teu * 10) / 10 : Math.round(teu);
  return `Own trucks hauled ${rounded.toLocaleString("en-US")} TEU`;
}
