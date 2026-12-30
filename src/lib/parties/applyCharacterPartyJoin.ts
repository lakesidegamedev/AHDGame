import { logger } from "@/lib/observability/logger";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { ApiError } from "@/lib/api/errors";
import { type Db } from "mongodb";
import {
  withdrawFromMismatchedPrimaries,
  cleanupPartyPositionsOnSwitch,
  transferIndependentCandidaciesToParty,
} from "@/lib/utils/electionCandidacy";
import { updatePartyPresence } from "@/lib/turn/partyOrg/presence";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { CountryId } from "@/lib/constants/countries";
import { prunePurgeRejoinBlocks } from "@/lib/parties/antiAbuseGuards";
import { isPermanentlyBannedFromParty } from "@/lib/parties/rules/memberExpulsion";
import { computePartySwitchBacklash } from "@/lib/parties/rules/partySwitchBacklash";
import { emitPartyMembershipEvent, buildPartyEventSnapshots } from "@/lib/parties/membershipEvents";
import { withPartyTerritoryMutation } from "./territoryMutation";
import { canCharacterJoinParty } from "./partyFrontier";
import { PartyTerritoryError } from "./relocationTerritory";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";

export interface ApplyCharacterPartyJoinArgs {
  db: Db;
  /** The character being moved into `party` (fetched BEFORE this call). */
  character: Character;
  party: PoliticalParty;
  countryId: CountryId;
  currentTurn: number;
  now: Date;
  /**
   * Auto-promote the joiner to chair when a default party's chair seat is
   * vacant (the "first joiner becomes chair" rule). Pass the resolved gameConfig
   * toggle for a self-join; pass `false` for a leader-approved accept, where a
   * seated/acting leader already exists.
   */
  autoChairWhenVacant: boolean;
  /** Who performed the move — the joiner themselves ("self") or an approving leader ("chair"). */
  actor: Pick<Character, "_id" | "name">;
  actorRole: "self" | "chair";
  /**
   * When true, this move spent the character's one free party move (granted
   * during the post-reset setup window because the normal 24h switch cooldown
   * would otherwise have blocked it). Stamps `freePartyMoveUsedAt` so a second
   * in-window switch falls back to the cooldown. See the join route.
   */
  consumeFreePartyMove?: boolean;
  /** Preserve the explicit staff geography override of the caller. */
  skipGeographyCheck?: boolean;
  /** Preserve the explicit staff ban override of the caller. */
  skipBanCheck?: boolean;
}

/**
 * Applies a character's membership move into `party`, running the full set of
 * side effects: reset party influence, re-point elected-official rows, reconcile
 * live candidacies, clean up old-party positions, adjust roster counts, refresh
 * presence, optionally auto-promote to a vacant chair, and emit the
 * party-membership event.
 *
 * Shared by the immediate "open" join path (`join/route.ts`) and the
 * leader-approved "approval" accept path (`join-requests/route.ts`, suggestion
 * ) so both stay in exact lockstep. Callers must have already run the
 * country / already-member / switch-cooldown / purge-block guards — this
 * function only performs the mutations.
 */
