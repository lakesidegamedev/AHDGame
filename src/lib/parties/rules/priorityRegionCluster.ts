import type { CountryId } from "@/lib/constants/countriesCore";
import { adjacentStates } from "@/lib/constants/stateAdjacency";

/**
 * True when the cluster forms one connected component under the country's
 * adjacency graph: every state reachable from every other via cluster-internal
 * neighbors. Pure; no DB access.
 */
export function isClusterConnected(country: CountryId, stateIds: readonly string[]): boolean {
  const unique = Array.from(new Set(stateIds));
  if (unique.length <= 1) return true;
  const set = new Set(unique);
  const visited = new Set<string>();
  const queue: string[] = [unique[0]!];
  visited.add(unique[0]!);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const neighbor of adjacentStates(country, cur)) {
      if (set.has(neighbor) && !visited.has(neighbor)) {
        visited.add(neighbor);
        queue.push(neighbor);
      }
    }
  }
  return visited.size === unique.length;
}
