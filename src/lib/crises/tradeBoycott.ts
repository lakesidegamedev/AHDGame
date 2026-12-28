import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { embargoBarredByTreaty } from "@/lib/internationalOrganizations/europeanIntegration/memberTermsService";

/** Block all trade between two countries for a while. One boycott per crisis, however often it runs. */
export async function imposeCrisisBoycott(
  db: Db,
  input: {
    crisisId: ObjectId;
    characterId: ObjectId;
    sourceCountry: CountryId;
    targetCountry: CountryId;
    currentTurn: number;
    durationTurns: number;
  }
): Promise<void> {
  const { crisisId, sourceCountry, targetCountry, currentTurn } = input;
  if (sourceCountry === targetCountry) return;
  // The country may have rejoined before the answer came.
  if (await embargoBarredByTreaty(db, sourceCountry, targetCountry)) return;
  const boycott: Omit<TradeEmbargo, "_id"> = {
    sourceCountry,
    targetCountry,
    commodity: "all",
    direction: "both",
    mode: "block",
    origin: "crisis",
    createdBy: input.characterId,
    createdTurn: currentTurn,
    expiresTurn: currentTurn + input.durationTurns,
    sourceCrisisId: crisisId,
    sourceOutcomeId: "boycott",
  };
  await tradeEmbargoesCollection<TradeEmbargo>(db).updateOne(
    { sourceCrisisId: crisisId, sourceOutcomeId: "boycott" },
    { $setOnInsert: boycott },
    { upsert: true }
  );
}