async function applyCharacterPartyJoinInTransaction(
  args: ApplyCharacterPartyJoinArgs
): Promise<{ becameChair: boolean }> {
  const {
    db,
    character,
    party,
    countryId,
    currentTurn,
    now,
    autoChairWhenVacant,
    actor,
    actorRole,
    consumeFreePartyMove,
  } = args;
  return withPartyTerritoryMutation(
    db,
    [
      { countryId: character.countryId ?? countryId, partyId: character.party },
      { countryId, partyId: String(party.sequentialId) },
    ],
    async () => {
      if (
        !args.skipBanCheck &&
        isPermanentlyBannedFromParty(party.expelledMembers, character._id)
      ) {
        throw new ApiError(
          403,
          `You were expelled from ${party.name} and are banned from rejoining unless party leadership or the committee lifts the ban.`
        );
      }
      if (!args.skipGeographyCheck) {
        const eligibility = await canCharacterJoinParty(db, character, party, countryId);
        if (!eligibility.ok) throw new PartyTerritoryError(eligibility.error);
      }
      const partyIdStr = String(party.sequentialId);
      const oldParty = character.party;
      let oldPartyPos: { economicPosition: number; socialPosition: number } | null = null;
      if (
        oldParty &&
        oldParty !== "independent" &&
        !consumeFreePartyMove &&
        !args.skipGeographyCheck
      ) {
        const oldSeq = Number.parseInt(oldParty, 10);
        if (Number.isInteger(oldSeq) && String(oldSeq) === oldParty) {
          const oldDoc = await politicalPartiesCollection(db).findOne(
            { countryId: character.countryId ?? countryId, sequentialId: oldSeq },
            { projection: { economicPosition: 1, socialPosition: 1 } }
          );
          if (oldDoc) {
            oldPartyPos = {
              economicPosition: oldDoc.economicPosition,
              socialPosition: oldDoc.socialPosition,
            };
          }
        }
      }
      const backlash = computePartySwitchBacklash({
        oldPartyId: oldParty,
        newPartyId: partyIdStr,
        oldPartyPos,
        newPartyPos: {
          economicPosition: party.economicPosition,
          socialPosition: party.socialPosition,
        },
        holdsOffice: character.currentOffice != null,
        consumeFreePartyMove,
        isStaffOverride: args.skipGeographyCheck,
      });
      const hasBacklash =
        backlash.favorabilityDelta !== 0 ||
        backlash.infamyDelta !== 0 ||
        backlash.politicalInfluenceDelta !== 0;
      const nextFavorability = Math.max(
        0,
        Math.min(100, (character.favorability ?? 50) + backlash.favorabilityDelta)
      );
      const nextInfamy = Math.max(0, Math.min(100, (character.infamy ?? 0) + backlash.infamyDelta));
      const nextPoliticalInfluence = Math.max(
        0,
        (character.politicalInfluence ?? 0) + backlash.politicalInfluenceDelta
      );

      // Update character's party and reset party influence.
      // `partyJoinedAt` is the third anchor of the 24-hour new-character
      // cooldown on leadership/committee actions (see newCharacterCooldown.ts).
      await charactersCollection(db).updateOne(
        { _id: character._id },
        {
          $set: {
            party: partyIdStr,
            partyInfluence: 0,
            partyJoinedAt: now,
            partyJoinedTurn: currentTurn,
            lastPartySwitchAt: now,
            updatedAt: now,
            purgeRejoinBlocks: prunePurgeRejoinBlocks(
              character.purgeRejoinBlocks,
              currentTurn
            ).filter((b) => !(b.partyId === partyIdStr && b.countryId === countryId)),
            ...(hasBacklash
              ? {
                  favorability: nextFavorability,
                  infamy: nextInfamy,
                  politicalInfluence: nextPoliticalInfluence,
                }
              : {}),
            ...(consumeFreePartyMove ? { freePartyMoveUsedAt: now } : {}),
          },
          // The leadership tenure exemption is scoped to the party a character
          // founded. Joining any party clears it, so a founder who wanders off and
          // later returns serves the full tenure again (leadershipTenure.ts).
          $unset: { foundedPartyId: "" },
        }
      );

      // Withdraw any pending join requests this character left on other parties
      // in the country. Filing a request records intent at that moment; once the
      // character has joined a party, those requests are stale and must not stay
      // in another party's queue waiting to be accepted.
      await politicalPartiesCollection(db).updateMany(
        {
          countryId: character.countryId ?? countryId,
          sequentialId: { $ne: party.sequentialId },
          "pendingJoinRequests.characterId": character._id,
        },
        {
          $pull: { pendingJoinRequests: { characterId: character._id } },
          $set: { updatedAt: now },
        }
      );

      // Update any ElectedOfficial records for this character to reflect the new party
      // This ensures Congress/Parliament and state legislature displays show the correct party
      await electedOfficialsCollection<Document>(db).updateMany(
        { characterId: character._id },
        { $set: { party: partyIdStr, updatedAt: now } }
      );

      if (!oldParty || oldParty === "independent") {
        const { transferredCount } = await transferIndependentCandidaciesToParty(
          db,
          character._id,
          partyIdStr,
          now
        );
        if (transferredCount > 0) {
          logger.info(
            "Party Join",
            `${character.name} transferred ${transferredCount} active candidacy(ies) to party ${partyIdStr}`
          );
        }
      } else {
        // A party-to-party switch still invalidates candidacies filed under the
        // former party. Only Independent joiners carry their races forward.
        const { withdrawnCount } = await withdrawFromMismatchedPrimaries(
          character._id,
          partyIdStr,
          db
        );
        if (withdrawnCount > 0) {
          logger.info(
            "Party Join",
            `${character.name} withdrew from ${withdrawnCount} primary(ies) due to party switch`
          );
        }
      }

      // Clean up old party positions and candidacies
      if (oldParty && oldParty !== "independent") {
        const cleanup = await cleanupPartyPositionsOnSwitch(
          character._id,
          oldParty,
          partyIdStr,
          countryId,
          db
        );
        if (cleanup.clearedNationalLeadership.length > 0) {
          logger.info(
            "Party Join",
            `${character.name} vacated national party positions: ${cleanup.clearedNationalLeadership.join(", ")}`
          );
        }
        if (cleanup.clearedStateLeadership.length > 0) {
          logger.info(
            "Party Join",
            `${character.name} vacated state party positions: ${cleanup.clearedStateLeadership.join("; ")}`
          );
        }
        if (cleanup.withdrawnStateElections > 0) {
          logger.info(
            "Party Join",
            `${character.name} withdrew from ${cleanup.withdrawnStateElections} state party election(s)`
          );
        }
        if (cleanup.withdrawnNationalElections > 0) {
          logger.info(
            "Party Join",
            `${character.name} withdrew from ${cleanup.withdrawnNationalElections} national party election(s)`
          );
        }
        if (cleanup.removedFromCommittee) {
          logger.info("Party Join", `${character.name} removed from national committee`);
        }
        if (cleanup.withdrawnCommitteeElections > 0) {
          logger.info(
            "Party Join",
            `${character.name} withdrew from ${cleanup.withdrawnCommitteeElections} national committee election(s)`
          );
        }
        if (cleanup.withdrawnEndorsements > 0) {
          logger.info(
            "Party Join",
            `${character.name} withdrew ${cleanup.withdrawnEndorsements} player endorsement(s) due to party switch`
          );
        }

        // Caucuses are scoped to a single (countryId, partyId). Switching parties
        // without going independent must drop old-party caucus membership the same
        // way leave does — otherwise factionId/membership linger and block founding
        // or joining a caucus in the new party.
        const caucusCleanup = await cleanupCaucusParticipationForCharacters(db, [character._id], {
          removeMembership: true,
          membershipStatus: "left",
          now,
        });
        if (caucusCleanup.membershipsClosed > 0) {
          logger.info(
            "Party Join",
            `${character.name} left ${caucusCleanup.membershipsClosed} caucus(es) from former party`
          );
        }
      }

      // Decrement old party member count (if not independent)
      // We just verified the character's country matches the new party's country
      // via isSameCountry upstream, so countryId (URL/new-party country) == old-party country.
      if (oldParty && oldParty !== "independent") {
        await politicalPartiesCollection(db).updateOne(
          { sequentialId: parseInt(oldParty, 10), countryId },
          { $inc: { memberCount: -1 } }
        );
      }

      // Vacant national chair: optionally auto-assign to joiner (gameConfig
      // toggle; default on). Never fires while a chair election is running —
      // the seat is election-backed and the ballot, not join order, decides it.
      // The lookup only runs when the cheap conditions already hold.
      let becameChair = autoChairWhenVacant && party.isDefault === true && party.chairId === null;
      if (becameChair) {
        const activeChairElection = await nationalPartyElectionsCollection<Document>(db).findOne(
          { partyId: partyIdStr, countryId, position: "chair", status: "voting" },
          { projection: { _id: 1 } }
        );
        if (activeChairElection) becameChair = false;
      }

      // Update party: increment member count and set chair if vacant
      const partyUpdate: Record<string, unknown> = {};
      if (becameChair) {
        partyUpdate.chairId = character._id;
        partyUpdate.updatedAt = now;
      }

      await politicalPartiesCollection(db).updateOne(
        { _id: party._id },
        {
          $inc: { memberCount: 1 },
          ...(becameChair ? { $set: partyUpdate } : {}),
        }
      );

      // If auto-promoted to chair, sync any coalition this party leads
      if (becameChair) {
        await coalitionsCollection<Document>(db).updateMany(
          { chairPartyId: party._id },
          { $set: { chairCharacterId: character._id, updatedAt: now } }
        );
      }

      // Update presence for old and new parties
      if (oldParty && oldParty !== "independent") {
        await updatePartyPresence(db, character.homeState, oldParty);
      }
      await updatePartyPresence(db, character.homeState, partyIdStr);

      // Resolve prior party doc (if any) for the snapshot fields.
      let oldPartyDoc: PoliticalParty | null = null;
      if (oldParty && oldParty !== "independent") {
        const oldSeq = parseInt(oldParty, 10);
        if (!isNaN(oldSeq)) {
          oldPartyDoc = await politicalPartiesCollection(db).findOne(
            { sequentialId: oldSeq, countryId },
            { projection: { sequentialId: 1, name: 1, countryId: 1 } }
          );
        }
      }

      const event = await emitPartyMembershipEvent({
        db,
        countryId,
        character,
        oldPartyId: oldParty ?? null,
        newPartyId: partyIdStr,
        reason: "join",
        actor,
        actorRole,
        now,
        metadata: { becameChair },
        snapshots: buildPartyEventSnapshots({
          character,
          oldParty: oldPartyDoc,
          newParty: party,
          newIsIndependent: false,
        }),
      });

      if (!event) throw new Error("Party membership event could not be published");
      if (becameChair)
        await afterCommit(db, async () => {
          try {
            const { awardAchievement } = await import("@/lib/achievements");
            await awardAchievement(character.userId, "party_leader", character._id);
          } catch (e) {
            logger.error("party-join", "Achievement check failed", e);
          }
        });

      return { becameChair };
    },
    character
  );
}

/** Membership, roster and election reconciliation must share one commit. */
export async function applyCharacterPartyJoin(
  args: ApplyCharacterPartyJoinArgs
): Promise<{ becameChair: boolean }> {
  return withSessionDb(args.db, async (db) => {
    const refusal = await fenceEconomicTurn(db);
    if (refusal) throw new ApiError(refusal.status, refusal.error);
    if (args.currentTurn !== (await getCurrentTurn(db)))
      throw new ApiError(409, "The game advanced. Refresh and try again.");
    const character = await charactersCollection(db).findOne({ _id: args.character._id });
    const party = await politicalPartiesCollection(db).findOne({
      _id: args.party._id,
      countryId: args.countryId,
    });
    if (!character || !party)
      throw new ApiError(409, "Character or party changed. Refresh and try again.");
    if (character.party === String(party.sequentialId))
      return { becameChair: party.chairId?.toString() === character._id.toString() };
    if (
      character.party !== args.character.party ||
      character.homeState !== args.character.homeState ||
      character.countryId !== args.character.countryId
    )
      throw new ApiError(409, "Party or residence changed. Refresh and try again.");
    return applyCharacterPartyJoinInTransaction({ ...args, db, character, party });
  });
}
