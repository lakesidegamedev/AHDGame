import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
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

/**
 * Opening org per party name, for rosters whose party slugs are not the
 * party's abbreviation. Seats of non-party members count toward the total only.
 */
export function buildOpeningOrgByPartyName(seats: readonly HistoricalSeat[]): Map<string, number> {
  const held = new Map<string, number>();
  let total = 0;
  for (const row of seats) {
    const count = row.seatsHeld ?? 1;
    total += count;
    const name = SLUG_TO_NAME[row.party];
    if (name) held.set(name, (held.get(name) ?? 0) + count);
  }
  return new Map(
    [...held].map(([name, count]) => [name, organizationFromVoteShare((count / total) * 100)])
  );
}
