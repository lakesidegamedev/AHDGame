/**
 * Forces a banned account's character(s) out of their political party — same core
 * effects as `POST .../parties/[id]/leave`, but without auth and invoked from ban
 * handlers so party rosters and `memberCount` stay consistent (banned accounts are
 * not supposed to remain listed as members).
 */

import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { CongressLeader } from "@/lib/db/types/leadership";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyCharter } from "@/lib/db/types/partyCharter";
import { vacateAllLeadershipRoles } from "@/lib/congress/leadership/reconcilePartyEligibility";
import {
  withdrawFromMismatchedPrimaries,
  cleanupPartyPositionsOnSwitch,
} from "@/lib/utils/electionCandidacy";
import { updatePartyPresence } from "@/lib/turn/partyOrg/presence";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";
import { logger } from "@/lib/observability/logger";

export interface StripPartyMembershipResult {
  charactersUpdated: number;
}

/**
 * Empty any congressional leadership chairs these characters hold and open a
 * race for each. Failing to open the race must never fail the ban, so this
 * swallows and logs: the worst case is a chair that needs an admin to restart
 * an election, against a banned account that has already lost the office.
 */
async function vacateCongressionalLeadershipForCharacters(
  db: Db,
  characters: Character[],
  now: Date
): Promise<void> {
  if (characters.length === 0) return;
  try {
    const held = await congressLeadersCollection(db)
      .find({ characterId: { $in: characters.map((c) => c._id) } })
      .toArray();
    if (held.length === 0) return;
    await vacateAllLeadershipRoles(
      db,
      held.flatMap((doc) =>
        doc.characterId
          ? [
              {
                leaderRole: doc.role,
                holderId: doc.characterId,
                formerHolderName: doc.characterName,
              },
            ]
          : []
      ),
      now
    );
  } catch (err) {
    logger.warn("stripPartyMembershipForBannedUser", "congress_leadership_vacate_failed", {
      operation: "strip_party_membership_for_banned_user",
      details: err instanceof Error ? err.message : "Unknown error",
      error: err,
    });
  }
}

export async function stripPartyMembershipForBannedUser(
  db: Db,
  userId: ObjectId
): Promise<StripPartyMembershipResult> {
  const characters = await charactersCollection(db).find({ userId }).toArray();

  let charactersUpdated = 0;
  const now = new Date();

  // Congressional leadership is held on a seat, not a party, so the party strip
  // below cannot reach it: `cleanupPartyPositionsOnSwitch` only gives up the
  // offices a switch actually disqualifies the holder from, and an `any-seated`
  // office such as the Speaker is not one of them. A ban is a removal, not a
  // switch, so it empties them outright — and unlike the switch it applies to
  // every character, including the already-independent ones the loop skips.
  await vacateCongressionalLeadershipForCharacters(db, characters, now);
  const partyCharacterIds = characters
    .filter((char) => !!char.party && char.party !== "independent")
    .map((char) => char._id);

  if (partyCharacterIds.length > 0) {
    await cleanupCaucusParticipationForCharacters(db, partyCharacterIds, {
      removeMembership: true,
      membershipStatus: "removed",
      now,
    });
  }

  for (const char of characters) {
    const oldParty = char.party;
    if (!oldParty || oldParty === "independent") continue;

    const countryId = char.countryId ?? "US";

    await charactersCollection(db).updateOne(
      { _id: char._id },
      {
        $set: {
          party: "independent",
          partyInfluence: 0,
          updatedAt: now,
        },
        // Clears the founder marker with the tenure anchors (leadershipTenure.ts).
        $unset: { partyJoinedAt: "", partyJoinedTurn: "", foundedPartyId: "" },
      }
    );

    await electedOfficialsCollection<Document>(db).updateMany(
      { characterId: char._id },
      { $set: { party: "independent", updatedAt: now } }
    );

    await withdrawFromMismatchedPrimaries(char._id, "independent");
    await cleanupPartyPositionsOnSwitch(char._id, oldParty, "independent", countryId);

    const politicalParty = await findPartyBySequentialId(db, oldParty, countryId);

    if (politicalParty) {
      await politicalPartiesCollection(db).updateOne(
        { _id: politicalParty._id },
        {
          $inc: { memberCount: -1 },
          $set: { updatedAt: now },
        }
      );

      const isChair = politicalParty.chairId?.toString() === char._id.toString();
      if (isChair) {
        await coalitionsCollection<Document>(db).updateMany(
          { chairPartyId: politicalParty._id },
          { $set: { chairCharacterId: null, updatedAt: now } }
        );
      }
    }

    await updatePartyPresence(db, char.homeState, oldParty);
    charactersUpdated += 1;
  }

  // Phase 6 ban cascade — auto-reject any in-flight charter signatures
  // bound to the banned user's characters and transition the affected
  // charters to `founder-replacement` so other founders aren't held
  // hostage by a banned account until natural expiry (D3: "a founder is
  // voided / banned" should open the replacement window).
  //
  // Founder identity is `characterId`, so we look up every character
  // owned by the banned user and cascade through each one. A single user
  // may have multiple character slots on the same charter (multi-persona
  // play), so we update per-character and the per-charter status flip
  // is idempotent ($set status="founder-replacement" runs once and any
  // re-runs are no-ops on already-replaced charters).
  const bannedCharacterIds = characters.map((c) => c._id);
  if (bannedCharacterIds.length > 0) {
    const computeCharterDeadline = (await import("@/lib/charters/charterDeadlines"))
      .computeCharterDeadline;
    const replacementDeadline = computeCharterDeadline(now);
    for (const characterId of bannedCharacterIds) {
      await partyChartersCollection(db).updateMany(
        {
          status: "pending-signatures",
          "signatures.characterId": characterId,
        },
        {
          $set: {
            "signatures.$.rejectedAt": now,
            "signatures.$.rejectionReason": "Founder account banned",
            status: "founder-replacement",
            founderReplacementDeadline: replacementDeadline,
            updatedAt: now,
          },
        }
      );
    }
  }

  return { charactersUpdated };
}
