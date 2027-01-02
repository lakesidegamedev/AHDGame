import { recordIdeologyShift } from "@/lib/parties/rules/ideologyReaction";
import { isUkLeadershipDurationCountry } from "@/lib/countries/uk/rules/leadershipDuration";
import { loadBannedCharacterIds } from "@/lib/parties/bannedOfficers";
import { hasActiveInterimChair, isEligibleInterimChair } from "@/lib/parties/interimChair";
import { withPartyTerritoryMutation } from "@/lib/parties/territoryMutation";
import { logger } from "@/lib/observability/logger";
import { afterCommit, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
import { mergePartyInto } from "@/lib/parties/mergeParty";
export { mergePartyInto } from "@/lib/parties/mergeParty";
export type { MergePartyOptions } from "@/lib/parties/mergeParty";
import type { Db, Document, ObjectId } from "mongodb";
import type {
  CommitteeProposal,
  CommitteeProposalVote,
  PositionShiftAxis,
} from "@/lib/db/types/committeeProposal";
import type { PoliticalParty } from "@/lib/db/types/party";
import { MAX_NATIONAL_CAMPAIGNERS } from "./access";
import { canRenameParty } from "./rules/defaultIdentity";
import { holdUntilMinimumOpen, PROPOSAL_MIN_OPEN_MS } from "./rules/proposalOpenWindow";
import { countEligibleVotes } from "./rules/eligibleVoteCount";
import { notifyRemovedByCommittee } from "./officeRemovalNotifications";
import { executePartyMemberExpulsion, revokePartyMemberBan } from "./expelMember";
import { MergeEligibilityError } from "./mergeEligibility";

import { PartyTerritoryError } from "./relocationTerritory";

import { getGameTime } from "@/lib/time/gameTime";

import {
  requiredYesVotes,
  POSITION_SHIFT_COOLDOWN_TURNS,
  PROPOSAL_COOLDOWN_TURNS,
} from "./proposalConstants";
import { charactersCollection } from "@/lib/db/repositories/characters";

import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { nationalPartyVotesCollection } from "@/lib/db/repositories/nationalPartyVotes";
import { nationalCommitteeElectionsCollection } from "@/lib/db/repositories/nationalCommitteeElections";

import { committeeProposalsCollection } from "@/lib/db/repositories/committeeProposals";
import { caretakerChairNppId } from "./caretakerChair";
import { isPendingTransactionComplete } from "./pendingTreasuryTransactions";
import { pendingTreasuryTransactionsCollection } from "@/lib/db/repositories/pendingTreasuryTransactions";

// ─── Pure helpers ────────────────────────────────────────────────────────────

/**
 * Given vote counts and committee size, returns whether the proposal has
 * passed, been rejected, or is still open.
 *
 *   - Pass requires `yes >= ceil(REQUIRED_YES_FRACTION * committeeSize)`,
 *     where committeeSize counts only FILLED voter-set slots.
 *   - Reject early when remaining un-voted slots cannot lift `yes` to the
 *     threshold even if every undecided voter votes yes.
 *   - On `expired: true`, abstainers count as nay: `passed` iff
 *     `yesCount >= yesNeeded`, otherwise `rejected`.
 */
export function checkResolution(
  yesCount: number,
  noCount: number,
  committeeSize: number,
  options?: { expired?: boolean }
): "passed" | "rejected" | "open" {
  if (committeeSize <= 0) return "rejected"; // edge: no one eligible to vote
  const yesNeeded = requiredYesVotes(committeeSize);
  if (yesCount >= yesNeeded) return "passed";
  // Even if every remaining voter votes yes, can yesCount still reach yesNeeded?
  const remaining = committeeSize - yesCount - noCount;
  if (yesCount + remaining < yesNeeded) return "rejected";
  if (options?.expired) {
    // Voting window closed; abstain = nay. Verdict is final based on
    // the current yes count.
    return yesCount >= yesNeeded ? "passed" : "rejected";
  }
  return "open";
}

/** Clamp a position shift to the [-5, 5] range. */
export function clampPosition(current: number, direction: 1 | -1): number {
  return Math.max(-5, Math.min(5, current + direction));
}

/**
 * Returns the set of character ObjectId strings eligible to vote on proposals
 * for the given party: committee members + chair + vice chair + treasurer.
 */
export function getEligibleVoterSet(party: PoliticalParty): Set<string> {
  const ids = new Set(party.committeeIds.map((id) => id.toString()));
  if (party.chairId) ids.add(party.chairId.toString());
  if (party.viceChairId) ids.add(party.viceChairId.toString());
  if (party.treasurerId) ids.add(party.treasurerId.toString());
  return ids;
}

/**
 * Voter set for party committee proposals: the ordinary officers and
 * committee, plus an active NPP caretaker chair standing in for the vacant
 * chair seat. Other quorums keep the ordinary officer set.
 */
export function getProposalVoterSet(party: PoliticalParty): Set<string> {
  const ids = getEligibleVoterSet(party);
  const caretakerId = caretakerChairNppId(party);
  if (caretakerId) ids.add(caretakerId.toString());
  return ids;
}

// ─── Effect helpers ───────────────────────────────────────────────────────────

async function applyRenameEffect(db: Db, proposal: CommitteeProposal): Promise<boolean> {
  if (!proposal.rename) throw new Error("Not a rename proposal");
  const result = await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId, countryId: proposal.countryId, isDefault: { $ne: true } },
    {
      $set: {
        name: proposal.rename.newName,
        abbreviation: proposal.rename.newAbbreviation,
        updatedAt: new Date(),
      },
    }
  );
  return result.matchedCount !== 0;
}

/**
 * Maps a `positionShift.axis` value to the field name on
 * `PoliticalParty` that stores the current position. Only the two axes
 * the engines read are mappable; `foreignPolicy` / `culture` were
 * retired in and have no field left to write.
 */
