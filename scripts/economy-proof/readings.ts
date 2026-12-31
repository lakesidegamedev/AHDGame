/** Reads one settled turn of a proof world into the figures a verdict uses. */
import type { Db } from "mongodb";
import { summarizeTurn, type OutcomeDoc, type SettledPlant } from "./rules/readingRules";
import type { TurnReading } from "./rules/types";

export async function readTurnReading(db: Db, turn: number): Promise<TurnReading> {
  const [outcome, plants, wallets] = await Promise.all([
    db.collection<OutcomeDoc>("producerMarketOutcomes").findOne({ turn }),
    db
      .collection("corporateSectors")
      .find<SettledPlant>(
        { "producerSettlement.turn": turn },
        {
          projection: {
            sectorType: 1,
            countryId: 1,
            "producerSettlement.capacityUnits": 1,
            "producerSettlement.producedUnits": 1,
            "producerSettlement.soldUnits": 1,
            "producerSettlement.deliveredUnits": 1,
            "producerSettlement.revenue": 1,
            "producerSettlement.profit": 1,
            "producerSettlement.labourPaid": 1,
          },
        }
      )
      .toArray(),
    db
      .collection("producerEconomyAccounts")
      .find<{ _id: string; cash: number }>({}, { projection: { cash: 1 } })
      .toArray(),
  ]);
  if (!outcome) throw new Error(`Turn ${turn} settled no market in this world`);
  return summarizeTurn(turn, outcome, plants, wallets);
}
