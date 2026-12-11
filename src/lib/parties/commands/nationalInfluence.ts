import { ObjectId, type Db } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import { executeNationalPartyInfluence } from "@/lib/influence/partyExecutor";
import { INFLUENCE_ACTIONS } from "@/lib/influence/constants";
import type { InfluenceType } from "@/lib/db/types/nppInfluence";
import type { PoliticalParty } from "@/lib/db/types/party";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

const NATIONAL_PARTY_MANAGEMENT_ACTIONS: InfluenceType[] = [
  "boost_favorability",
  "boost_influence",
  "boost_loyalty",
  "reduce_stubbornness",
  "relocate_state",
];

export interface NationalPartyInfluenceQueueItem {
  nppId: string;
  influenceType: InfluenceType;
  fundAmount: number;
  context: { electionId?: string; candidateId?: string; targetStateId?: string };
}

export async function executeNationalPartyInfluenceQueue(
  db: Db,
  {
    party,
    actor,
    queueItems,
  }: {
    party: PoliticalParty;
    actor: AuthUserWithCharacter;
    queueItems: NationalPartyInfluenceQueueItem[];
  }
) {
  const unsupportedItem = queueItems.find(
    (item) => !NATIONAL_PARTY_MANAGEMENT_ACTIONS.includes(item.influenceType)
  );
  if (unsupportedItem) {
    return {
      error: `${INFLUENCE_ACTIONS[unsupportedItem.influenceType].name} is not available in NPP Management.`,
      status: 400,
    } as const;
  }

  // Every action in this queue is NPP Management, which route-level
  // `canUseNationalPartyInfluence` gates to chair / vice-chair / admin /
  // confirmed campaigner. No per-action carve-out remains: NPP Move
  // stopped being campaigner-excluded with suggestion #269.

  const partyId = String(party.sequentialId);
  const results: Array<{
    success: boolean;
    outcome: string;
    message: string;
    nppId: string;
    influenceType: string;
  }> = [];

  for (const item of queueItems) {
    if (!actor.character) {
      return {
        error: "A character is required to use party influence.",
        status: 400,
      } as const;
    }

    const result = await executeNationalPartyInfluence({
      partyId,
      partyObjectId: party._id,
      countryId: party.countryId,
      nppId: new ObjectId(item.nppId),
      influenceType: item.influenceType,
      fundAmount: Math.max(0, Math.floor(item.fundAmount || 0)),
      actorCharacterId: actor.character._id,
      context: item.context || {},
    });

    results.push({
      success: result.success,
      outcome: result.outcome,
      message: result.error ? result.error : result.message,
      nppId: item.nppId,
      influenceType: item.influenceType,
    });

    if (result.error) {
      results[results.length - 1].success = false;
      results[results.length - 1].outcome = "error";
      break;
    }
  }

  const updatedParty = await politicalPartiesCollection(db).findOne({ _id: party._id });

  return {
    results,
    party: updatedParty
      ? {
          politicalStrength: updatedParty.politicalStrength || 0,
          treasury: updatedParty.treasury,
        }
      : null,
  } as const;
}
