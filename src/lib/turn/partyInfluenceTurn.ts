import { withTurnValueSettlement } from "./withTurnValueSettlement";
// src/lib/turn/partyInfluenceTurn.ts
import type { Db, ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Character, GameConfig } from "@/lib/db/types";

import { energyActionLimits } from "@/lib/stats/statDrift";
import { STAT_MIN } from "@/lib/stats/statsConstants";
import { appendActionGrantLog } from "./actionGrantLog";
import {
  CAUCUS_BONUS_MIN_MEMBERS,
  DEFAULT_PARTY_INFLUENCE_MAX_BONUS,
  DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER,
  computeBonusActions,
  computeClosenessScalar,
  computeInfamyPenalty,
  computeLeadershipBonus,
  computeNewInfluence,
  computeTurnGain,
  loadBonusQualifiedCaucusIds,
  loadLeadershipBonusOptions,
} from "@/lib/parties/partyInfluence";
import { getPoliticalPartiesCollection } from "@/lib/db/collections/politicalParties";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { caucusesCollection } from "@/lib/db/repositories/caucuses";

export {
  CAUCUS_BONUS_MIN_MEMBERS,
  DEFAULT_PARTY_INFLUENCE_MAX_BONUS,
  DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER,
  computeBonusActions,
  computeClosenessScalar,
  computeInfamyPenalty,
  computeLeadershipBonus,
  computeNewInfluence,
  computeTurnGain,
  loadBonusQualifiedCaucusIds,
  loadLeadershipBonusOptions,
};

/**
 * Process party influence accumulation and bonus action distribution for all player characters.
 * Runs after processActionRefresh; bonus actions are applied with the same
 * Energy-scaled cap as refresh so party grants cannot push a character above
 * their per-character action cap (see {@link energyActionLimits}).
 */
export async function processPartyInfluenceTurn(
  characters: Character[],
  config: GameConfig | null,
  now: Date,
  turnNumber?: number
): Promise<void> {
  const db = await getDb();
  const currentTurn =
    turnNumber ??
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }))
      ?.currentTurn ??
    0;
  await withTurnValueSettlement(db, "player-party-influence", currentTurn, async (db) => {
    const fresh = await charactersCollection(db)
      .find(
        { _id: { $in: characters.map((c) => c._id) } },
        {
          projection: {
            countryId: 1,
            party: 1,
            "policies.economic": 1,
            "policies.social": 1,
            partyInfluence: 1,
            infamy: 1,
            "stats.energy": 1,
          },
        }
      )
      .toArray();
    await applyPartyInfluence(db, fresh, config, now, currentTurn);
  });
}

