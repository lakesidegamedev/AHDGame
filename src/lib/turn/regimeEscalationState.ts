import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getRegimeEscalationCollection } from "@/lib/db/collections/regimeEscalation";
import type { EscalationState } from "@/lib/db/types/regimeEscalation";

/** Upsert the stable row so a player action can run before the first turn. */
export async function ensureInitialEscalationState(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<EscalationState> {
  const coll = getRegimeEscalationCollection(db);
  const seed: EscalationState = {
    _id: countryId,
    countryId,
    currentStage: "stable",
    stageEnteredAtTurn: currentTurn,
    dwellCounters: {
      stage1: 0,
      stage2: { sustained: 0, cumulativeIn168: 0 },
      stage3: 0,
      stage4: 0,
    },
    conventionInProgress: false,
    activeDecision: null,
    decisionQueue: [],
    transitionHistory: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await coll.updateOne({ _id: countryId }, { $setOnInsert: seed }, { upsert: true });
  const existing = await coll.findOne({ _id: countryId });
  if (!existing) throw new Error("Regime escalation initialization did not persist");
  return existing;
}
