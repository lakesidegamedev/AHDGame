import type { Db, ObjectId } from "mongodb";
import type { UnionEndorsement } from "@/lib/db/types/union";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { unionBillPull, type UnionBillStanceInput } from "@/lib/unions/rules/billStancePressure";

/** Net union pull per bill id, in two reads for the whole batch. Bills without a stance are absent. */
export async function loadUnionBillPulls(
  db: Db,
  bills: readonly { _id: ObjectId }[]
): Promise<Map<string, number>> {
  const pulls = new Map<string, number>();
  if (bills.length === 0) return pulls;
  const stances = await unionEndorsementsCollection<UnionEndorsement>(db)
    .find(
      { billId: { $in: bills.map((bill) => bill._id) }, kind: { $ne: "candidate" } },
      { projection: { _id: 0, unionId: 1, billId: 1, stance: 1 } }
    )
    .toArray();
  if (stances.length === 0) return pulls;
  const unions = await unionsCollection(db)
    .find(
      { _id: { $in: stances.map((row) => row.unionId) } },
      { projection: { approval: 1, suspended: 1 } }
    )
    .toArray();
  const unionById = new Map(unions.map((union) => [union._id.toString(), union]));
  const byBill = new Map<string, UnionBillStanceInput[]>();
  for (const { billId, unionId, stance } of stances) {
    const union = unionById.get(unionId.toString());
    if (!union) continue;
    const list = byBill.get(billId.toString()) ?? [];
    list.push({ stance, union });
    byBill.set(billId.toString(), list);
  }
  for (const [billId, list] of byBill) pulls.set(billId, unionBillPull(list));
  return pulls;
}
