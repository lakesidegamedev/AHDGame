import * as R from "./config";
import * as M from "./map";
import { alive, archetypeRadius, baseCv, clamp, sum } from "./engineCore";
import type { EngagementResult } from "./engagement";
import type { NavairUnit } from "./types";
import type { CountryId } from "@/lib/constants/countries";
import type { RegionCode } from "@/lib/military/types";

/**
 * Air clashes and ordered strikes.
 *
 * Mirrors engagement.ts: deterministic (no RNG) so replays stay reproducible, and
 * non-deleting so crippled wings keep their assigned general and theater, drop out
 * of the turn's sky contest and front support, withdraw home, and rebuild through
 * free repair, air materiel refits, and manpower replenishment.
 */

/** Postures that actively contest or expose a wing to regional air-to-air combat. */
const AIR_CLASH_POSTURES: ReadonlySet<string> = new Set(["CAP", "CAS", "PATROL"]);

/**
 * Combat share a wing brings to a regional air-to-air clash by mission.
 *
 * Standing down wings are parked on the ground (targets for airfield strikes, not
 * air clashes). Strike packages resolve in the dedicated strike phase so they never
 * take double losses on one turn.
 */
export function airMissionCombatWeight(mission: string | null | undefined): number {
  switch (mission) {
    case "CAP":
      return 1;
    case "PATROL":
      return 0.5;
    case "CAS":
      return 0.45;
    case "AIRLIFT":
      return 0.15;
    default:
      return 0;
  }
}

/**
 * Resolve one regional air-to-air clash between two hostile groups.
 *
 * Uses the same intensity formula as surface actions so air superiority fights
 * grind over multiple turns instead of deleting an air force in one tick. Exposed
 * CAS, patrol, and airlift wings fight at a lower effective share than CAP
 * fighters and therefore take heavier proportional losses.
 */
export function resolveAirEngagement(
  region: RegionCode,
  attackers: readonly NavairUnit[],
  defenders: readonly NavairUnit[]
): EngagementResult | null {
  const a = attackers.filter((u) => alive(u) && airMissionCombatWeight(u.mission) > 0);
  const b = defenders.filter((u) => alive(u) && airMissionCombatWeight(u.mission) > 0);
  if (!a.length || !b.length) return null;
  if (![...a, ...b].some((u) => AIR_CLASH_POSTURES.has(u.mission ?? ""))) return null;

  const cvA = sum(a, (u) => baseCv(u) * airMissionCombatWeight(u.mission));
  const cvB = sum(b, (u) => baseCv(u) * airMissionCombatWeight(u.mission));
  const total = cvA + cvB || 1;

  const intensity = R.CASUALTY_RATE_SCALE * R.NAVAL_ENGAGEMENT_INTENSITY;
  const lossA = intensity * (cvB / total);
  const lossB = intensity * (cvA / total);

  const crippled: NavairUnit[] = [];
  const damaged: NavairUnit[] = [];
  applyLoss(a, lossA, crippled, damaged);
  applyLoss(b, lossB, crippled, damaged);

  const aWon = cvA > cvB;
  const winners = aWon ? a : b;
  const losers = aWon ? b : a;

  return {
    outcome: {
      kind: "air",
      region,
      winner: uniqueCountries(winners),
      loser: uniqueCountries(losers),
      marginPct: Math.round((Math.abs(cvA - cvB) / total) * 100),
      sunk: crippled.map((u) => u.name),
    },
    crippled,
    damaged,
  };
}

const ORGANIC_AA_BY_TYPE: Readonly<Record<string, number>> = R.ORGANIC_AA;

/**
 * Total organic anti-air screen of a naval force.
 *
 * Ships on Escort double their organic anti-air contribution via ESCORT_AA_BONUS,
 * giving destroyers and frigates a distinct role against anti-ship air strikes.
 */
export function fleetAaWeight(targets: readonly NavairUnit[]): number {
  return sum(targets, (u) => {
    if (!alive(u)) return 0;
    const organic = ORGANIC_AA_BY_TYPE[u.type] ?? 0.15;
    const escortMult = u.mission === "ESCORT" ? R.ESCORT_AA_BONUS : 1;
    return baseCv(u) * organic * escortMult;
  });
}

/**
 * Total defence facing an airfield strike in a region: defending CAP wings plus
 * local flak and dispersal scaled from the region's air infrastructure rating.
 */
export function airbaseDefenceWeight(
  region: RegionCode,
  capDefenders: readonly NavairUnit[]
): number {
  const cap = sum(capDefenders, (u) => (alive(u) ? baseCv(u) : 0));
  const flak = (M.region(region)?.air ?? 0) * R.STRIKE.airbaseDefenceScale;
  return cap + flak;
}

