import type { Db, Document, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { PartyExpelledMember, PoliticalParty } from "@/lib/db/types/party";
import { afterCommit } from "@/lib/db/sessionDb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import {
  withdrawFromMismatchedPrimaries,
  cleanupPartyPositionsOnSwitch,
} from "@/lib/utils/electionCandidacy";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { updatePartyPresence } from "@/lib/turn/partyOrg/presence";
import { createNotification } from "@/lib/notifications";
import { emitPartyMembershipEvent, buildPartyEventSnapshots } from "@/lib/parties/membershipEvents";
import { prunePurgeRejoinBlocks } from "@/lib/parties/antiAbuseGuards";
import { recordAudit } from "@/lib/audit/recordAudit";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import {
  canExpelMember,
  findExpelledMemberEntry,
  normalizeExpulsionReason,
  type ExpelEligibilityCode,
} from "@/lib/parties/rules/memberExpulsion";

type ExpulsionTarget = Pick<
  Character,
  | "_id"
  | "userId"
  | "name"
  | "party"
  | "countryId"
  | "homeState"
  | "partyInfluence"
  | "purgeRejoinBlocks"
>;

interface ExecuteExpulsionArgs {
  db: Db;
  party: PoliticalParty;
  target: ExpulsionTarget;
  method: "purge" | "committee";
  actor?: Pick<Character, "_id" | "name"> | null;
  currentTurn: number;
  now: Date;
  reason?: string;
  proposalId?: ObjectId;
  /** Additional fields to `$set` atomically on `politicalParties` (e.g. `lastPurgeAtTurn`, `purgeCount`). */
  extraPartySet?: Record<string, unknown>;
  /** Extra metadata merged onto the membership event and audit row. */
  extraEventMeta?: Record<string, unknown>;
}

type ExecuteExpulsionResult =
  | { ok: true; entry: PartyExpelledMember }
  | { ok: false; code: ExpelEligibilityCode; error: string };

/**
 * Expels a regular member from a party and places a permanent rejoin ban until
 * revoked by party leadership or a National Committee vote.
 *
 * Shared by Chair instant purge and committee expulsion proposal resolution so
 * both paths run identical membership, candidacy, caucus, presence, and ban
 * updates. Callers must hold `withPartyTerritoryMutation` on the party.
 */
