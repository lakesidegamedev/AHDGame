import type { NPP, NppMemoryActorKind, NppMemoryEvent, NppMemoryKind } from "@/lib/db/types/npp";

/** Hard cap on stored memory events per NPP (~800 bytes max). */
export const NPP_MEMORY_MAX_EVENTS = 10;

/** Half-life in game turns (96 turns = 2 game years). Decay is read-time only. */
export const NPP_MEMORY_HALF_LIFE_TURNS = 96;

/** Floor below which an old memory event carries zero effective weight. */
export const NPP_MEMORY_MIN_EFFECTIVE_WEIGHT = 1;

/** Bounds on summed affinity from political memory for one actor. */
export const NPP_MEMORY_AFFINITY_MIN = -50;
export const NPP_MEMORY_AFFINITY_MAX = 50;

/** Canonical initial weights for standard political memory events. */
export const NPP_MEMORY_WEIGHTS: Record<NppMemoryKind, number> = {
  hard_whip_strain: -8,
  cabinet_fired: -22,
  cabinet_appointed: 18,
  party_expelled: -28,
  deal_kept: 16,
  deal_broken: -26,
  endorsed_ally: 12,
  primary_rival: -14,
  bill_ally: 8,
  self_interested_vote: -6,
  sector_ally: 10,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Pure read-time exponential decay of a memory event's signed weight.
 * Never requires a periodic turn write to decay old memories.
 */
export function decayedMemoryWeight(event: NppMemoryEvent, currentTurn: number): number {
  const age = Math.max(0, currentTurn - event.turn);
  const factor = Math.pow(0.5, age / NPP_MEMORY_HALF_LIFE_TURNS);
  const effective = event.weight * factor;
  if (Math.abs(effective) < NPP_MEMORY_MIN_EFFECTIVE_WEIGHT) return 0;
  return Math.round(effective * 10) / 10;
}

/**
 * Append a new memory event while deduplicating same-turn same-kind same-actor
 * events and pruning the ledger to NPP_MEMORY_MAX_EVENTS strongest/newest entries.
 */
export function recordMemoryEvent(
  existing: readonly NppMemoryEvent[] | undefined,
  incoming: NppMemoryEvent,
  currentTurn: number
): NppMemoryEvent[] {
  const normalized: NppMemoryEvent = {
    ...incoming,
    weight: clamp(incoming.weight, -30, 30),
    summary: incoming.summary.trim().slice(0, 140),
  };

  const kept: NppMemoryEvent[] = [];
  let replaced = false;
  for (const item of existing ?? []) {
    if (
      item.kind === normalized.kind &&
      item.actorKind === normalized.actorKind &&
      item.actorId === normalized.actorId &&
      item.turn === normalized.turn
    ) {
      kept.push(normalized);
      replaced = true;
      continue;
    }
    if (Math.abs(decayedMemoryWeight(item, currentTurn)) >= NPP_MEMORY_MIN_EFFECTIVE_WEIGHT) {
      kept.push(item);
    }
  }
  if (!replaced) kept.push(normalized);

  if (kept.length <= NPP_MEMORY_MAX_EVENTS) {
    return kept.sort((a, b) => b.turn - a.turn);
  }

  return kept
    .sort((a, b) => {
      const weightDiff =
        Math.abs(decayedMemoryWeight(b, currentTurn)) -
        Math.abs(decayedMemoryWeight(a, currentTurn));
      if (weightDiff !== 0) return weightDiff;
      return b.turn - a.turn;
    })
    .slice(0, NPP_MEMORY_MAX_EVENTS)
    .sort((a, b) => b.turn - a.turn);
}

/**
 * Signed trust/grudge score [-50, +50] toward one specific actor
 * (a player character, a party, or another NPP).
 */
export function memoryAffinityForActor(
  memory: readonly NppMemoryEvent[] | undefined,
  actorKind: NppMemoryActorKind,
  actorId: string | null | undefined,
  currentTurn: number
): number {
  if (!memory || memory.length === 0 || !actorId) return 0;
  let total = 0;
  for (const event of memory) {
    if (event.actorKind !== actorKind || event.actorId !== actorId) continue;
    total += decayedMemoryWeight(event, currentTurn);
  }
  return Math.round(clamp(total, NPP_MEMORY_AFFINITY_MIN, NPP_MEMORY_AFFINITY_MAX) * 10) / 10;
}

/** Count recent events of one kind within a turn window (e.g. repeat self-interested votes). */
export function countRecentMemoryKind(
  memory: readonly NppMemoryEvent[] | undefined,
  kind: NppMemoryKind,
  currentTurn: number,
  windowTurns: number
): number {
  if (!memory || memory.length === 0) return 0;
  let count = 0;
  for (const event of memory) {
    if (event.kind !== kind) continue;
    if (currentTurn - event.turn <= windowTurns) count++;
  }
  return count;
}

export interface NppActorTie {
  actorKind: NppMemoryActorKind;
  actorId: string;
  affinity: number;
  latestSummary: string;
  latestTurn: number;
}

/** Aggregate top allies and rivals from an NPP's bounded memory ledger for profile display. */
export function deriveTopTies(
  memory: readonly NppMemoryEvent[] | undefined,
  currentTurn: number,
  limit = 3
): { allies: NppActorTie[]; rivals: NppActorTie[] } {
  if (!memory || memory.length === 0) return { allies: [], rivals: [] };
  const byActor = new Map<string, NppActorTie>();
  for (const event of memory) {
    const w = decayedMemoryWeight(event, currentTurn);
    if (w === 0) continue;
    const key = `${event.actorKind}:${event.actorId}`;
    const existing = byActor.get(key);
    if (!existing) {
      byActor.set(key, {
        actorKind: event.actorKind,
        actorId: event.actorId,
        affinity: w,
        latestSummary: event.summary,
        latestTurn: event.turn,
      });
    } else {
      existing.affinity = Math.round((existing.affinity + w) * 10) / 10;
      if (event.turn >= existing.latestTurn) {
        existing.latestTurn = event.turn;
        existing.latestSummary = event.summary;
      }
    }
  }
  const values = [...byActor.values()];
  const allies = values
    .filter((t) => t.affinity >= 4)
    .sort((a, b) => b.affinity - a.affinity)
    .slice(0, limit);
  const rivals = values
    .filter((t) => t.affinity <= -4)
    .sort((a, b) => a.affinity - b.affinity)
    .slice(0, limit);
  return { allies, rivals };
}

/** Build a short readable political profile summary for an NPP page. */
export function buildCareerHeadline(
  npp: Pick<
    NPP,
    "personality" | "policies" | "politicalInfluence" | "favorability" | "politicalMemory"
  >,
  currentTurn: number
): string {
  const loyalty = npp.personality?.loyalty ?? 50;
  const ambition = npp.personality?.ambition ?? 50;
  const stubbornness = npp.personality?.stubbornness ?? 50;

  let temperament = "Pragmatic lawmaker";
  if (stubbornness >= 70 && loyalty <= 45) temperament = "Independent-minded maverick";
  else if (loyalty >= 75 && stubbornness <= 45) temperament = "Reliable party regular";
  else if (ambition >= 75) temperament = "Ambitious climber";
  else if (stubbornness >= 70) temperament = "Hardline ideologue";

  const econ = npp.policies?.economic ?? 0;
  const leaning = econ <= -2 ? "left-leaning" : econ >= 2 ? "right-leaning" : "centrist";

  const strains = countRecentMemoryKind(npp.politicalMemory, "hard_whip_strain", currentTurn, 96);
  const broken = countRecentMemoryKind(npp.politicalMemory, "deal_broken", currentTurn, 144);
  const kept = countRecentMemoryKind(npp.politicalMemory, "deal_kept", currentTurn, 144);

  const notes: string[] = [];
  if (broken > 0) notes.push("wary after broken promises");
  else if (kept > 0) notes.push("receptive to trusted dealmakers");
  if (strains >= 2) notes.push("frustrated by heavy party whipping");

  return notes.length > 0
    ? `${temperament} (${leaning}), ${notes.join("; ")}.`
    : `${temperament} (${leaning}).`;
}
