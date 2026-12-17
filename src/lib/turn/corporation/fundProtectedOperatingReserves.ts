import type { Db } from "mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/** Funding and its per-corporation turn stamp are written in one operation. */
export async function fundProtectedOperatingReserves(db: Db, turn: number) {
  const funding = { $min: ["$liquidCapital", "$operatingReserveFundingPerTurn"] };
  await corporationsCollection(db).updateMany(
    {
      operatingReserveFundingPerTurn: { $gt: 0 },
      liquidCapital: { $gt: 0 },
      $or: [
        { operatingReserveFundedTurn: { $exists: false } },
        { operatingReserveFundedTurn: { $lt: turn } },
      ],
    },
    [
      {
        $set: {
          liquidCapital: { $subtract: ["$liquidCapital", funding] },
          operatingReserveBalance: {
            $add: [{ $ifNull: ["$operatingReserveBalance", 0] }, funding],
          },
          operatingReserveFundedTurn: turn,
        },
      },
    ]
  );
}
