/**
 * Standing targeted ads follow a character into every candidacy. Mutates only
 * loaded documents in the read-side overlay; never persists candidacies.
 */
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import { combinedAds } from "./rules";

export function applyStandingAds(
  candidates: ElectionCandidate[],
  characters: Map<string, Character>
): void {
  for (const candidate of candidates) {
    if (candidate.isNPP) continue;
    const ads = characters.get(candidate.characterId.toString())?.targetedAds;
    if (ads?.length) candidate.targetedAds = combinedAds(candidate.targetedAds, ads);
  }
}