const POSITION_SHIFT_FIELD_BY_AXIS = {
  economic: "economicPosition",
  social: "socialPosition",
} as const satisfies Record<PositionShiftAxis, keyof PoliticalParty>;

/** Narrows a stored axis to one that can still be applied. */
function isLiveAxis(axis: string): axis is PositionShiftAxis {
  return axis === "economic" || axis === "social";
}

export async function applyPositionShiftEffect(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn?: number
): Promise<void> {
  if (!proposal.positionShift) throw new Error("Not a positionShift proposal");
  const { axis, direction } = proposal.positionShift;
  // Retired axes can no longer be proposed, but a proposal created before
  // the retirement could still be open. There is no field left to move, so
  // treat it as a no-op rather than throwing and wedging the
  // proposal-resolution phase for the whole party.
  if (!isLiveAxis(axis)) return;
  const field = POSITION_SHIFT_FIELD_BY_AXIS[axis];
  const party = await politicalPartiesCollection(db).findOne(
    { _id: proposal.partyId },
    {
      projection: {
        economicPosition: 1,
        socialPosition: 1,
        ideologyShiftBaseline: 1,
      },
    }
  );
  if (!party) throw new Error("Party not found");
  // Recover from rows where a prior buggy applyPositionShiftEffect wrote NaN
  // (an earlier redesign would compute `clampPosition(undefined, 1)
  // = NaN` and persist it). Without the `Number.isFinite` guard, every
  // subsequent positionShift on the same axis would re-read NaN, compute
  // NaN, and re-write NaN — the proposal "passed" but the visible
  // position never moved. Treat non-finite as neutral 0 so the next
  // passing shift can recover the party.
  const currentRaw = party[field];
  const current = typeof currentRaw === "number" && Number.isFinite(currentRaw) ? currentRaw : 0;
  const newValue = clampPosition(current, direction);
  const baseline =
    currentTurn !== undefined && newValue !== current
      ? recordIdeologyShift(
          {
            economicPosition: Number.isFinite(party.economicPosition) ? party.economicPosition : 0,
            socialPosition: Number.isFinite(party.socialPosition) ? party.socialPosition : 0,
          },
          party.ideologyShiftBaseline,
          currentTurn
        )
      : undefined;
  await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId },
    {
      $set: {
        [field]: newValue,
        updatedAt: new Date(),
        ...(baseline ? { ideologyShiftBaseline: baseline } : {}),
      },
    }
  );
}

export async function applyElectionMethodEffect(
  db: Db,
  proposal: CommitteeProposal
): Promise<void> {
  if (!proposal.electionMethod) throw new Error("Not an electionMethod proposal");
  const parties = politicalPartiesCollection(db);
  const party = await parties.findOne(
    { _id: proposal.partyId },
    { projection: { sequentialId: 1, countryId: 1 } }
  );

  // Change the party first. Votes cast from this point onward will snapshot
  // influence in the vote route, closing the race window while we backfill
  // votes that were recorded under the previous headcount method.
  await parties.updateOne(
    { _id: proposal.partyId },
    { $set: { leadershipElectionMethod: proposal.electionMethod.method, updatedAt: new Date() } }
  );

  if (
    proposal.electionMethod.method !== "influence" ||
    !party ||
    party.sequentialId === undefined
  ) {
    return;
  }

  const partyId = String(party.sequentialId);
  const countryId = party.countryId ?? "US";
  const activeElections = await nationalPartyElectionsCollection(db)
    .find({ partyId, countryId, status: "voting" })
    .toArray();
  if (activeElections.length === 0) return;

  const electionIds = activeElections.map((election) => election._id);
  const votes = await nationalPartyVotesCollection(db)
    .find({
      electionId: { $in: electionIds },
      voterPartyInfluence: { $exists: false },
    })
    .toArray();
  if (votes.length === 0) return;

  const voterIds = [
    ...new Map(votes.map((vote) => [vote.voterId.toString(), vote.voterId])).values(),
  ];
  const voters = await charactersCollection(db)
    .find({ _id: { $in: voterIds } }, { projection: { partyInfluence: 1 } })
    .toArray();
  const influenceByVoter = new Map(
    voters.map((voter) => [
      voter._id.toString(),
      typeof voter.partyInfluence === "number" && Number.isFinite(voter.partyInfluence)
        ? voter.partyInfluence
        : 0,
    ])
  );

  await nationalPartyVotesCollection(db).bulkWrite(
    votes.map((vote) => ({
      updateOne: {
        filter: {
          electionId: vote.electionId,
          voterId: vote.voterId,
          voterPartyInfluence: { $exists: false },
        },
        update: {
          $set: { voterPartyInfluence: influenceByVoter.get(vote.voterId.toString()) ?? 0 },
        },
      },
    }))
  );
}

