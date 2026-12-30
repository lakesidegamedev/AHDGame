/**
 * NPC Standing Committee Chairman election opener — mirrors the US Speaker
 * auto-open and the DE Bundestagspräsident opener
 * (src/lib/congress/bundestagspraesident/openElection.ts).
 *
 * Called from the CN NPC general-election resolution path once seats are
 * reconciled. The 24-hour ballot opens among seated NPC delegates; the
 * incumbent Chairman is auto-nominated when they still hold a seat and remain
 * eligible under the role's policy.
 */
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import { getPartyMap } from "@/lib/db/partyMap";
import { getGameTime } from "@/lib/time/gameTime";
import { isLeadershipElectionClosed } from "@/lib/congress/leadershipElections";
import { getNpcComposition } from "@/lib/congress/npcComposition";
import {
  buildChamberLeadershipContext,
  isPartyEligible,
  POLICY_BY_ROLE,
} from "@/lib/congress/leadership/rolePolicy";
import type {
  NpcscChairElection,
  NpcscChairNomination,
  CongressLeader,
} from "@/lib/db/types/leadership";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { npcscChairNominationsCollection } from "@/lib/db/repositories/npcscChairNominations";
import { npcscChairElectionsCollection } from "@/lib/db/repositories/npcscChairElections";
import { logger } from "@/lib/observability/logger";

const ELECTION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours — parity with US Speaker

/**
 * Open a fresh 24-hour NPC Standing Committee Chairman election. Idempotent:
 * if an active election is already in progress (status === "voting" and not yet
 * expired), this is a no-op so it can be called multiple times during the
 * post-resolution flow without double-opening.
 */
export async function triggerNpcscChairElectionAfterReconcile(db: Db, now: Date): Promise<void> {
  const existing = await npcscChairElectionsCollection(db).findOne({ _id: "current" });
  const currentTurn = (await getGameTime()).currentTurn;
  if (existing?.status === "voting" && !isLeadershipElectionClosed(existing, currentTurn, now)) {
    return; // already running — leave it
  }

  // Clear any stale nominations from a prior cycle.
  await npcscChairNominationsCollection(db).updateMany(
    { status: { $in: ["open", "voting"] } },
    { $set: { status: "failed", updatedAt: now } }
  );

  const endsAt = new Date(now.getTime() + ELECTION_DURATION_MS);
  const endsOnTurn = currentTurn + ELECTION_DURATION_MS / 3_600_000;
  await npcscChairElectionsCollection(db).updateOne(
    { _id: "current" },
    {
      $set: {
        _id: "current",
        status: "voting",
        startedAt: now,
        endsAt,
        endsOnTurn,
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  // Auto-nominate the incumbent if they still hold an NPC seat and remain
  // eligible under the chair_npcsc policy.
  const partyMap = await getPartyMap(db, "CN");
  const npc = await getNpcComposition(db, partyMap);
  const policy = POLICY_BY_ROLE.chair_npcsc;
  const chamberCtx = buildChamberLeadershipContext({
    composition: npc.composition,
    majorityParty: npc.majorityParty,
    majorityBloc: npc.majorityBloc,
  });

  const incumbent = await congressLeadersCollection(db).findOne({ role: "chair_npcsc" });

  if (incumbent?.characterId) {
    const hasSeat = await electedOfficialsCollection(db).findOne({
      officeType: "npcDelegate",
      characterId: incumbent.characterId,
      countryId: "CN",
    });
    if (hasSeat) {
      const char = await charactersCollection(db).findOne(
        { _id: incumbent.characterId },
        { projection: { party: 1, homeState: 1, name: 1 } }
      );
      const incumbentParty = char?.party ?? incumbent.party ?? null;
      if (incumbentParty && isPartyEligible(policy, incumbentParty, chamberCtx)) {
        await npcscChairNominationsCollection(db).insertOne({
          _id: new ObjectId(),
          nomineeId: incumbent.characterId,
          nomineeName: incumbent.characterName,
          nomineeParty: incumbentParty,
          nomineeCountryId: "CN",
          nomineeState: char?.homeState ?? hasSeat.state ?? undefined,
          nominatedById: incumbent.characterId,
          nominatedByName: "Incumbent",
          status: "voting",
          votesFor: 0,
          votesAgainst: 0,
          votes: {},
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  logger.info(
    "Turn",
    `NPC Standing Committee Chairman election opened after reconciliation (ends ${endsAt.toISOString()})`
  );
}