export async function executePartyMemberExpulsion(
  args: ExecuteExpulsionArgs
): Promise<ExecuteExpulsionResult> {
  const { db, party, target, method, actor, currentTurn, now, proposalId } = args;
  const countryId = party.countryId ?? "US";
  const partyIdStr = String(party.sequentialId);

  const eligibility = canExpelMember({
    partyId: partyIdStr,
    partyCountryId: countryId,
    chairId: party.chairId?.toString() ?? null,
    viceChairId: party.viceChairId?.toString() ?? null,
    treasurerId: party.treasurerId?.toString() ?? null,
    committeeIds: (party.committeeIds ?? []).map((id) => id.toString()),
    targetId: target._id.toString(),
    targetPartyId: target.party,
    targetCountryId: target.countryId,
    actorId: method === "purge" ? (actor?._id.toString() ?? null) : null,
  });
  if (!eligibility.ok) {
    return eligibility;
  }

  const normalizedReason = normalizeExpulsionReason(args.reason);
  const entry: PartyExpelledMember = {
    characterId: target._id,
    characterName: target.name,
    expelledAtTurn: currentTurn,
    expelledAt: now,
    method,
    expelledByCharacterId: actor?._id ?? null,
    ...(normalizedReason ? { reason: normalizedReason } : {}),
  };

  // Deduplicate by characterId inside the party territory lock so re-expulsion
  // refreshes the latest record cleanly without duplicate entries.
  const nextExpelledMembers: PartyExpelledMember[] = [
    ...(party.expelledMembers ?? []).filter((existing) => !existing.characterId.equals(target._id)),
    entry,
  ];

  // Expulsion is involuntary: clear tenure anchors and lastPartySwitchAt so the
  // player can join any other party immediately without a switch cooldown.
  const remainingLegacyBlocks = prunePurgeRejoinBlocks(
    target.purgeRejoinBlocks,
    currentTurn
  ).filter((block) => !(block.partyId === partyIdStr && block.countryId === countryId));
  await charactersCollection(db).updateOne(
    { _id: target._id },
    {
      $set: {
        party: "independent",
        partyInfluence: 0,
        purgeRejoinBlocks: remainingLegacyBlocks,
        updatedAt: now,
      },
      $unset: {
        partyJoinedAt: "",
        lastPartySwitchAt: "",
        partyJoinedTurn: "",
        foundedPartyId: "",
      },
    }
  );

  await electedOfficialsCollection<Document>(db).updateMany(
    { characterId: target._id },
    { $set: { party: "independent", updatedAt: now } }
  );

  await politicalPartiesCollection(db).updateOne(
    { _id: party._id },
    {
      $inc: { memberCount: -1 },
      $set: {
        expelledMembers: nextExpelledMembers,
        updatedAt: now,
        ...(args.extraPartySet ?? {}),
      },
      $pull: {
        campaignerIds: target._id,
        pendingJoinRequests: { characterId: target._id },
      } as Record<string, unknown>,
    }
  );

  await withdrawFromMismatchedPrimaries(target._id, "independent", db);
  await cleanupPartyPositionsOnSwitch(target._id, partyIdStr, "independent", countryId, db);
  await cleanupCaucusParticipationForCharacters(db, [target._id], {
    removeMembership: true,
    membershipStatus: "removed",
    now,
  });
  await updatePartyPresence(db, target.homeState, partyIdStr);

  await emitPartyMembershipEvent({
    db,
    countryId,
    character: target,
    oldPartyId: partyIdStr,
    newPartyId: "independent",
    reason: "purge",
    actor: actor ?? null,
    actorRole: method === "committee" ? "committee" : "chair",
    turn: currentTurn,
    now,
    metadata: {
      method,
      ...(normalizedReason ? { reason: normalizedReason } : {}),
      ...(proposalId ? { proposalId: proposalId.toString() } : {}),
      ...(args.extraEventMeta ?? {}),
    },
    snapshots: buildPartyEventSnapshots({
      character: target,
      oldParty: party,
      newParty: null,
      newIsIndependent: true,
    }),
  });

  const actorPhrase =
    method === "committee"
      ? `The ${getPartyRoleLabel(countryId, "committee")} voted to expel you from ${party.name}.`
      : `${actor?.name ?? "Party leadership"} expelled you from ${party.name}.`;
  const reasonPhrase = normalizedReason ? ` Reason: ${normalizedReason}` : "";
  const banPhrase = " You cannot rejoin unless party leadership or the committee lifts this ban.";

  await afterCommit(db, () =>
    createNotification({
      userId: target.userId,
      type: "party_kicked",
      title: "Expelled from party",
      message: `${actorPhrase}${reasonPhrase}${banPhrase}`,
      metadata: {
        partyId: partyIdStr,
        partyName: party.name,
        countryId,
        method,
        ...(proposalId ? { proposalId: proposalId.toString() } : {}),
      },
    })
  );

  return { ok: true, entry };
}

interface RevokePartyBanArgs {
  db: Db;
  party: PoliticalParty;
  targetCharacterId: ObjectId;
  method: "chair" | "committee";
  actor?: Pick<Character, "_id" | "name"> | null;
  currentTurn: number;
  now: Date;
  proposalId?: ObjectId;
}

interface RevokePartyBanResult {
  removed: boolean;
  entry?: PartyExpelledMember;
}

/**
 * Lifts a character's permanent expulsion ban from `party`, clears any legacy
 * per-party purge rejoin block on the character, and notifies them.
 */
