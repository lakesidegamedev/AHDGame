import type { Db, ObjectId } from "mongodb";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";
import { caucusMembershipsCollection } from "@/lib/db/repositories/caucusMemberships";

/*
 * Reference infamy level at which the infamy penalty reaches its configured
 * maximum (maxPenalty, default 4). The logarithmic formula means the penalty
 * grows quickly at low infamy and flattens as infamy climbs - a character at
 * 300 infamy loses 4 party influence per turn, the same as the base rate gain
 * for a perfectly aligned member, effectively zeroing out their net gain.
 */
const INFAMY_REFERENCE = 300;
export const DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER = 3;
export const DEFAULT_PARTY_INFLUENCE_MAX_BONUS = 6;

/**
 * Closeness scalar (0-1) between a character's policies and their party's positions.
 * Uses Euclidean distance on the economic + social axes (scale -5 to 5, maxDist ~14.14).
 */
export function computeClosenessScalar(
  myEcon: number,
  mySocial: number,
  partyEcon: number,
  partySocial: number
): number {
  const MAX_DISTANCE = Math.sqrt(200);
  const dist = Math.sqrt((myEcon - partyEcon) ** 2 + (mySocial - partySocial) ** 2);
  return Math.max(0, 1 - dist / MAX_DISTANCE);
}

/**
 * Logarithmic infamy penalty on party influence gain.
 * Grows quickly at moderate infamy, flattens near maxPenalty.
 */
export function computeInfamyPenalty(infamy: number, maxPenalty: number): number {
  if (infamy <= 0) return 0;
  const raw = maxPenalty * (Math.log(1 + infamy) / Math.log(1 + INFAMY_REFERENCE));
  return Math.min(maxPenalty, raw);
}

/**
 * Flat per-turn bonus from leadership roles (stackable). National: chair +5,
 * vice chair or treasurer +2, committee +1. State and caucus roles come in via
 * options: chair +2, vice chair +1. Feeds primary score and vote weight.
 */
export function computeLeadershipBonus(
  characterId: ObjectId,
  party: {
    chairId: ObjectId | null | undefined;
    viceChairId: ObjectId | null | undefined;
    treasurerId: ObjectId | null | undefined;
    committeeIds: ObjectId[] | null | undefined;
  },
  options?: {
    isStateChair?: boolean;
    isStateViceChair?: boolean;
    isCaucusChair?: boolean;
    isCaucusViceChair?: boolean;
  }
): number {
  let bonus = 0;
  if (party.chairId?.equals(characterId)) bonus += 5;
  if (party.viceChairId?.equals(characterId)) bonus += 2;
  if (party.treasurerId?.equals(characterId)) bonus += 2;
  if (party.committeeIds?.some((id) => id.equals(characterId))) bonus += 1;
  if (options?.isStateChair) bonus += 2;
  if (options?.isStateViceChair) bonus += 1;
  if (options?.isCaucusChair) bonus += 2;
  if (options?.isCaucusViceChair) bonus += 1;
  return bonus;
}

/**
 * A caucus pays its chair and vice chair a party influence bonus only while it
 * has at least this many active members, so a caucus founded alone just for the
 * bonus earns nothing.
 */
export const CAUCUS_BONUS_MIN_MEMBERS = 5;

/** Ids of the given caucuses that have enough active members to pay leadership bonuses. */
export async function loadBonusQualifiedCaucusIds(
  db: Db,
  caucusIds: ObjectId[]
): Promise<Set<string>> {
  if (caucusIds.length === 0) return new Set();
  const counts = await caucusMembershipsCollection(db)
    .aggregate<{ _id: ObjectId; members: number }>([
      { $match: { caucusId: { $in: caucusIds }, status: "active" } },
      { $group: { _id: "$caucusId", members: { $sum: 1 } } },
    ])
    .toArray();
  return new Set(
    counts.filter((c) => c.members >= CAUCUS_BONUS_MIN_MEMBERS).map((c) => String(c._id))
  );
}

/**
 * State-party and caucus roles one character holds, read the same way the
 * turn reads them, so screens that preview the per-turn gain show the same
 * leadership bonus the turn pays.
 */
export async function loadLeadershipBonusOptions(
  db: Db,
  characterId: ObjectId
): Promise<NonNullable<Parameters<typeof computeLeadershipBonus>[2]>> {
  const [stateOrgs, caucuses] = await Promise.all([
    statePartyOrgCollection(db)
      .find(
        { $or: [{ chairId: characterId }, { viceChairId: characterId }] },
        { projection: { chairId: 1, viceChairId: 1 } }
      )
      .toArray(),
    caucusesCollection(db)
      .find(
        { disbandedAt: null, $or: [{ chairId: characterId }, { viceChairId: characterId }] },
        { projection: { chairId: 1, viceChairId: 1 } }
      )
      .toArray(),
  ]);
  const qualified = await loadBonusQualifiedCaucusIds(
    db,
    caucuses.map((c) => c._id)
  );
  const bonusCaucuses = caucuses.filter((c) => qualified.has(String(c._id)));
  const holds = (id: unknown) => id != null && String(id) === characterId.toString();
  return {
    isStateChair: stateOrgs.some((o) => holds(o.chairId)),
    isStateViceChair: stateOrgs.some((o) => holds(o.viceChairId)),
    isCaucusChair: bonusCaucuses.some((c) => holds(c.chairId)),
    isCaucusViceChair: bonusCaucuses.some((c) => holds(c.viceChairId)),
  };
}

/**
 * Per-turn change to partyInfluence (can be negative when infamy is high).
 */
export function computeTurnGain(
  closenessScalar: number,
  leadershipBonus: number,
  infamyPenalty: number,
  baseRate: number
): number {
  return baseRate * closenessScalar + leadershipBonus - infamyPenalty;
}

/**
 * Apply decay then add turnGain. Floors at 0.
 */
export function computeNewInfluence(current: number, turnGain: number, decayRate: number): number {
  return Math.max(0, current * (1 - decayRate) + turnGain);
}

/**
 * Bonus actions for this character this turn, based on their share of party influence.
 * rawShare = (myInfluence / totalInfluence) * totalPool, then scaled by closeness and capped.
 */
export function computeBonusActions(
  myInfluence: number,
  totalInfluence: number,
  totalPool: number,
  closenessScalar: number,
  maxBonus: number
): number {
  if (totalInfluence === 0) return 0;
  const rawShare = (myInfluence / totalInfluence) * totalPool;
  return Math.min(maxBonus, Math.floor(rawShare * closenessScalar));
}
