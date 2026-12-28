import { ObjectId, type Db, type Filter } from "mongodb";
import type { ScopedVoteOfficial } from "@/lib/congress/billVoting";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { ElectedOfficial } from "@/lib/db/types";

export async function loadVoteOfficials(
  db: Db,
  scopes: Array<{ countryId: string; officeType: string; voteKeys: string[] }>
): Promise<ScopedVoteOfficial[]> {
  const votersByScope = new Map<
    string,
    { countryId: string; officeType: string; characterIds: Set<string>; nppIds: Set<string> }
  >();
  for (const scope of scopes) {
    const key = `${scope.countryId}:${scope.officeType}`;
    const voters = votersByScope.get(key) ?? {
      countryId: scope.countryId,
      officeType: scope.officeType,
      characterIds: new Set<string>(),
      nppIds: new Set<string>(),
    };
    for (const voteKey of scope.voteKeys) {
      if (voteKey.startsWith("npp_") && ObjectId.isValid(voteKey.slice(4))) {
        voters.nppIds.add(voteKey.slice(4));
      } else if (ObjectId.isValid(voteKey)) {
        voters.characterIds.add(voteKey);
      }
    }
    votersByScope.set(key, voters);
  }
  const filters = [...votersByScope.values()].flatMap((scope) => {
    const voterFilters: Filter<ElectedOfficial>[] = [];
    if (scope.characterIds.size > 0) {
      voterFilters.push({
        characterId: { $in: [...scope.characterIds].map((id) => new ObjectId(id)) },
        nppId: null,
      });
    }
    if (scope.nppIds.size > 0) {
      voterFilters.push({ nppId: { $in: [...scope.nppIds].map((id) => new ObjectId(id)) } });
    }
    return voterFilters.length > 0
      ? [{ countryId: scope.countryId, officeType: scope.officeType, $or: voterFilters }]
      : [];
  });
  if (filters.length === 0) return [];
  return electedOfficialsCollection(db)
    .find({ $or: filters } as Filter<ElectedOfficial>)
    .project<ScopedVoteOfficial>({
      characterId: 1,
      countryId: 1,
      nppId: 1,
      officeType: 1,
      seatsHeld: 1,
    })
    .toArray();
}
