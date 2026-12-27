import type { Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { LEADERSHIP_ROLES } from "@/lib/congress/leadershipRoles";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { getPartyMap } from "@/lib/db/partyMap";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { LeadershipRole } from "@/lib/db/types/leadership";
import { getPartyHex } from "@/lib/utils/politics";

export interface LeaderDisplay {
  role: LeadershipRole;
  label: string;
  chamber: "house" | "senate";
  characterId: string | null;
  sequentialId: number | null;
  characterName: string;
  party: string | null;
  partyName: string;
  partyColor: string;
  state?: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  isVacant: boolean;
  isNPP?: boolean;
}

export interface CongressLeadersResponse {
  leaders: LeaderDisplay[];
  isAdmin: boolean;
}

export async function loadCongressLeaders(
  db: Db,
  isAdmin = false
): Promise<CongressLeadersResponse> {
  const usCountryId = COUNTRY_CONFIGS.US.id;
  const partyMap = await getPartyMap(db, usCountryId);
  const enabledCountries = isAdmin ? undefined : await getEnabledCountryIds();

  if (enabledCountries && !enabledCountries.includes(usCountryId)) {
    return { leaders: [], isAdmin };
  }

  const docs = await congressLeadersCollection(db).find({}).toArray();
  const byRole = new Map(docs.map((d) => [d.role, d]));

  const leaderIds = docs.filter((d) => d.characterId).map((d) => d.characterId!);
  const characters = leaderIds.length
    ? await charactersCollection(db)
        .find({ _id: { $in: leaderIds } })
        .project({ _id: 1, avatarUrl: 1, homeState: 1, sequentialId: 1, userId: 1 })
        .toArray()
    : [];
  const avatarMap = new Map(characters.map((c) => [c._id.toString(), c.avatarUrl]));
  const stateMap = new Map(characters.map((c) => [c._id.toString(), c.homeState]));
  const seqIdMap = new Map(characters.map((c) => [c._id.toString(), c.sequentialId]));
  const charUserIdMap = new Map(
    characters.filter((c) => c.userId).map((c) => [c._id.toString(), c.userId])
  );
  const borderMap = await fetchBordersByUserIds(
    db,
    characters.filter((c) => c.userId).map((c) => c.userId)
  );

  // Fill state, avatar, and sequentialId for NPPs (character lookup returns nothing for NPP ids).
  const nppIdSet = new Set<string>();
  if (leaderIds.length > 0) {
    const charIds = new Set(characters.map((c) => c._id.toString()));
    const nppIds = leaderIds.filter((id) => !charIds.has(id.toString()));
    if (nppIds.length > 0) {
      const npps = await nppsCollection(db)
        .find({ _id: { $in: nppIds } })
        .project({ _id: 1, homeState: 1, avatarUrl: 1, sequentialId: 1 })
        .toArray();
      for (const npp of npps) {
        const nppIdStr = npp._id.toString();
        nppIdSet.add(nppIdStr);
        stateMap.set(nppIdStr, npp.homeState);
        avatarMap.set(nppIdStr, npp.avatarUrl);
        seqIdMap.set(nppIdStr, npp.sequentialId);
      }
    }
  }

  const leaders: LeaderDisplay[] = LEADERSHIP_ROLES.map(({ role, label, chamber }) => {
    const doc = byRole.get(role);
    const vacant = !doc?.characterId;
    const party = doc?.party ?? null;
    const p = party ? partyMap.get(party) : null;
    const charIdStr = doc?.characterId?.toString();
    const state = charIdStr ? stateMap.get(charIdStr) : undefined;
    const isNPP = charIdStr ? nppIdSet.has(charIdStr) : false;
    return {
      role,
      label,
      chamber,
      characterId: charIdStr ?? null,
      sequentialId: charIdStr ? (seqIdMap.get(charIdStr) ?? null) : null,
      characterName: doc?.characterName ?? "Vacant",
      party,
      partyName: p?.name ?? (party === "independent" ? "Independent" : (party ?? "-")),
      partyColor: getPartyHex(party ?? "", p?.color),
      state,
      avatarUrl: charIdStr ? avatarMap.get(charIdStr) : undefined,
      borderKey: charIdStr
        ? (borderMap.get(charUserIdMap.get(charIdStr)?.toString() ?? "")?.borderKey ?? null)
        : null,
      tintColor: charIdStr
        ? (borderMap.get(charUserIdMap.get(charIdStr)?.toString() ?? "")?.tintColor ?? null)
        : null,
      isVacant: vacant,
      isNPP,
    };
  });

  return { leaders, isAdmin };
}