export async function applyElectionDurationEffect(
  db: Db,
  proposal: CommitteeProposal
): Promise<void> {
  if (!proposal.electionDuration) throw new Error("Not an electionDuration proposal");
  const newDurationTurns = proposal.electionDuration.durationTurns;
  const now = new Date();
  const party = await politicalPartiesCollection(db).findOne(
    { _id: proposal.partyId },
    { projection: { sequentialId: 1, countryId: 1 } }
  );
  if (
    isUkLeadershipDurationCountry(party?.countryId) &&
    proposal.electionDuration.leadershipOnly === true
  ) {
    await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId },
      { $set: { customUkLeadershipDurationTurns: newDurationTurns, updatedAt: now } }
    );
    return;
  }

  // 1. Persist the custom duration on the party doc — controls FUTURE
  //    election spawns in createMissingNationalElections /
  //    createMissingCommitteeElections.
  await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId },
    {
      $set: { customElectionDurationTurns: newDurationTurns, updatedAt: now },
      $unset: { customUkLeadershipDurationTurns: "" },
    }
  );

  // 2. Look up the party so we can scope election queries by
  //    sequentialId + countryId — that's the shape election rows store.
  if (!party || party.sequentialId === undefined) return;
  const partyKey = String(party.sequentialId);
  const countryKey = party.countryId ?? "US";

  // 3. Pull current game time once for the shrink guard.
  const { currentTurn, effectiveNow } = await getGameTime();

  // 4. Stretch in-flight officer elections. Anchoring on the existing
  //    startTurn / startTime preserves candidacies and votes; only the
  //    close-time moves. Skip rows where the new duration would close
  //    the election immediately (shrink guard).
  const officerRows = await nationalPartyElectionsCollection(db)
    .find({ partyId: partyKey, countryId: countryKey, status: "voting" })
    .toArray();

  const officerOps = officerRows.flatMap((election) => {
    const newEndTurn = election.startTurn + newDurationTurns;
    const newEndTime = new Date(
      new Date(election.startTime).getTime() + newDurationTurns * 60 * 60 * 1000
    );
    if (newEndTurn <= currentTurn || newEndTime.getTime() <= effectiveNow.getTime()) {
      return [];
    }
    return [
      {
        updateOne: {
          filter: { _id: election._id },
          update: {
            $set: {
              durationTurns: newDurationTurns,
              endTurn: newEndTurn,
              endTime: newEndTime,
              updatedAt: now,
            },
          },
        },
      },
    ];
  });
  if (officerOps.length > 0) {
    await nationalPartyElectionsCollection(db).bulkWrite(officerOps);
  }

  // 5. Stretch in-flight committee elections with identical logic.
  const committeeRows = await nationalCommitteeElectionsCollection(db)
    .find({ partyId: partyKey, countryId: countryKey, status: "voting" })
    .toArray();

  const committeeOps = committeeRows.flatMap((election) => {
    const newEndTurn = election.startTurn + newDurationTurns;
    const newEndTime = new Date(
      new Date(election.startTime).getTime() + newDurationTurns * 60 * 60 * 1000
    );
    if (newEndTurn <= currentTurn || newEndTime.getTime() <= effectiveNow.getTime()) {
      return [];
    }
    return [
      {
        updateOne: {
          filter: { _id: election._id },
          update: {
            $set: {
              durationTurns: newDurationTurns,
              endTurn: newEndTurn,
              endTime: newEndTime,
              updatedAt: now,
            },
          },
        },
      },
    ];
  });
  if (committeeOps.length > 0) {
    await nationalCommitteeElectionsCollection(db).bulkWrite(committeeOps);
  }
}

/**
 * Sets `PoliticalParty.transactionApprovalMode` to the proposal's mode,
 * switching a party between "single" (auto-approve) and "double"
 * (Treasurer + Chair/VC) approval.
 */
export async function applyTransactionApprovalModeEffect(
  db: Db,
  proposal: CommitteeProposal
): Promise<void> {
  if (!proposal.transactionApprovalMode) {
    throw new Error("Not a transactionApprovalMode proposal");
  }
  await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId },
    {
      $set: {
        transactionApprovalMode: proposal.transactionApprovalMode.mode,
        updatedAt: new Date(),
      },
    }
  );
}

/**
 * Vacate an elected seat on the party. The filter includes the target
 * character so a no-op happens if the target has been removed or
 * replaced between proposal creation and resolution (e.g. via a
 * leadership election that ran while the vote was open). This prevents
 * the resolver from clearing a now-unrelated person's seat.
 *
 * When the chair seat is cleared, the vice-chair (if seated) inherits
 * chair authority via `canActAsChair` — no schema mutation needed.
 */
export async function applyRemoveOfficeHolderEffect(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn = proposal.createdAtTurn
): Promise<void> {
  if (!proposal.removeOfficeHolder) throw new Error("Not a removeOfficeHolder proposal");
  const { role, targetCharacterId } = proposal.removeOfficeHolder;
  const now = new Date();
  let removed: { modifiedCount: number };

  if (role === "chair") {
    removed = await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId, chairId: targetCharacterId },
      {
        $set: {
          chairId: null,
          interimChair: null,
          interimChairVacancy: { removalId: proposal._id, openedAtTurn: currentTurn },
          updatedAt: now,
        },
      }
    );
    if (removed.modifiedCount > 0) {
      const party = await politicalPartiesCollection(db).findOne(
        { _id: proposal.partyId },
        { projection: { countryId: 1, sequentialId: 1 } }
      );
      if (party)
        await nationalPartyElectionsCollection(db).updateOne(
          {
            countryId: party.countryId,
            partyId: String(party.sequentialId),
            position: "chair",
            status: "voting",
          },
          { $inc: { interimChairRevision: 1 } }
        );
    }
    // Re-sync any coalitions this party leads — their stored chair-
    // character must follow the lead party's actual chairId or the
    // coalition page renders the removed character as chair.
    const { syncCoalitionChairsForParty } = await import("@/lib/coalitions/syncCoalitionChair");
    await syncCoalitionChairsForParty(db, proposal.partyId, now);
  } else if (role === "viceChair") {
    removed = await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId, viceChairId: targetCharacterId },
      { $set: { viceChairId: null, updatedAt: now } }
    );
  } else if (role === "treasurer") {
    // Vacate the treasurer seat. Unlike chair there is no coalition sync;
    // treasurerId: null is already a handled state (leave-party, admin
    // appointment, and banned-user cleanup all vacate it), and the chair
    // can re-appoint or a fresh election can refill it.
    removed = await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId, treasurerId: targetCharacterId },
      { $set: { treasurerId: null, updatedAt: now } }
    );
  } else if (role === "campaigner") {
    removed = await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId, campaignerIds: targetCharacterId },
      {
        $pull: { campaignerIds: targetCharacterId } as Record<string, unknown>,
        $set: { updatedAt: now },
      }
    );
  } else {
    // committeeMember
    removed = await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId, committeeIds: targetCharacterId },
      {
        $pull: { committeeIds: targetCharacterId } as Record<string, unknown>,
        $set: { updatedAt: now },
      }
    );
  }

  // The filter pins the target, so a zero count means the seat had already
  // changed hands and there is nobody to tell.
  if (removed.modifiedCount > 0) {
    await afterCommit(db, () =>
      notifyRemovedByCommittee({
        partyId: proposal.partyId,
        proposalId: proposal._id,
        role,
        targetCharacterId,
      })
    );
  }
}

