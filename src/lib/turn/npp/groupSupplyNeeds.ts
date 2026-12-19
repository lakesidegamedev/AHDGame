/** Load per-group input needs for subsidiaries directed to supply their group. */
import { ObjectId, type Db } from "mongodb";
import { buildGroupSupplyNeedsByRoot } from "@/lib/corporations/groups/supplyNeeds";
import type { GroupMembership } from "@/lib/corporations/groups/groupMembership";
import { getCorporateSectorsCollection } from "@/lib/db/collections/corporateSectors";
import type { Corporation } from "@/lib/db/types";

export async function loadGroupSupplyNeedsByRoot(
  db: Db,
  nppCorps: readonly Corporation[],
  groupMembership: GroupMembership | undefined
) {
  const supplyRootIds = new Set(
    nppCorps
      .filter((corp) => corp.groupDirection?.objective === "supply" && !corp.caretakerCeo)
      .map((corp) => groupMembership?.rootByCorpId.get(corp._id.toString()))
      .filter((rootId): rootId is string => !!rootId)
  );
  const supplyMemberIds = [
    ...new Set(
      [...supplyRootIds].flatMap((rootId) => groupMembership?.membersByRootId.get(rootId) ?? [])
    ),
  ];
  if (supplyMemberIds.length === 0) return new Map();
  const sectors = await (
    await getCorporateSectorsCollection(db)
  )
    .find(
      { corporationId: { $in: supplyMemberIds.map((id) => new ObjectId(id)) } },
      { projection: { corporationId: 1, "producerSettlement.inputReceipts": 1 } }
    )
    .toArray();
  return buildGroupSupplyNeedsByRoot(groupMembership, sectors);
}