/**
 * Pick the target region for one strike wing.
 *
 * Explicit player orders (missionTarget set) are never silently redirected: if
 * out of range, empty of enemy targets, or below minDetection, the strike does
 * not fire. Auto-defaulted bombers with no missionTarget pick the nearest
 * reachable detected region with valid targets (lexicographically deterministic).
 */
export function selectStrikeTargetRegion(
  unit: NavairUnit,
  candidateRegions: ReadonlySet<RegionCode>,
  detectionByRegion: ReadonlyMap<RegionCode, number>
): RegionCode | null {
  if (!alive(unit) || !unit.station) return null;
  const reachable = M.within(unit.station, archetypeRadius(unit));
  const reachableSet = new Set(reachable);

  if (unit.missionTarget) {
    const target = unit.missionTarget as RegionCode;
    if (!reachableSet.has(target)) return null;
    if (!candidateRegions.has(target)) return null;
    if ((detectionByRegion.get(target) ?? 0) < R.STRIKE.minDetection) return null;
    return target;
  }

  let best: { region: RegionCode; dist: number } | null = null;
  for (const raw of reachable) {
    const region = raw as RegionCode;
    if (!candidateRegions.has(region)) continue;
    if ((detectionByRegion.get(region) ?? 0) < R.STRIKE.minDetection) continue;
    const dist = region === unit.station ? 0 : M.distance(unit.station, region);
    if (
      !best ||
      dist < best.dist ||
      (dist === best.dist && region.localeCompare(best.region) < 0)
    ) {
      best = { region, dist };
    }
  }
  return best?.region ?? null;
}

/**
 * Resolve one combined strike package against enemy ships or airfields.
 *
 * Uses STRIKE constants directly from config.ts:
 * - edge = strikeCv / (strikeCv + defence)
 * - targetLoss = 0 below edgeFloor (0.4), ramping linearly to maxTargetLoss (0.55)
 * - strikeLoss = maxStrikeLoss (0.3) at parity or worse (edge <= 0.5), ramping to 0 at 1.0
 */
export function resolveAirStrike(
  kind: "strike_naval" | "strike_airbase",
  region: RegionCode,
  strikers: readonly NavairUnit[],
  targets: readonly NavairUnit[],
  capDefenders: readonly NavairUnit[]
): EngagementResult | null {
  const s = strikers.filter(alive);
  const t = targets.filter(alive);
  if (!s.length || !t.length) return null;

  const cap = capDefenders.filter((u) => alive(u) && u.mission === "CAP");
  const strikeCv = sum(s, (u) => baseCv(u));
  const defence =
    kind === "strike_naval"
      ? sum(cap, (u) => baseCv(u)) + fleetAaWeight(t)
      : airbaseDefenceWeight(region, cap);
  const total = strikeCv + defence || 1;
  const edge = strikeCv / total;

  const targetLoss =
    edge <= R.STRIKE.edgeFloor
      ? 0
      : R.STRIKE.maxTargetLoss * ((edge - R.STRIKE.edgeFloor) / (1 - R.STRIKE.edgeFloor));
  const strikeLoss =
    edge <= 0.5 ? R.STRIKE.maxStrikeLoss : R.STRIKE.maxStrikeLoss * clamp((1 - edge) / 0.5, 0, 1);

  const crippled: NavairUnit[] = [];
  const damaged: NavairUnit[] = [];
  if (strikeLoss > 0) applyLoss(s, strikeLoss, crippled, damaged);
  // Only mark targets damaged/engaged when munitions actually penetrated defences.
  if (targetLoss > 0) applyLoss(t, targetLoss, crippled, damaged);

  const attackerWon = targetLoss > 0 && targetLoss >= strikeLoss;
  const defenderSide = cap.length ? cap : t;
  const winners = attackerWon ? s : defenderSide;
  const losers = attackerWon ? t : s;

  return {
    outcome: {
      kind,
      region,
      winner: uniqueCountries(winners),
      loser: uniqueCountries(losers),
      marginPct: Math.round((Math.abs(strikeCv - defence) / total) * 100),
      sunk: crippled.map((u) => u.name),
    },
    crippled,
    damaged,
  };
}

function applyLoss(
  units: readonly NavairUnit[],
  lossShare: number,
  crippled: NavairUnit[],
  damaged: NavairUnit[]
): void {
  for (const u of units) {
    u.integrity = clamp((u.integrity ?? 100) - lossShare * 100, 0, 100);
    u.readiness = clamp(u.readiness - R.COMBAT_READINESS_DROP, 0, 100);
    u.personnel = Math.max(0, Math.round(u.personnel * (1 - lossShare)));
    u.engaged = true;
    if (u.integrity <= 0) crippled.push(u);
    else damaged.push(u);
  }
}

function uniqueCountries(units: readonly NavairUnit[]): CountryId[] {
  return [...new Set(units.map((u) => u.countryId))];
}