/**
 * Seat a chair-nominated Campaigner once the National Committee has
 * confirmed. Re-validates at resolution time rather than trusting the
 * state that held when the nomination was filed:
 *
 *  - the nominee must still be a member of this party (they may have
 *    left or been purged while the vote sat open), and
 *  - the roster must still be under `MAX_NATIONAL_CAMPAIGNERS` (two
 *    nominations can be open at once, so the later one can arrive at a
 *    full roster).
 *
 * Either miss is a silent no-op: the proposal still records as passed,
 * the seat just isn't granted.
 */
export async function applyCampaignerAppointmentEffect(
  db: Db,
  proposal: CommitteeProposal
): Promise<void> {
  if (!proposal.campaignerAppointment) throw new Error("Not a campaignerAppointment proposal");
  const { targetCharacterId } = proposal.campaignerAppointment;

  const party = await politicalPartiesCollection(db).findOne(
    { _id: proposal.partyId },
    { projection: { campaignerIds: 1, sequentialId: 1, countryId: 1 } }
  );
  if (!party) return;

  const current = party.campaignerIds ?? [];
  if (current.some((id) => id.equals(targetCharacterId))) return;
  if (current.length >= MAX_NATIONAL_CAMPAIGNERS) return;

  const character = await charactersCollection(db).findOne(
    { _id: targetCharacterId },
    { projection: { party: 1, countryId: 1 } }
  );
  if (!character) return;
  if (character.party !== String(party.sequentialId) || character.countryId !== party.countryId) {
    return;
  }

  await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId },
    {
      $addToSet: { campaignerIds: targetCharacterId } as Record<string, unknown>,
      $set: { updatedAt: new Date() },
    }
  );
}

/** Install only against the exact committee removal and still-open chair election. */
export async function applyInterimChairAppointmentEffect(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number
): Promise<boolean> {
  const nomination = proposal.interimChairAppointment;
  if (!nomination) return false;
  const party = await politicalPartiesCollection(db).findOne({
    _id: proposal.partyId,
    countryId: proposal.countryId,
  });
  if (
    !party ||
    party.chairId ||
    hasActiveInterimChair(party) ||
    !party.interimChairVacancy?.removalId.equals(nomination.vacancyId) ||
    !isEligibleInterimChair(party, nomination.targetCharacterId)
  )
    return false;
  const character = await charactersCollection(db).findOne({
    _id: nomination.targetCharacterId,
    countryId: party.countryId,
    party: String(party.sequentialId),
  });
  if (
    !character ||
    (await loadBannedCharacterIds(db, [nomination.targetCharacterId])).has(
      nomination.targetCharacterId.toString()
    )
  )
    return false;
  // Retirement deletes the same row; this write prevents installing a nominee
  // from a stale transaction snapshot while that deletion is in flight.
  const nominee = await charactersCollection<Document>(db).updateOne(
    {
      _id: nomination.targetCharacterId,
      countryId: party.countryId,
      party: String(party.sequentialId),
    },
    { $inc: { interimChairRevision: 1 } }
  );
  if (nominee.matchedCount !== 1) return false;
  const election = await nationalPartyElectionsCollection(db).updateOne(
    {
      _id: nomination.electionId,
      countryId: party.countryId,
      partyId: String(party.sequentialId),
      position: "chair",
      status: "voting",
      endTurn: { $gt: currentTurn },
    },
    { $inc: { interimChairRevision: 1 } }
  );
  if (election.matchedCount !== 1) return false;
  const isVice = !!party.viceChairId?.equals(nomination.targetCharacterId);
  const installed = await politicalPartiesCollection<Document>(db).updateOne(
    {
      _id: party._id,
      countryId: party.countryId,
      chairId: null,
      "interimChairVacancy.removalId": nomination.vacancyId,
      interimChair: party.interimChair ?? null,
      committeeIds: nomination.targetCharacterId,
      viceChairId: party.viceChairId ?? null,
      treasurerId: { $ne: nomination.targetCharacterId },
    },
    {
      $set: {
        chairId: isVice ? null : nomination.targetCharacterId,
        interimChair: {
          characterId: nomination.targetCharacterId,
          vacancyId: nomination.vacancyId,
          electionId: nomination.electionId,
        },
        updatedAt: new Date(),
      },
    }
  );
  if (installed.matchedCount !== 1) return false;
  if (!isVice) {
    const { syncCoalitionChairsForParty } = await import("@/lib/coalitions/syncCoalitionChair");
    await syncCoalitionChairsForParty(db, party._id, new Date());
  }
  return true;
}

/**
 * Expels a regular member when a National Committee expulsion vote passes.
 * Re-validates membership and non-officer/non-committee eligibility at
 * resolution time so a member who left or won an office while the vote was
 * open is not expelled; returns false so the proposal records as rejected.
 */
async function applyExpelMemberEffect(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number
): Promise<boolean> {
  if (!proposal.expelMember) throw new Error("Not an expelMember proposal");
  const { targetCharacterId, reason } = proposal.expelMember;

  const [party, target, proposer] = await Promise.all([
    politicalPartiesCollection(db).findOne({
      _id: proposal.partyId,
      countryId: proposal.countryId,
    }),
    charactersCollection(db).findOne(
      { _id: targetCharacterId },
      {
        projection: {
          _id: 1,
          userId: 1,
          name: 1,
          party: 1,
          countryId: 1,
          homeState: 1,
          partyInfluence: 1,
          purgeRejoinBlocks: 1,
        },
      }
    ),
    charactersCollection(db).findOne(
      { _id: proposal.proposedBy },
      { projection: { _id: 1, name: 1 } }
    ),
  ]);
  if (!party || party.isDefunct || !target) return false;

  const result = await executePartyMemberExpulsion({
    db,
    party,
    target,
    method: "committee",
    actor: proposer,
    currentTurn,
    now: new Date(),
    reason,
    proposalId: proposal._id,
  });
  return result.ok;
}

