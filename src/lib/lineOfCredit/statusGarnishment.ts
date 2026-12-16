import type { Db, ObjectId } from "mongodb";
import { locLedgerCollection } from "@/lib/db/repositories/locLedger";
import { sumSettledGarnishment } from "./rules/statusGarnishment";

export async function loadSettledGarnishment(db: Db, characterId: ObjectId, turn: number) {
  const rows = await locLedgerCollection(db)
    .find(
      {
        characterId,
        type: "garnishment",
        turn,
        "meta.garnishmentSource": { $in: ["ceo_dividend", "bond_coupon"] },
      },
      {
        projection: {
          "meta.garnishmentSource": 1,
          "meta.garnishedInternal": 1,
          "meta.incomeInternalApplied": 1,
        },
      }
    )
    .toArray();
  return sumSettledGarnishment(rows);
}