export async function revokePartyMemberBan(
  args: RevokePartyBanArgs
): Promise<RevokePartyBanResult> {
  const { db, party, targetCharacterId, method, actor, currentTurn, now, proposalId } = args;
  const entry = findExpelledMemberEntry(party.expelledMembers, targetCharacterId);
  if (!entry) {
    return { removed: false };
  }

  const update = await politicalPartiesCollection(db).updateOne(
    { _id: party._id, "expelledMembers.characterId": targetCharacterId } as Record<string, unknown>,
    {
      $pull: { expelledMembers: { characterId: targetCharacterId } } as Record<string, unknown>,
      $set: { updatedAt: now },
    }
  );
  if (update.modifiedCount === 0) {
    return { removed: false };
  }

  const partyIdStr = String(party.sequentialId);
  const countryId = party.countryId ?? "US";

  // Also remove any legacy timed purge block for this party so the unban takes
  // effect immediately.
  const target = await charactersCollection(db).findOne(
    { _id: targetCharacterId },
    { projection: { _id: 1, userId: 1, name: 1 } }
  );
  if (target) {
    await charactersCollection(db).updateOne(
      { _id: targetCharacterId },
      {
        $pull: {
          purgeRejoinBlocks: { partyId: partyIdStr, countryId },
        } as Record<string, unknown>,
        $set: { updatedAt: now },
      }
    );
  }

  const unbannedName = target?.name ?? entry.characterName;
  const committeeLabel = getPartyRoleLabel(countryId, "committee");

  await afterCommit(db, async () => {
    if (target?.userId) {
      await createNotification({
        userId: target.userId,
        type: "party_unbanned",
        title: `Party ban lifted: ${party.name}`,
        message:
          method === "committee"
            ? `The ${committeeLabel} lifted your expulsion ban from ${party.name}. You may now rejoin if eligible.`
            : `${actor?.name ?? "Party leadership"} lifted your expulsion ban from ${party.name}. You may now rejoin if eligible.`,
        metadata: {
          partyId: partyIdStr,
          partyName: party.name,
          countryId,
          method,
          ...(proposalId ? { proposalId: proposalId.toString() } : {}),
        },
      });
    }
    recordAudit({
      source: "api",
      action: "party.unban",
      category: "party",
      turn: currentTurn,
      actor: actor ? { kind: "player", characterId: actor._id, name: actor.name } : undefined,
      subject: { type: "character", id: targetCharacterId, name: unbannedName },
      counterparty: { type: "party", id: partyIdStr, name: party.name },
      outcome: "ok",
      meta: {
        method,
        ...(proposalId ? { proposalId: proposalId.toString() } : {}),
      },
    });
  });

  return { removed: true, entry };
}

interface ExpelVoteOpenedNoticeArgs {
  db: Db;
  party: Pick<PoliticalParty, "_id" | "sequentialId" | "name" | "countryId">;
  proposalId: ObjectId;
  targetCharacterId: ObjectId;
  yesNeeded: number;
  eligibleVoters: number;
  expiresAtTurn: number;
  reason?: string;
}

/** Tells a member when a National Committee expulsion vote opens against them. */
export async function notifyExpelVoteOpened(args: ExpelVoteOpenedNoticeArgs): Promise<void> {
  const { db, party, proposalId, targetCharacterId, yesNeeded, eligibleVoters, expiresAtTurn } =
    args;
  const target = await charactersCollection(db).findOne(
    { _id: targetCharacterId },
    { projection: { _id: 1, userId: 1 } }
  );
  if (!target?.userId) return;

  const committeeLabel = getPartyRoleLabel(party.countryId, "committee");
  const normalizedReason = normalizeExpulsionReason(args.reason);
  const reasonSuffix = normalizedReason ? ` Reason: ${normalizedReason}` : "";

  await createNotification({
    userId: target.userId,
    type: "party_expel_vote_opened",
    title: `Expulsion vote opened in ${party.name}`,
    message: `A ${committeeLabel} vote has been opened to expel you from ${party.name}. Passing requires ${yesNeeded} of ${eligibleVoters} votes before turn ${expiresAtTurn}.${reasonSuffix}`,
    metadata: {
      partyId: String(party.sequentialId),
      partyName: party.name,
      countryId: party.countryId,
      proposalId: proposalId.toString(),
      recipientCharacterId: targetCharacterId.toString(),
    },
  });
}