/**
 * Lifts a permanent party ban when a National Committee unban vote passes.
 * Idempotent if leadership already lifted the ban while the vote was open.
 */
async function applyUnbanMemberEffect(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number
): Promise<void> {
  if (!proposal.unbanMember) throw new Error("Not an unbanMember proposal");
  const { targetCharacterId } = proposal.unbanMember;

  const [party, proposer] = await Promise.all([
    politicalPartiesCollection(db).findOne({
      _id: proposal.partyId,
      countryId: proposal.countryId,
    }),
    charactersCollection(db).findOne(
      { _id: proposal.proposedBy },
      { projection: { _id: 1, name: 1 } }
    ),
  ]);
  if (!party || party.isDefunct) return;

  await revokePartyMemberBan({
    db,
    party,
    targetCharacterId,
    method: "committee",
    actor: proposer,
    currentTurn,
    now: new Date(),
    proposalId: proposal._id,
  });
}

// ─── Cooldown read helpers (pure) ─────────────────────────────────────────────

/**
 * True when the given positionShift axis is currently locked on this
 * party. Returns false when the cooldown map is absent, the axis entry
 * is absent, or the lock has expired.
 *
 * Caller is responsible for passing the current turn (no GameState read
 * inside this pure helper).
 */
export function isPositionShiftLocked(
  party: Pick<PoliticalParty, "positionShiftCooldowns">,
  // Only live axes can be proposed, so only they can be locked. Retired
  // axes have no cooldown entry left to consult.
  axis: PositionShiftAxis,
  currentTurn: number
): boolean {
  const lock = party.positionShiftCooldowns?.[axis];
  return lock != null && lock.lockedUntilTurn > currentTurn;
}

/**
 * True when the given non-positionShift proposal type is currently
 * locked on this party. Same return semantics as
 * `isPositionShiftLocked`.
 */
export function isProposalTypeLocked(
  party: Pick<PoliticalParty, "proposalCooldowns">,
  type:
    | "rename"
    | "merge"
    | "electionMethod"
    | "electionDuration"
    | "removeOfficeHolder"
    | "transactionApprovalMode"
    | "fundsApprovalPolicyRequest"
    | "fundsApprovalPolicySend",
  currentTurn: number
): boolean {
  const lock = party.proposalCooldowns?.[type];
  return lock != null && lock.lockedUntilTurn > currentTurn;
}

// ─── Cooldown write helpers ───────────────────────────────────────────────────

/**
 * Sets the cooldown for a passed proposal. positionShift locks the
 * affected axis; all other types lock their type-keyed cooldown. Called
 * from `attemptResolution` after the effect applies and before the
 * proposal is marked resolved.
 */
export async function setProposalCooldown(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number
): Promise<void> {
  if (proposal.type === "positionShift") {
    const axis = proposal.positionShift?.axis;
    if (!axis) return;
    await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId },
      {
        $set: {
          [`positionShiftCooldowns.${axis}.lockedUntilTurn`]:
            currentTurn + POSITION_SHIFT_COOLDOWN_TURNS,
        },
      }
    );
    return;
  }
  if (proposal.type === "fundsApprovalPolicy" && proposal.fundsApprovalPolicy) {
    const key =
      proposal.fundsApprovalPolicy.scope === "request"
        ? "fundsApprovalPolicyRequest"
        : "fundsApprovalPolicySend";
    await politicalPartiesCollection(db).updateOne(
      { _id: proposal.partyId },
      {
        $set: {
          [`proposalCooldowns.${key}.lockedUntilTurn`]: currentTurn + PROPOSAL_COOLDOWN_TURNS,
        },
      }
    );
    return;
  }
  // campaignerAppointment, expelMember, and unbanMember carry no party-wide
  // cooldown so the committee can handle multiple members without waiting.
  if (
    proposal.type === "campaignerAppointment" ||
    proposal.type === "fundsTransactionVote" ||
    proposal.type === "interimChairAppointment" ||
    proposal.type === "expelMember" ||
    proposal.type === "unbanMember"
  )
    return;
  // rename / merge / electionMethod / electionDuration
  await politicalPartiesCollection(db).updateOne(
    { _id: proposal.partyId },
    {
      $set: {
        [`proposalCooldowns.${proposal.type}.lockedUntilTurn`]:
          currentTurn + PROPOSAL_COOLDOWN_TURNS,
      },
    }
  );
}

// ─── Merge execution ──────────────────────────────────────────────────────────

export async function processMergeProposal(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number
): Promise<void> {
  if (!proposal.merge) throw new Error("Not a merge proposal");
  return mergePartyInto(db, proposal.partyId, proposal.merge.targetPartyId, currentTurn);
}

// ─── Resolution ───────────────────────────────────────────────────────────────

async function markResolved(
  db: Db,
  id: ObjectId,
  status: "passed" | "rejected",
  turn: number
): Promise<void> {
  // The claim in attemptResolution is the real single-resolver guarantee; the
  // status filter here keeps a stale resolver from overwriting a manual repair.
  await committeeProposalsCollection<Document>(db).updateOne(
    { _id: id, status: "open" },
    { $set: { status, resolvedAtTurn: turn, updatedAt: new Date() } }
  );
}

