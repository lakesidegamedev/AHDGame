import type { NPP } from "@/lib/db/types/npp";

/** Minimum seated NPPs in a divergent ideological wing to trigger coordinated pushback. */
export const PARTY_WING_MIN_SIZE = 3;

/** Minimum Euclidean ideological distance from party median to count as a distinct wing. */
export const PARTY_WING_DIVERGENCE_THRESHOLD = 1.5;

/** Maximum coordinated pushback force a party wing applies on a bill crossing its line. */
export const PARTY_WING_MAX_PUSHBACK = 24;

export interface PartyWingProfile {
  /** Party median economic stance (-5..+5). */
  medianEconomic: number;
  /** Party median social stance (-5..+5). */
  medianSocial: number;
  /** Count of seated NPPs in the left-wing divergence group (econ <= median - 1.5). */
  leftWingCount: number;
  /** Count of seated NPPs in the right-wing divergence group (econ >= median + 1.5). */
  rightWingCount: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Derive party wing profiles purely from already-loaded party NPP rosters
 * (zero extra DB reads or writes).
 */
export function buildPartyWingProfiles(
  npps: readonly Pick<NPP, "countryId" | "party" | "policies" | "isTechnocrat">[]
): Map<string, PartyWingProfile> {
  const byParty = new Map<string, { econs: number[]; socs: number[] }>();
  for (const npp of npps) {
    if (npp.isTechnocrat || !npp.party || npp.party === "independent") continue;
    const key = `${npp.countryId ?? "US"}:${npp.party}`;
    let entry = byParty.get(key);
    if (!entry) {
      entry = { econs: [], socs: [] };
      byParty.set(key, entry);
    }
    entry.econs.push(npp.policies?.economic ?? 0);
    entry.socs.push(npp.policies?.social ?? 0);
  }

  const profiles = new Map<string, PartyWingProfile>();
  for (const [key, { econs, socs }] of byParty) {
    const medianEconomic = median(econs);
    const medianSocial = median(socs);
    let leftWingCount = 0;
    let rightWingCount = 0;
    for (const econ of econs) {
      if (econ <= medianEconomic - PARTY_WING_DIVERGENCE_THRESHOLD) leftWingCount++;
      else if (econ >= medianEconomic + PARTY_WING_DIVERGENCE_THRESHOLD) rightWingCount++;
    }
    profiles.set(key, {
      medianEconomic,
      medianSocial,
      leftWingCount,
      rightWingCount,
    });
  }
  return profiles;
}

/**
 * Ideological distance between an NPP and its party's median stance.
 */
export function nppWingDivergence(
  npp: Pick<NPP, "policies">,
  profile: PartyWingProfile | undefined
): number {
  if (!profile) return 0;
  const de = (npp.policies?.economic ?? 0) - profile.medianEconomic;
  const ds = (npp.policies?.social ?? 0) - profile.medianSocial;
  return Math.round(Math.hypot(de, ds) * 100) / 100;
}

/**
 * Compute coordinated wing pushback (signed force, negative = pulls AGAINST) when
 * a distinct ideological wing inside a party faces an own-party bill pulling sharply
 * against the wing's stance. Never overrides a player-chaired caucus.
 */
export function computePartyWingPushback(input: {
  npp: Pick<NPP, "party" | "policies" | "factionId">;
  profile: PartyWingProfile | undefined;
  sponsorParty: string | undefined;
  billIdeologyForce: number;
  hasPlayerCaucus: boolean;
}): number {
  if (input.hasPlayerCaucus || !input.profile) return 0;
  if (!input.sponsorParty || input.npp.party !== input.sponsorParty) return 0;
  // Only push back when the bill pulls clearly against this member's own ideology.
  if (input.billIdeologyForce > -25) return 0;

  const econDelta = (input.npp.policies?.economic ?? 0) - input.profile.medianEconomic;
  const inRightWing =
    econDelta >= PARTY_WING_DIVERGENCE_THRESHOLD &&
    input.profile.rightWingCount >= PARTY_WING_MIN_SIZE;
  const inLeftWing =
    econDelta <= -PARTY_WING_DIVERGENCE_THRESHOLD &&
    input.profile.leftWingCount >= PARTY_WING_MIN_SIZE;

  if (!inRightWing && !inLeftWing) return 0;
  const wingSize = inRightWing ? input.profile.rightWingCount : input.profile.leftWingCount;
  const sizeScale = Math.min(1, 0.55 + (wingSize - PARTY_WING_MIN_SIZE) * 0.1);
  const strengthScale = Math.min(1, Math.abs(input.billIdeologyForce) / 80);
  return -Math.round(PARTY_WING_MAX_PUSHBACK * sizeScale * strengthScale);
}
