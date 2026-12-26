/**
 * Pure contiguous region cluster selection over a country's geographic
 * adjacency map so seeded NPP corporations open with a connected multi-region
 * footprint in their own industry rather than isolated single-state plants.
 */
import type { CountryId } from "@/lib/constants/countries";
import { adjacentStates } from "@/lib/constants/stateAdjacency";

export interface ContiguousClusterInput {
  countryId: CountryId;
  startStateId: string;
  targetCount: number;
  /** Candidate region IDs in priority order (e.g. GDP descending). */
  allowedRegionIds: readonly string[];
  adjacency?: (countryId: CountryId, stateId: string) => readonly string[];
}

export function selectContiguousRegions(input: ContiguousClusterInput): string[] {
  const { countryId, startStateId, targetCount, allowedRegionIds } = input;
  const getNeighbors = input.adjacency ?? adjacentStates;
  const goal = Math.max(1, Math.floor(targetCount));
  const allowedSet = new Set(allowedRegionIds);
  const rank = new Map<string, number>();
  allowedRegionIds.forEach((id, idx) => rank.set(id, idx));

  const start = allowedSet.has(startStateId) ? startStateId : allowedRegionIds[0];
  if (!start) return [];

  const chosen: string[] = [start];
  const visited = new Set<string>([start]);
  const queue: string[] = [start];

  while (queue.length > 0 && chosen.length < goal) {
    const current = queue.shift()!;
    const neighbors = getNeighbors(countryId, current)
      .filter((id) => allowedSet.has(id) && !visited.has(id))
      .sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity));
    for (const next of neighbors) {
      if (chosen.length >= goal) break;
      visited.add(next);
      chosen.push(next);
      queue.push(next);
    }
  }

  // If the connected component is smaller than targetCount (e.g. islands or
  // disconnected regions), backfill in caller priority order.
  if (chosen.length < goal) {
    for (const id of allowedRegionIds) {
      if (chosen.length >= goal) break;
      if (visited.has(id)) continue;
      visited.add(id);
      chosen.push(id);
    }
  }

  return chosen;
}