/**
 * Called after every vote. Resolves early if the outcome is already
 * determined. When `options.expired` is true (called from
 * `expireOpenProposals`), abstainers count as nay — the proposal lands
 * in `passed` or `rejected` regardless of whether the threshold is
 * mathematically locked yet.
 */
async function markProposalTerminal(
  db: Db,
  proposal: CommitteeProposal,
  status: "expired" | "rejected",
  currentTurn: number
): Promise<void> {
  await committeeProposalsCollection(db).updateOne(
    { _id: proposal._id, status: "open" },
    { $set: { status, resolvedAtTurn: currentTurn, updatedAt: new Date() } }
  );
}

export interface ResolutionOptions {
  expired?: boolean;
  /** Wall clock for the proposal minimum open window; defaults to now. */
  now?: Date;
}

export async function attemptResolution(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number,
  options?: ResolutionOptions
): Promise<void> {
  const resolve = () =>
    withSessionDb(db, async (tx) => {
      await attemptResolutionInTransaction(tx, proposal, currentTurn, options);
      if (proposal.type === "fundsTransactionVote" && proposal.fundsTransactionVote) {
        const transactionId = proposal.fundsTransactionVote.transactionId;
        await afterCommit(tx, async () => {
          try {
            const { reconcileFundsVoteSettlements } =
              await import("./reconcileFundsVoteSettlements");
            await reconcileFundsVoteSettlements(unboundDb(tx), currentTurn, transactionId);
          } catch (error) {
            logger.error(
              "party-funds",
              "Could not immediately retry an approved funding vote",
              error
            );
          }
        });
      }
    });
  if (
    proposal.type !== "interimChairAppointment" &&
    proposal.type !== "expelMember" &&
    proposal.type !== "unbanMember"
  ) {
    return resolve();
  }
  const party = await politicalPartiesCollection(db).findOne(
    { _id: proposal.partyId },
    { projection: { sequentialId: 1, countryId: 1 } }
  );
  if (!party) return;
  try {
    await withPartyTerritoryMutation(
      db,
      [{ countryId: party.countryId, partyId: String(party.sequentialId) }],
      resolve
    );
  } catch (error) {
    if (!(error instanceof PartyTerritoryError)) throw error;
  }
}

