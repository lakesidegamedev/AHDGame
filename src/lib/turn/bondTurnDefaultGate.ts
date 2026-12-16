import { ObjectId, type Db } from "mongodb";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";

/** A default cascade has no work until a non-state issuer closes below zero cash. */
export async function hasNegativeBondIssuer(
  db: Db,
  issuerIds: readonly string[]
): Promise<boolean> {
  if (issuerIds.length === 0) return false;
  const negative = await (
    await getCorporationsCollection(db)
  )
    .find({
      _id: { $in: issuerIds.map((id) => new ObjectId(id)) },
      liquidCapital: { $lt: 0 },
    })
    .project({ _id: 1 })
    .toArray();
  return negative.some((corp) => corp.liquidCapital === undefined || corp.liquidCapital < 0);
}
