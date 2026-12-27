import { governmentLeaderReference, leaderStateId } from "@/lib/government/leaderReference";
import type { Db } from "mongodb";
import { getCountryLeaderStatesCollection } from "@/lib/db/collections/countryLeaderState";
import type { PersistedConfidenceDriverBreakdown } from "@/lib/db/types/countryLeaderState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { adjustLeaderConfidence } from "@/lib/turn/rulingPartyConfidence";
import {
  computeTurnDrift,
  getConfidenceConsequenceLevel,
  CONFIDENCE_CONSEQUENCE_DESCRIPTIONS,
  type PurgeEvent,
  type TurnDriftResult,
} from "@/lib/onePartyState/rulingPartyPriorities";
import {
  buildConfidenceDriverBreakdown,
  FACTION_CHALLENGE_CONFIDENCE_THRESHOLD,
  type RegionMode,
} from "@/lib/onePartyState/rules/rpOnePartyRules";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";

/**
 * Process one turn of ruling-party confidence drift for a single one-party
 * state country. Called once per turn per country from
 * `processOnePartyBillLifecycle`.
 *
 * Steps:
 * 1. Fetch the country's current leader from governmentFormations.
 * 2. Fetch their confidence state.
 * 3. Compute drift from recent policies and unprocessed purges.
 * 4. Apply the delta to confidence.
 * 5. Log consequences if thresholds are crossed.
 * 6. Return the result for telemetry/logging.
 */
export interface RulingPartyConfidenceTurnResult {
  leaderId: string;
  previousConfidence: number;
  newConfidence: number;
  delta: number;
  driftDetails: TurnDriftResult;
  consequenceLevel: ReturnType<typeof getConfidenceConsequenceLevel>;
  consequenceDescription: string;
  purgeEventsProcessed: number;
  lastDriverBreakdown: PersistedConfidenceDriverBreakdown;
}

async function resolveRegionMode(db: Db): Promise<RegionMode> {
  try {
    const doc = await gameStateCollection<{ _id: string; regionMode?: RegionMode }>(db).findOne(
      { _id: "current" },
      { projection: { regionMode: 1 } }
    );
    return doc?.regionMode === "rp" ? "rp" : "full";
  } catch {
    return "full";
  }
}

export async function processRulingPartyConfidenceTurn(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  policyCategories: string[] = [],
  purgeEvents: PurgeEvent[] = []
): Promise<RulingPartyConfidenceTurnResult | null> {
  // 1. Find current country leader
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  const leaderId = governmentLeaderReference(gov);
  if (!leaderId) {
    return null; // No leader installed yet
  }

  // 2. Fetch confidence state
  const stateColl = getCountryLeaderStatesCollection(db);
  const stateId = leaderStateId(countryId, leaderId);
  const state = await stateColl.findOne({ _id: stateId });
  if (!state) {
    return null; // No confidence state yet (leader not initialized)
  }

  // 3. Compute drift — uses per-country priority profile + axis effects
  // from CountryConfig (falls back to CN-shaped defaults if either is unset,
  // which preserves backward compatibility during the Phase 3 rollout).
  // Phase 3: passes the leader's current popularLegitimacy so the
  // popular→party coupling bleed contributes to the drift when popular
  // collapse is severe.
  const config = getCountryConfig(countryId);
  const drift = computeTurnDrift(
    {
      policyCategories,
      activePurgeEvents: purgeEvents,
      popularLegitimacy: state.popularLegitimacy,
    },
    config.priorityProfile,
    config.policyAxisEffects
  );

  // 4. Apply delta
  const previousConfidence = state.partyConfidence;
  const newConfidence = await adjustLeaderConfidence(
    db,
    countryId,
    leaderId,
    drift.totalDelta,
    `Turn ${currentTurn} drift: policy=${drift.policyDelta}, purge=${drift.purgeDelta}`,
    currentTurn
  );

  if (!newConfidence) {
    return null;
  }

  const regionMode = await resolveRegionMode(db);
  const breakdown = buildConfidenceDriverBreakdown({
    policyDelta: drift.policyDelta,
    purgeDelta: drift.purgeDelta,
    popularBleedDelta: drift.popularBleedDelta,
  });
  const challengeThreshold = regionMode === "rp" ? FACTION_CHALLENGE_CONFIDENCE_THRESHOLD : 15;
  const lastDriverBreakdown: PersistedConfidenceDriverBreakdown = {
    turn: currentTurn,
    totalDelta: breakdown.totalDeltaPerTurn,
    drivers: breakdown.drivers,
    regionMode,
    challengeThreshold,
  };
  await stateColl.findOneAndUpdate({ _id: stateId }, { $set: { lastDriverBreakdown } });

  // 5. Determine consequences
  const consequenceLevel = getConfidenceConsequenceLevel(newConfidence.partyConfidence);
  const consequenceDescription = CONFIDENCE_CONSEQUENCE_DESCRIPTIONS[consequenceLevel];

  return {
    leaderId: ("kind" in leaderId ? leaderId.id : leaderId).toString(),
    previousConfidence,
    newConfidence: newConfidence.partyConfidence,
    delta: drift.totalDelta,
    driftDetails: drift,
    consequenceLevel,
    consequenceDescription,
    purgeEventsProcessed: drift.details.purges.length,
    lastDriverBreakdown,
  };
}