async function attemptResolutionInTransaction(
  db: Db,
  proposal: CommitteeProposal,
  currentTurn: number,
  options?: ResolutionOptions
): Promise<void> {
  proposal = (await committeeProposalsCollection(db).findOne({ _id: proposal._id })) ?? proposal;
  if (proposal.status !== "open") return;

  const proposingParty = await politicalPartiesCollection(db).findOne(
    { _id: proposal.partyId },
    {
      projection: {
        committeeIds: 1,
        chairId: 1,
        viceChairId: 1,
        treasurerId: 1,
        isDefault: 1,
        caretakerChair: 1,
        isDefunct: 1,
      },
    }
  );
  if (!proposingParty) {
    // A deleted party can never come back, so an unresolvable row must not sit
    // open forever blocking the duplicate-proposal guard.
    await markProposalTerminal(db, proposal, "expired", currentTurn);
    return;
  }
  if (proposal.type === "rename" && !canRenameParty(proposingParty)) {
    await markProposalTerminal(db, proposal, "rejected", currentTurn);
    return;
  }

  // removeOfficeHolder excludes the target from both the voter set AND
  // the denominator (procedural fairness — you don't get to vote on
  // your own removal, and your absence doesn't artificially raise the
  // threshold against you).
  const baseVoterSet = getProposalVoterSet(proposingParty);
  if (proposal.type === "removeOfficeHolder" && proposal.removeOfficeHolder) {
    baseVoterSet.delete(proposal.removeOfficeHolder.targetCharacterId.toString());
  }
  if (proposal.type === "expelMember" && proposal.expelMember) {
    baseVoterSet.delete(proposal.expelMember.targetCharacterId.toString());
  }
  // Same procedural fairness rule for a campaigner nomination — a nominee
  // who happens to sit on the committee doesn't get to confirm themselves.
  if (proposal.type === "campaignerAppointment" && proposal.campaignerAppointment) {
    baseVoterSet.delete(proposal.campaignerAppointment.targetCharacterId.toString());
  }
  if (proposal.type === "fundsTransactionVote") baseVoterSet.delete(proposal.proposedBy.toString());
  if (proposal.type === "fundsTransactionVote" && proposal.fundsTransactionVote) {
    const linked = await pendingTreasuryTransactionsCollection(db).findOne({
      _id: proposal.fundsTransactionVote.transactionId,
      partyId: proposal.partyId,
      status: "open",
      amount: proposal.fundsTransactionVote.amount,
      targetCharacterId: proposal.fundsTransactionVote.targetCharacterId,
      fundsVoteProposalId: proposal._id,
      $or: [
        { expiresAtTurn: { $gt: currentTurn } },
        { fundsVoteExpiresAt: { $gt: options?.now ?? new Date() } },
      ],
    });
    if (!linked) {
      await markResolved(db, proposal._id, "rejected", currentTurn);
      return;
    }
  }
  // Only voters who still hold a voting seat count, against the same set.
  const proposingCount = countEligibleVotes(proposal.proposingVotes, baseVoterSet);
  const proposingOutcome = checkResolution(
    proposingCount.yes,
    proposingCount.no,
    proposingCount.eligible,
    proposal.type === "fundsTransactionVote" &&
      proposal.createdAt &&
      (options?.now ?? new Date()).getTime() <
        new Date(proposal.createdAt).getTime() + PROPOSAL_MIN_OPEN_MS
      ? { ...options, expired: false }
      : options
  );

  // Decide the outcome on reads alone; nothing below writes until the claim.
  let outcome: "passed" | "rejected" | "open" = proposingOutcome;
  if (proposal.type === "merge" && proposingOutcome !== "rejected") {
    if (!proposal.merge) {
      await markProposalTerminal(db, proposal, "expired", currentTurn);
      return;
    }

    const targetParty = await politicalPartiesCollection(db).findOne(
      { _id: proposal.merge.targetPartyId },
      {
        projection: {
          committeeIds: 1,
          chairId: 1,
          viceChairId: 1,
          treasurerId: 1,
          caretakerChair: 1,
          isDefunct: 1,
        },
      }
    );
    if (!targetParty) {
      // The merge target is gone; the merge can never execute and the open row
      // would otherwise lock the proposing party's merge lane forever.
      await markProposalTerminal(db, proposal, "expired", currentTurn);
      return;
    }

    const targetCount = countEligibleVotes(
      proposal.targetVotes ?? [],
      getProposalVoterSet(targetParty)
    );
    const targetOutcome = checkResolution(
      targetCount.yes,
      targetCount.no,
      targetCount.eligible,
      options
    );

    outcome =
      targetOutcome === "rejected"
        ? "rejected"
        : proposingOutcome === "passed" && targetOutcome === "passed"
          ? "passed"
          : "open";
    // still open — both committees haven't reached threshold yet
  }
  const createdAtMs = proposal.createdAt ? new Date(proposal.createdAt).getTime() : NaN;
  if (Number.isFinite(createdAtMs)) {
    outcome = holdUntilMinimumOpen(outcome, createdAtMs, (options?.now ?? new Date()).getTime());
  }
  if (outcome === "open") return;

  // The claim and effects commit together. Legacy partial claims require reconciliation.
  const coll = committeeProposalsCollection(db);
  const claimed = await coll.updateOne(
    {
      _id: proposal._id,
      status: "open",
      resolutionInProgressAt: { $exists: false },
    },
    { $set: { resolutionInProgressAt: new Date(), updatedAt: new Date() } }
  );
  if (claimed.matchedCount === 0) return;

  try {
    if (outcome === "passed") {
      if (proposal.type === "merge") {
        await processMergeProposal(db, proposal, currentTurn);
      } else {
        if (proposal.type === "rename" && !(await applyRenameEffect(db, proposal))) {
          await markResolved(db, proposal._id, "rejected", currentTurn);
          return;
        }
        if (proposal.type === "positionShift")
          await applyPositionShiftEffect(db, proposal, currentTurn);
        if (proposal.type === "electionMethod") await applyElectionMethodEffect(db, proposal);
        if (proposal.type === "electionDuration") await applyElectionDurationEffect(db, proposal);
        if (proposal.type === "removeOfficeHolder")
          await applyRemoveOfficeHolderEffect(db, proposal, currentTurn);
        if (proposal.type === "transactionApprovalMode") {
          await applyTransactionApprovalModeEffect(db, proposal);
        }
        if (proposal.type === "fundsTransactionVote" && proposal.fundsTransactionVote) {
          const approver = proposal.proposingVotes.find(
            (v) => v.vote === "yes" && baseVoterSet.has(v.voterId.toString())
          );
          if (!approver?.audit)
            throw new Error("A passed funding vote needs an eligible authenticated voter");
          const transaction = await pendingTreasuryTransactionsCollection(db).findOne({
            _id: proposal.fundsTransactionVote.transactionId,
            status: "open",
            partyId: proposal.partyId,
            amount: proposal.fundsTransactionVote.amount,
            targetCharacterId: proposal.fundsTransactionVote.targetCharacterId,
            fundsVoteProposalId: proposal._id,
            $or: [
              { expiresAtTurn: { $gt: currentTurn } },
              { fundsVoteExpiresAt: { $gt: options?.now ?? new Date() } },
            ],
          });
          if (!transaction) {
            await markResolved(db, proposal._id, "rejected", currentTurn);
            return;
          }
          const fundsVoteActor = { characterId: approver.voterId, ...approver.audit };
          const fundsVoteNeedsSettlement = isPendingTransactionComplete({
            ...transaction,
            fundsVoteApproved: true,
          });
          const result = await pendingTreasuryTransactionsCollection(db).updateOne(
            {
              _id: proposal.fundsTransactionVote.transactionId,
              partyId: proposal.partyId,
              status: "open",
              amount: proposal.fundsTransactionVote.amount,
              targetCharacterId: proposal.fundsTransactionVote.targetCharacterId,
              fundsVoteProposalId: proposal._id,
              $or: [
                { expiresAtTurn: { $gt: currentTurn } },
                { fundsVoteExpiresAt: { $gt: options?.now ?? new Date() } },
              ],
            },
            {
              $set: { fundsVoteApproved: true, fundsVoteActor, fundsVoteNeedsSettlement },
              $max: {
                fundsVoteExpiresAt: new Date(
                  (options?.now ?? new Date()).getTime() + PROPOSAL_MIN_OPEN_MS
                ),
              },
            }
          );
          if (!result.matchedCount) {
            await markResolved(db, proposal._id, "rejected", currentTurn);
            return;
          }
        }
        if (proposal.type === "fundsApprovalPolicy" && proposal.fundsApprovalPolicy) {
          const { scope, policy } = proposal.fundsApprovalPolicy;
          await politicalPartiesCollection(db).updateOne(
            { _id: proposal.partyId },
            policy
              ? { $set: { [`fundsApprovalPolicies.${scope}`]: policy, updatedAt: new Date() } }
              : {
                  $unset: { [`fundsApprovalPolicies.${scope}`]: "" },
                  $set: { updatedAt: new Date() },
                }
          );
        }
        if (proposal.type === "campaignerAppointment") {
          await applyCampaignerAppointmentEffect(db, proposal);
        }
        if (
          proposal.type === "interimChairAppointment" &&
          !(await applyInterimChairAppointmentEffect(db, proposal, currentTurn))
        ) {
          await markResolved(db, proposal._id, "rejected", currentTurn);
          return;
        }
        if (
          proposal.type === "expelMember" &&
          !(await applyExpelMemberEffect(db, proposal, currentTurn))
        ) {
          await markResolved(db, proposal._id, "rejected", currentTurn);
          return;
        }
        if (proposal.type === "unbanMember") {
          await applyUnbanMemberEffect(db, proposal, currentTurn);
        }
      }
      await setProposalCooldown(db, proposal, currentTurn);
    }
    await markResolved(db, proposal._id, outcome, currentTurn);
  } catch (error) {
    if (error instanceof PartyTerritoryError) {
      // A busy territory writer prevented all merger effects. Let the next
      // vote/expiry retry rather than permanently claiming an unapplied merge.
      await coll.updateOne(
        { _id: proposal._id, status: "open" },
        { $unset: { resolutionInProgressAt: "" } }
      );
      return;
    }
    if (error instanceof MergeEligibilityError) {
      // Geography can change during voting. Reject cleanly rather than leaving
      // a claimed, permanently open proposal requiring an operator to repair it.
      await markResolved(db, proposal._id, "rejected", currentTurn);
    }
    await coll
      .updateOne(
        { _id: proposal._id },
        {
          $set: {
            resolutionError: error instanceof Error ? error.message : String(error),
            updatedAt: new Date(),
          },
        }
      )
      .catch(() => {});
    if (error instanceof MergeEligibilityError) return;
    throw error;
  }
}