async function applyPartyInfluence(
  db: Db,
  characters: Character[],
  config: GameConfig | null,
  now: Date,
  currentTurn: number
): Promise<void> {
  /*
   * Defaults model a "use it or lose it" mechanic:
   *   decayRate 4%/turn → ~85 turns (~21 game months) half-life without activity
   *   baseRate 3/turn → a perfectly-aligned character gains 3 per turn before decay
   *   maxPenalty 4/turn → infamy can cancel the entire base gain (see INFAMY_REFERENCE)
   *   poolMultiplier 3 → action bonus pool = 3 × party member count per turn
   *   maxBonus 6/turn → highest-influence member caps at 6 bonus actions
   * All values are configurable via GameConfig and can be tuned live without a deploy.
   */
  const decayRate = config?.partyInfluenceDecayRate ?? 0.04;
  const baseRate = config?.partyInfluenceBaseRate ?? 3;
  const maxPenalty = config?.partyInfluenceMaxPenalty ?? 4;
  const poolMultiplier = Math.max(
    config?.partyInfluencePoolMultiplier ?? 0,
    DEFAULT_PARTY_INFLUENCE_POOL_MULTIPLIER
  );
  const maxBonus = Math.max(config?.partyInfluenceMaxBonus ?? 0, DEFAULT_PARTY_INFLUENCE_MAX_BONUS);

  // Load all parties; key by countryId:sequentialId per project convention
  const parties = await (await getPoliticalPartiesCollection(db)).find({}).toArray();
  const partyMap = new Map(parties.map((p) => [`${p.countryId}:${p.sequentialId}`, p]));

  // State-party leadership — chairs / vice chairs accumulate partyInfluence
  // (which feeds presidential primary standing). Build sets keyed by character id.
  const statePartyOrgs = await statePartyOrgCollection(db)
    .find(
      {
        $or: [{ chairId: { $ne: null } }, { viceChairId: { $ne: null } }],
      },
      { projection: { chairId: 1, viceChairId: 1 } }
    )
    .toArray();
  const stateChairIds = new Set<string>();
  const stateViceChairIds = new Set<string>();
  for (const spo of statePartyOrgs) {
    if (spo.chairId) stateChairIds.add(spo.chairId.toString());
    if (spo.viceChairId) stateViceChairIds.add(spo.viceChairId.toString());
  }

  // Caucus leadership — chairs / vice chairs of ACTIVE caucuses (disbandedAt: null)
  // accumulate partyInfluence the same way state-org leaders do. Same magnitude as
  // the state-org roles (chair +2, vice +1). Build sets keyed by character id.
  const caucuses = await caucusesCollection(db)
    .find(
      {
        disbandedAt: null,
        $or: [{ chairId: { $ne: null } }, { viceChairId: { $ne: null } }],
      },
      { projection: { chairId: 1, viceChairId: 1 } }
    )
    .toArray();
  const qualifiedCaucusIds = await loadBonusQualifiedCaucusIds(
    db,
    caucuses.map((c) => c._id)
  );
  const caucusChairIds = new Set<string>();
  const caucusViceChairIds = new Set<string>();
  for (const caucus of caucuses) {
    if (!qualifiedCaucusIds.has(String(caucus._id))) continue;
    if (caucus.chairId) caucusChairIds.add(caucus.chairId.toString());
    if (caucus.viceChairId) caucusViceChairIds.add(caucus.viceChairId.toString());
  }

  // Group characters by their party key
  const byParty = new Map<string, Character[]>();
  for (const char of characters) {
    const key = `${char.countryId}:${char.party}`;
    const group = byParty.get(key);
    if (group) {
      group.push(char);
    } else {
      byParty.set(key, [char]);
    }
  }

  const ops: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update:
        | { $set: Record<string, unknown>; $inc?: Record<string, number> }
        | Record<string, unknown>[];
    };
  }> = [];

  for (const [partyKey, members] of byParty) {
    const party = partyMap.get(partyKey);
    if (!party) continue; // independent/unknown party — skip

    // Compute closeness for each member (reused for both accumulation and bonus scaling)
    const memberData = members.map((char) => ({
      char,
      closeness: computeClosenessScalar(
        char.policies.economic,
        char.policies.social,
        party.economicPosition,
        party.socialPosition
      ),
    }));

    const totalInfluence = members.reduce((sum, c) => sum + (c.partyInfluence ?? 0), 0);
    const totalPool = poolMultiplier * members.length;

    for (const { char, closeness } of memberData) {
      const charIdStr = char._id.toString();
      const leadershipBonus = computeLeadershipBonus(char._id, party, {
        isStateChair: stateChairIds.has(charIdStr),
        isStateViceChair: stateViceChairIds.has(charIdStr),
        isCaucusChair: caucusChairIds.has(charIdStr),
        isCaucusViceChair: caucusViceChairIds.has(charIdStr),
      });
      const infamyPenalty = computeInfamyPenalty(char.infamy ?? 0, maxPenalty);
      const turnGain = computeTurnGain(closeness, leadershipBonus, infamyPenalty, baseRate);
      const newInfluence = computeNewInfluence(char.partyInfluence ?? 0, turnGain, decayRate);
      const bonusActions = computeBonusActions(
        char.partyInfluence ?? 0,
        totalInfluence,
        totalPool,
        closeness,
        maxBonus
      );

      if (bonusActions > 0) {
        // Cap at this character's Energy-scaled action cap (matches actionRefresh).
        const energyCap = energyActionLimits(char.stats?.energy ?? STAT_MIN).cap;
        const liveActions = { $ifNull: ["$actions", 0] };
        const newActions = { $min: [energyCap, { $add: [liveActions, bonusActions] }] };
        ops.push({
          updateOne: {
            filter: { _id: char._id },
            update: [
              {
                $set: {
                  partyInfluence: newInfluence,
                  updatedAt: now,
                  actions: newActions,
                  actionGrantLog: appendActionGrantLog({
                    turn: currentTurn,
                    source: "party",
                    granted: bonusActions,
                    before: liveActions,
                    after: newActions,
                    cap: energyCap,
                    at: now,
                  }),
                },
              },
            ],
          },
        });
      } else {
        ops.push({
          updateOne: {
            filter: { _id: char._id },
            update: { $set: { partyInfluence: newInfluence, updatedAt: now } },
          },
        });
      }
    }
  }

  if (ops.length > 0) {
    await charactersCollection(db).bulkWrite(ops as never);
  }
}
