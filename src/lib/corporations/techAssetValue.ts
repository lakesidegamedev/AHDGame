import type { Corporation } from "@/lib/db/types/corporation";
import { TECH_ASSET_VALUE_PER_RD_ANCHOR } from "@/lib/constants/corporations";
import { getUnlockedNodes } from "@/lib/techTree/rules/selectors";
import {
  TECH_DECADES,
  getDecadeForYear,
  getResearchableDecades,
} from "@/lib/constants/techTree/decades";

/**
 * Highest slot of the baseline tree. Slots above it are specializations and
 * capstones, which are choices and never handed out (see autoGrantedNodeIds).
 */
const BASELINE_MAX_SLOT = 9;

/**
 * Decade-weighted anchor value of a corporation's unlocked tech-tree nodes.
 *
 * Weight = 0.5^(currentDecadeIndex - nodeDecadeIndex), capped at 1.0 so
 * nodes from the current decade get full weight and each prior decade halves.
 * Returns 0 when currentYear is unknown or the corp has no unlocked nodes.
 *
 * Baseline nodes of already-passed decades carry no value: every corporation
 * gets them for free, so they are shared know-how, not a distinguishing asset.
 * Valuing them priced a dormant firm and a leader almost alike. Only research
 * a company chose and paid for (current or future decades, specializations)
 * counts.
 */
export function computeTechAssetValueAnchor(
  corp: Pick<Corporation, "type" | "unlockedTechNodeIds" | "techDecadeLane">,
  currentYear: number | undefined
): number {
  if (!currentYear || !corp.unlockedTechNodeIds?.length) return 0;
  const nodes = getUnlockedNodes(corp);
  if (nodes.length === 0) return 0;
  const currentDecadeIdx = TECH_DECADES.findIndex((d) => d.id === getDecadeForYear(currentYear).id);
  const researchable = new Set(getResearchableDecades(currentYear).map((d) => d.id));
  let total = 0;
  for (const node of nodes) {
    if (!researchable.has(node.decadeId) && node.slot <= BASELINE_MAX_SLOT) continue;
    const nodeDecadeIdx = TECH_DECADES.findIndex((d) => d.id === node.decadeId);
    const offset = Math.max(0, currentDecadeIdx - nodeDecadeIdx);
    total += node.cost * TECH_ASSET_VALUE_PER_RD_ANCHOR * Math.pow(0.5, offset);
  }
  return total;
}

/** One share-price pass with a fixed year. Companies of the same type often
 * start with identical research. Only reuse a complete match, and keep a
 * copy of the IDs so that an edit cannot change the remembered input. */
export function createTechAssetValuation(currentYear: number | undefined) {
  const values = new Map<Corporation["type"], Map<number, { ids: string[]; value: number }>>();
  return (corp: Parameters<typeof computeTechAssetValueAnchor>[0]) => {
    const ids = corp.unlockedTechNodeIds;
    if (!currentYear || !ids?.length) return 0;
    let byLength = values.get(corp.type);
    if (!byLength) {
      byLength = new Map();
      values.set(corp.type, byLength);
    }
    const previous = byLength.get(ids.length);
    if (previous) {
      let i = 0;
      while (i < ids.length && previous.ids[i] === ids[i]) i++;
      if (i === ids.length) return previous.value;
    }
    const value = computeTechAssetValueAnchor(corp, currentYear);
    byLength.set(ids.length, { ids: ids.slice(), value });
    return value;
  };
}
