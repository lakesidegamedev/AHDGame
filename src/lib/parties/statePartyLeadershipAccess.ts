import type { Db } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isRpMode, isSingleRegionRpRegionId } from "@/lib/world/rp/rpModeManifest";

/**
 * Resolve effective chapter chair/vice-chair flags for a state party route.
 * On single-region RP `*_ALL` chapters (where redundant chapter elections do
 * not spawn), national chair and vice chair inherit the corresponding role.
 */
export async function resolveStatePartyLeadershipRoles(params: {
  db: Db;
  countryId: string;
  stateId: string;
  party: Pick<PoliticalParty, "chairId" | "viceChairId" | "treasurerId">;
  stateParty: Pick<StatePartyOrg, "chairId" | "viceChairId" | "treasurerId"> | null | undefined;
  characterId: { toString(): string };
}): Promise<{ isChair: boolean; isViceChair: boolean; isTreasurer: boolean }> {
  const { db, countryId, stateId, party, stateParty, characterId } = params;
  const charId = characterId.toString();
  const isSingleRegionRp =
    isSingleRegionRpRegionId(countryId, stateId) &&
    isRpMode(
      (
        await gameStateCollection<{ _id: string; regionMode?: string }>(db).findOne(
          { _id: "current" },
          { projection: { regionMode: 1 } }
        )
      )?.regionMode
    );
  return {
    isChair:
      stateParty?.chairId?.toString() === charId ||
      (isSingleRegionRp && party.chairId?.toString() === charId),
    isViceChair:
      stateParty?.viceChairId?.toString() === charId ||
      (isSingleRegionRp && party.viceChairId?.toString() === charId),
    isTreasurer:
      stateParty?.treasurerId?.toString() === charId ||
      (isSingleRegionRp && party.treasurerId?.toString() === charId),
  };
}
