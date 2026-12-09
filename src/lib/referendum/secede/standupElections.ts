/** Independence opens immediate elections for all new regional mandates, retaining the caretaker FM. */
import { ObjectId, type Db } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import type { Seat } from "@/lib/db/types/seat";
import type { State } from "@/lib/db/types/state";
import { buildStandupElections } from "./rules/standupElections";
import type { SecedingCountryId } from "./subRegions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { seatsCollection } from "@/lib/db/repositories/seats";

export async function standupElections(
  db: Db,
  countryId: SecedingCountryId,
  currentTurn: number,
  now: Date
): Promise<void> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { startingYear: 1, preset: 1 } }
  );
  const regions = await statesCollection(db).find({ countryId }).toArray();
  const { rows, councils } = buildStandupElections({
    countryId,
    regions,
    currentTurn,
    now,
    startingYear: gameState?.startingYear ?? 2019,
    preset: gameState?.preset,
    id: () => new ObjectId().toHexString(),
  });
  await electionsCollection(db).insertMany(
    rows.map((row) => ({ ...row, _id: new ObjectId(row._id) }))
  );
  await statesCollection(db).bulkWrite(
    regions.map((region) => ({
      updateOne: {
        filter: { _id: region._id },
        update: { $set: { stateSenateSeats: councils[region._id] } },
      },
    }))
  );
  await seatsCollection(db).bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { _id: row.seatId! },
        update: {
          $set: {
            countryId,
            electionType: row.electionType.replace("snap_", ""),
            state: row.state,
            totalSeats: row.totalSeats,
            displayName: `${row.state} ${row.electionType.replace("snap_", "")}`,
            shortName: row.state,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        upsert: true,
      },
    }))
  );
}
