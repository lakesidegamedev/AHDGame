import { type Db, type ObjectId, type Document } from "mongodb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { clearRetiredOfficePointers } from "@/lib/country/clearRetiredOfficePointers";
import { mergeRegion } from "@/lib/country/mergeRegion";

/** A single Berlin executive survives alongside both parliamentary delegations. */
export async function mergeBerlinForWest(db: Db, turn: number) {
  return withAtomicResult(db, async (tx) => {
    const officials = electedOfficialsCollection<Document>(tx);
    const incumbent = await officials.findOne({
      countryId: "DE",
      state: "BE",
      officeType: "ministerPresident",
    });
    if (incumbent) {
      const outgoing = await officials
        .find<{
          _id: ObjectId;
          officeType: string;
          characterId?: ObjectId | null;
          nppId?: ObjectId | null;
        }>({ countryId: "DE", state: "BEO", officeType: "ministerPresident" })
        .toArray();
      for (const official of outgoing) {
        await clearRetiredOfficePointers(tx, { ...official, state: "BEO" }, new Date());
      }
      if (outgoing.length)
        await officials.deleteMany({ _id: { $in: outgoing.map((row) => row._id) } });
    }
    return mergeRegion(tx, { fromRegionId: "BEO", toRegionId: "BE", currentTurn: turn });
  });
}
