import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { organizationFromVoteShare } from "@/lib/parties/rules/voteShareOrganization";

/**
 * Compute opening statePartyOrg strength (5–70) per party from a country's
 * 2027 lower-chamber seat roster, avoiding flat 50/50 placeholders.
 */
export function buildOpeningOrgByPartyKey(
  seats: readonly HistoricalSeat[],
  countryLower: string
): Map<string, number> {
  const counts = new Map<string, number>();
  let total = 0;
  const prefix = `${countryLower}_`;
  for (const row of seats) {
    const held = row.seatsHeld ?? 1;
    if (held <= 0) continue;
    const raw = row.party.toLowerCase();
    const key = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    counts.set(key, (counts.get(key) ?? 0) + held);
    total += held;
  }
  const out = new Map<string, number>();
  if (total <= 0) return out;
  for (const [key, held] of counts.entries()) {
    const pct = (held / total) * 100;
    out.set(key, organizationFromVoteShare(pct));
  }
  return out;
}

/** Resolve a party document's opening org/reg value from the seat-share map. */
export function openingOrgForParty(
  orgByKey: ReadonlyMap<string, number>,
  abbreviation: string | undefined,
  fallback = 10
): number {
  const key = (abbreviation ?? "").toLowerCase();
  return orgByKey.get(key) ?? fallback;
}
