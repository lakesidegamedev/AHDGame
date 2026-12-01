import type { Db, ObjectId } from "mongodb";
import { boundSession } from "@/lib/db/sessionDb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * Lock both policy documents in a signing transaction. Policy edits must write
 * the same company document, so a concurrent edit conflicts and is retried.
 */
export async function fenceNewSupplyAgreement(
  db: Db,
  first: ObjectId,
  second: ObjectId
): Promise<boolean> {
  if (!boundSession(db)) throw new Error("Supply signing requires a transaction");
  const parties = [first, second].sort((a, b) => a.toHexString().localeCompare(b.toHexString()));
  if (parties[0].equals(parties[1])) return false;
  for (let i = 0; i < parties.length; i++) {
    const result = await corporationsCollection(db).updateOne(
      { _id: parties[i], blockedTradeCorporationIds: { $ne: parties[1 - i].toHexString() } },
      { $inc: { tradePolicyRevision: 1 } }
    );
    if (result.matchedCount !== 1) return false;
  }
  return true;
}