// ─── Vote casting ─────────────────────────────────────────────────────────────

/**
 * Records or replaces a vote from voterId on the given proposal.
 * side = "proposing": updates proposingVotes
 * side = "target":   updates targetVotes (merge only)
 * Calls attemptResolution after recording.
 */
export async function castVote(
  db: Db,
  proposalId: ObjectId,
  voterId: ObjectId,
  vote: "yes" | "no",
  side: "proposing" | "target",
  currentTurn: number,
  audit?: CommitteeProposalVote["audit"]
): Promise<CommitteeProposal | null> {
  const voteArray = side === "proposing" ? "proposingVotes" : "targetVotes";
  const now = new Date();
  const newVote: CommitteeProposalVote = { voterId, vote, votedAt: now, ...(audit && { audit }) };

  const coll = committeeProposalsCollection(db);
  // Two atomic writes, ordered so the "one entry per voter" invariant holds
  // under every interleaving. The push only lands when the voter is absent from
  // the array; if it did not match, the voter is already present (or the
  // proposal closed) and the arrayFilters $set replaces their entry in place.
  // The previous $pull-then-$push pair let concurrent votes from one voter
  // append duplicates — resolution counts raw array entries, so a single
  // committee member could cross the threshold alone.
  const pushed = await coll.updateOne(
    {
      _id: proposalId,
      status: "open",
      [`${voteArray}.voterId`]: { $ne: voterId },
    } as Record<string, unknown>,
    {
      $push: { [voteArray]: newVote } as Record<string, unknown>,
      $set: { updatedAt: now },
    }
  );
  if (pushed.matchedCount === 0) {
    await coll.updateOne(
      {
        _id: proposalId,
        status: "open",
        [`${voteArray}.voterId`]: voterId,
      } as Record<string, unknown>,
      {
        $set: {
          [`${voteArray}.$[elem].vote`]: vote,
          [`${voteArray}.$[elem].votedAt`]: now,
          ...(audit ? { [`${voteArray}.$[elem].audit`]: audit } : {}),
          updatedAt: now,
        } as Record<string, unknown>,
      },
      { arrayFilters: [{ "elem.voterId": voterId }] }
    );
  }

  const updated = await committeeProposalsCollection(db).findOne({ _id: proposalId });
  if (!updated) return null;

  await attemptResolution(db, updated, currentTurn);
  return updated;
}

/**
 * Removes voterId's vote while the proposal is open and not yet being
 * resolved. Withdrawing never lifts the yes count, so it cannot make a
 * proposal pass and needs no resolution attempt. Returns whether a vote was
 * removed.
 */
export async function withdrawVote(
  db: Db,
  proposalId: ObjectId,
  voterId: ObjectId,
  side: "proposing" | "target"
): Promise<boolean> {
  const voteArray = side === "proposing" ? "proposingVotes" : "targetVotes";
  const result = await committeeProposalsCollection(db).updateOne(
    {
      _id: proposalId,
      status: "open",
      resolutionInProgressAt: { $exists: false },
      [`${voteArray}.voterId`]: voterId,
    } as Record<string, unknown>,
    {
      $pull: { [voteArray]: { voterId } } as Record<string, unknown>,
      $set: { updatedAt: new Date() },
    }
  );
  return result.modifiedCount > 0;
}

// ─── Turn system ──────────────────────────────────────────────────────────────

/**
 * Resolves all open proposals whose voting window has closed. At expiry,
 * abstainers count as nay (see `checkResolution`), so a proposal with
 * 4/9 yes / 0 no / 5 abstentions resolves as `rejected` (4 < ceil(0.6 × 9) = 6).
 *
 * Proposals always land in `passed` or `rejected`; the `"expired"` status
 * literal stays in the type union only for legacy data compatibility.
 *
 * Returns count resolved (regardless of pass / reject).
 */
export async function expireOpenProposals(
  db: Db,
  currentTurn: number,
  now: Date = new Date()
): Promise<number> {
  // A proposal that reached its threshold early is held open until its
  // minimum window ends; pick it up on the first sweep after that.
  const windowEndedBefore = new Date(now.getTime() - PROPOSAL_MIN_OPEN_MS);
  const due = await committeeProposalsCollection(db)
    .find({
      status: "open",
      $or: [{ expiresAtTurn: { $lte: currentTurn } }, { createdAt: { $lte: windowEndedBefore } }],
    })
    .toArray();
  let resolved = 0;
  for (const proposal of due) {
    const expired = proposal.expiresAtTurn <= currentTurn;
    await attemptResolution(db, proposal, currentTurn, { expired, now });
    resolved += 1;
  }
  return resolved;
}
