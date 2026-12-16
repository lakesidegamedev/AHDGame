import { randomUUID } from "node:crypto";
import type { Db, Document, ObjectId, UpdateFilter } from "mongodb";
import type { CeoActor } from "@/lib/corporations/ceoActor";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { withSessionDb } from "@/lib/db/sessionDb";
import { directingParentCorporationId } from "./authorization";

class BrandingConflict extends Error {}

/** Recheck parent authority in the same transaction that writes the subsidiary.
 * Fence the parent row too, so a concurrent CEO change cannot commit over it. */
export async function writeParentBranding(
  db: Db,
  actor: CeoActor,
  subsidiaryId: ObjectId,
  expectedParentId: ObjectId,
  filter: Document,
  update: UpdateFilter<Corporation>
): Promise<boolean> {
  try {
    return await withSessionDb(db, async (tx) => {
      const corps = corporationsCollection(tx);
      const subsidiary = await corps.findOne({ _id: subsidiaryId });
      if (!subsidiary) throw new BrandingConflict();
      const parentId = await directingParentCorporationId(tx, actor, subsidiary);
      if (!parentId?.equals(expectedParentId)) throw new BrandingConflict();
      const parentFence = await corps.updateOne({ _id: parentId }, {
        $set: { parentBrandingFence: randomUUID() },
      } as UpdateFilter<Corporation>);
      if (parentFence.matchedCount !== 1) throw new BrandingConflict();
      const changed = await corps.updateOne({ _id: subsidiaryId, ...filter }, update);
      if (changed.matchedCount !== 1) throw new BrandingConflict();
      return true;
    });
  } catch (error) {
    if (error instanceof BrandingConflict) return false;
    throw error;
  }
}
