import { isUsFloorLeadershipCountry } from "@/lib/countries/us/elections/floorLeadership";
import { afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { notifyBillsVoteOpen } from "@/lib/turn/billLifecycle/lifecycleHelpers";
import {
  floorOpeningFields,
  floorVoteLeaderRole,
  floorVoteLeaderTitle,
  pendingFloorChamber,
  seatedPlayerFloorLeader,
} from "@/lib/congress/floorLeadership";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { withAtomicStatusResult } from "@/lib/api/withAtomicStatusResult";
import { applyV2BillVotePolicyShift } from "@/lib/legislature/v2VotePolicyShift";
import { billVotePositions } from "@/lib/legislature/votePositions";
/**
 * National deputies vote and act on bills through their active offices.
 * performNationalBillAction preserves voting windows and costs while refusing
 * legislative actions from a dissolved chamber.
 */
import { getVotingUpperChamberKey } from "@/lib/countries/rules/officeLayout";
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import type { AuthUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit/recordAudit";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { type CountryId } from "@/lib/constants/countries";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { resolveBillVoteField } from "@/lib/congress/billVoteField";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import {
  applyBillVotePolicyShift,
  personalPreviousVote,
  shouldApplyVoteShift,
} from "@/lib/policyShift";
import { executePresidentialBillAction } from "@/lib/presidentialBillAction";
import { createNotification } from "@/lib/notifications";
import { clearWhippedFromVote } from "@/lib/congress/clearWhippedVote";
import { buildEmbeddedVoteTallyUpdate } from "@/lib/votes/embeddedVoteTally";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { getGameState } from "@/lib/gameState";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import type { Character } from "@/lib/db/types/character";
import type { Bill } from "@/lib/db/types/legislation";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { statMultiplier } from "@/lib/stats/statMultiplier";
import { NEUTRAL_STAT, USE_GROWTH_INCREMENT } from "@/lib/stats/statsConstants";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import type { Document } from "mongodb";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { billsCollection } from "@/lib/db/repositories/bills";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { amendNationalOmnibusBill, type AmendOmnibusInput } from "@/lib/appropriations/amendments";
import { logger } from "@/lib/observability/logger";
import { reopenWithdrawnUKBudget } from "@/lib/countries/uk/db/budgets";

export type NationalBillActionInput =
  | { action: "designate_confidence" }
  | { action: "open_floor_vote" }
  | { action: "decline_floor_vote" }
  | { action: "vote"; vote: "for" | "against" | "abstain" }
  | { action: "veto_override_vote"; vote: "for" | "against" }
  | { action: "cosponsor" }
  | { action: "uncosponsor" }
  | { action: "withdraw" }
  | { action: "presidential_action"; decision: "sign" | "veto"; vetoMessage?: string }
  | { action: "filibuster" }
  | ({ action: "amend_omnibus" } & AmendOmnibusInput);

export async function performNationalBillAction(
  db: Db,
  params: Parameters<typeof performNationalBillActionInTransaction>[1]
): Promise<LegislatureCommandResult> {
  return withAtomicStatusResult(db, async (db) => {
    const bill = await billsCollection(db).findOne({ _id: params.bill._id });
    if (!bill) return { status: 404, body: { error: "Bill not found" } };
    return performNationalBillActionInTransaction(db, { ...params, bill });
  });
}

async function performNationalBillActionInTransaction(
  db: Db,
  {
    authUser,
    character,
    bill,
    countryId,
    input,
  }: {
    authUser: AuthUser;
    character: Character;
    bill: Bill;
    countryId: CountryId;
    input: NationalBillActionInput;
  }
): Promise<LegislatureCommandResult> {
  const now = new Date();
  const gameState = await getGameState(db);
  const currentTurn = gameState?.currentTurn ?? 0;
  const preset = gameState?.preset;
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const lowerKey = config.legislature.lowerChamber.key;
  const upperKey = getVotingUpperChamberKey(config);
  const chamberKeys = upperKey ? [lowerKey, upperKey] : [lowerKey];
  // Office types seated members are stored under. Identical to the chamber keys
  // for every country except CN ("npc" chamber → "npcDelegate" office), so
  // querying electedOfficials by the raw chamber key matched no CN delegates and
  // blocked them from voting on / co-sponsoring their own bills.
  const chamberOfficeTypes = chamberKeys.map((key) =>
    getOfficeTypeForChamber(countryId, key, preset, config)
  );
  const action = input.action;
  if (action === "designate_confidence") {
    const { designateConfidenceBill } =
      await import("@/lib/countries/uk/confidence/billConfidence");
    return designateConfidenceBill(db, bill, character._id, currentTurn, now);
  }
  if (action === "amend_omnibus") {
    return amendNationalOmnibusBill(db, {
      character,
      bill,
      countryId,
      isAdmin: authUser.isAdmin,
      input: {
        lines: input.lines,
        escalation: input.escalation,
        taxChanges: input.taxChanges,
        cancelledPrograms: input.cancelledPrograms,
        startedPrograms: input.startedPrograms,
        subsidyChanges: input.subsidyChanges,
        note: input.note,
      },
    });
  }
  if (action === "open_floor_vote" || action === "decline_floor_vote") {
    const chamber = pendingFloorChamber(bill);
    if (!isUsFloorLeadershipCountry(countryId) || !chamber)
      return { status: 409, body: { error: "This bill is not awaiting a floor vote." } };
    const leader = await seatedPlayerFloorLeader(db, chamber);
    if (!leader?.equals(character._id))
      return {
        status: 403,
        body: {
          error: `Only the seated ${floorVoteLeaderTitle(chamber)} can decide this vote.`,
        },
      };
    // Fence a concurrent leadership replacement in the same transaction.
    const fenced = await congressLeadersCollection<Document>(db).updateOne(
      {
        role: floorVoteLeaderRole(chamber),
        characterId: character._id,
      },
      { $inc: { floorVoteRevision: 1 } }
    );
    const seated = await electedOfficialsCollection<Document>(db).updateOne(
      {
        characterId: character._id,
        officeType: chamber,
        isNPP: { $ne: true },
        $and: [
          { $or: [{ countryId: "US" }, { countryId: { $exists: false } }] },
          { $or: [{ seatsHeld: { $gt: 0 } }, { seatsHeld: { $exists: false } }] },
        ],
      },
      { $inc: { floorVoteRevision: 1 } }
    );
    if (seated.matchedCount !== 1)
      return { status: 409, body: { error: "Your chamber seat changed. Please refresh." } };
    if (fenced.matchedCount !== 1)
      return { status: 409, body: { error: "Chamber leadership changed. Please refresh." } };
    const opened = await billsCollection(db).updateOne(
      { _id: bill._id, status: bill.status, floorLeadershipGate: true, currentChamber: chamber },
      {
        $set:
          action === "open_floor_vote"
            ? floorOpeningFields(bill, now, currentTurn)
            : {
                status: "floor_denied",
                floorDenial: { chamber, leaderId: character._id, decidedAt: now },
                updatedAt: now,
              },
      }
    );
    if (opened.modifiedCount !== 1)
      return { status: 409, body: { error: "The bill has changed. Please refresh." } };
    if (action === "open_floor_vote") {
      await afterCommit(db, () =>
        notifyBillsVoteOpen(unboundDb(db), [{ bill, chamberType: chamber }])
      );
    }
    return {
      status: 200,
      body: {
        message:
          action === "open_floor_vote" ? "Floor voting is now open." : "Floor vote declined.",
      },
    };
  }
  if (
    (config.legislature.lowerChamber.elected === false ||
      config.legislature.lowerChamber.seats < 1) &&
    ["vote", "veto_override_vote", "cosponsor", "filibuster"].includes(action)
  ) {
    return {
      status: 409,
      body: { error: "This legislature is dissolved and cannot act on bills." },
    };
  }

  // One-party-state guard: banned parties cannot vote on or co-sponsor bills.
  // Placed before action branching so every interactive action surface is
  // covered (vote, cosponsor, filibuster, veto_override_vote).
  // Reads runtime governmentType so post-Stage-4 conversion immediately
  // lifts the banned-party restriction.
  const runtimeState = await getCountryState(db, countryId);
  if (runtimeState.governmentType === "onePartyState" && character.party) {
    const voterParty = await politicalPartiesCollection(db).findOne({
      sequentialId: parseInt(character.party, 10),
      countryId,
    });
    // RUNTIME shape, not `config`. `isBannedParty` re-tests `isOnePartyState`
    // itself, and the static config never learns about a conversion — so passing
    // it here would make this whole guard inert for a country converted at
    // runtime (reunified Germany, or any `regime_change` peace term).
    if (isBannedParty({ governmentType: runtimeState.governmentType }, voterParty)) {
      return {
        status: 403,
        body: { error: "Banned parties cannot vote on or act on legislation." },
      };
    }
  }

  if (action === "vote") {
    const { vote } = input;
    const charKey = character._id.toString();
    const isCabinetReview = bill.status === "cabinet_review";
    const isOtherChamber = bill.status === "active_other";
    // JP `override_shugiin` reuses the main votes / votingEndsAt fields exactly
    // like a fresh "active" vote — handle it through the same code path.
    const isJpOverride = bill.status === "override_shugiin";
    const isOrigin = bill.status === "active" || isJpOverride;

    // Both chambers vote at once; `currentChamber` cannot express that, so the voter's
    // own seat decides which map and which deadline apply.
    const isConcurrent = bill.status === "active_both";
    if (!isCabinetReview && !isOrigin && !isOtherChamber && !isConcurrent) {
      return {
        status: 409,
        body: { error: "This bill is not currently open for voting." },
      };
    }

    if (
      (isCabinetReview || isOrigin) &&
      isVotingDeadlinePassed(bill.votingEndsAt, now, bill.votingEndsOnTurn, currentTurn)
    ) {
      return { status: 409, body: { error: "Voting has ended for this bill." } };
    }
    if (
      isOtherChamber &&
      isVotingDeadlinePassed(
        bill.otherChamberVotingEndsAt,
        now,
        bill.otherChamberVotingEndsOnTurn,
        currentTurn
      )
    ) {
      return { status: 409, body: { error: "Voting has ended for this bill." } };
    }

    if (isCabinetReview) {
      if (vote === "abstain") {
        return {
          status: 400,
          body: { error: "Cabinet review votes must be for or against." },
        };
      }

      const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
      const isPM = govFormation?.pmCharacterId?.equals(character._id) ?? false;
      const cabinetMember = isPM
        ? null
        : await cabinetMembersCollection<Document>(db).findOne({
            characterId: character._id,
            countryId,
          });

      if (!isPM && !cabinetMember) {
        return {
          status: 403,
          body: { error: "Only the PM or cabinet members can vote on cabinet bills." },
        };
      }

      if (bill.votes?.[charKey]) {
        return {
          status: 409,
          body: { error: "You have already voted on this cabinet bill." },
        };
      }

      const voteResult = await billsCollection(db).updateOne(
        {
          _id: bill._id,
          status: "cabinet_review",
          [`votes.${charKey}`]: { $exists: false },
        },
        {
          $set: { [`votes.${charKey}`]: vote, updatedAt: now },
          $inc: { [vote === "for" ? "votesFor" : "votesAgainst"]: 1 },
        }
      );
      if (voteResult.modifiedCount === 0) {
        return {
          status: 409,
          body: { error: "You have already voted on this cabinet bill." },
        };
      }

      recordAudit({
        source: "api",
        action: "vote.cast",
        category: "governance",
        subject: { type: "bill", id: bill._id.toString(), name: bill.title },
        refs: { billId: bill._id },
        meta: { vote, chamber: "cabinet_review", countryId },
        outcome: "ok",
      });

      return { status: 200, body: { message: `Vote recorded: ${vote}.` } };
    }

    const chamberType = bill.currentChamber === "joint" ? lowerKey : bill.currentChamber;
    // A concurrent bill has no single current chamber, so eligibility is "a member of
    // EITHER voting chamber". Resolved BEFORE the joint ternary above is consulted:
    // `currentChamber` is a display default on these bills, never the authority.
    //
    // `chamberOfficeTypes` carries the preset; the single-chamber lookup below did not
    // (a pre-existing drop — line 63 of this same function passes one), and
    // getOfficeTypeForChamber's own doc comment names TR 1953-vs-1979 as the reason the
    // parameter exists.
    //
    // The non-concurrent path keeps its exact single-value query shape, so no existing
    // path changes (and no single-element $in replaces an equality match).
    const chamberOfficeType = getOfficeTypeForChamber(countryId, chamberType, preset, config);
    if (!isConcurrent && !chamberOfficeTypes.includes(chamberOfficeType)) {
      return {
        status: 409,
        body: { error: "This bill does not belong to an active voting chamber." },
      };
    }
    const officeTypeFilter = isConcurrent ? { $in: chamberOfficeTypes } : chamberOfficeType;
    const official = await electedOfficialsCollection(db).findOne({
      characterId: character._id,
      officeType: officeTypeFilter,
      countryId,
    });
    if (!official) {
      const chamberLabel =
        config.legislature.lowerChamber.key === chamberType
          ? config.legislature.lowerChamber.shortName
          : (config.legislature.upperChamber?.shortName ?? "");
      return {
        status: 403,
        body: { error: `Only ${chamberLabel} members can vote on this bill.` },
      };
    }

    const weight = official.seatsHeld ?? 1;

    /**
     * Which map this voter writes into.
     *
     * Undefined for every non-concurrent status, where the existing branches decide.
     */
    const concurrentField = isConcurrent
      ? resolveBillVoteField(bill, {
          voterOfficeType: official.officeType,
          lowerOfficeType: chamberOfficeTypes[0],
        })
      : undefined;

    // ⚠️ Under `active_both` all three status flags above are false, so BOTH deadline
    // guards were skipped entirely and late votes were accepted until the engine
    // happened to close the bill. Nothing errored — this is the guard that was missing.
    if (isConcurrent) {
      const ended =
        concurrentField === "otherChamberVotes"
          ? isVotingDeadlinePassed(
              bill.otherChamberVotingEndsAt,
              now,
              bill.otherChamberVotingEndsOnTurn,
              currentTurn
            )
          : isVotingDeadlinePassed(bill.votingEndsAt, now, bill.votingEndsOnTurn, currentTurn);
      if (ended) {
        return { status: 409, body: { error: "Voting has ended for this bill." } };
      }
    }

    if (isOtherChamber || concurrentField === "otherChamberVotes") {
      const voteResult = await billsCollection(db).updateOne(
        // BOTH filters accept `active_both`: the upper voter reaches this branch and the
        // lower voter the one below, so teaching only one leaves half the chamber with
        // "this bill changed before your vote could be recorded".
        { _id: bill._id, status: isConcurrent ? "active_both" : "active_other" },
        buildEmbeddedVoteTallyUpdate({
          voteField: "otherChamberVotes",
          voteKey: charKey,
          vote,
          tallyFieldByVote: {
            for: "otherChamberVotesFor",
            against: "otherChamberVotesAgainst",
            abstain: "otherChamberVotesAbstain",
          },
          updatedAt: now,
          weight,
        })
      );
      if (voteResult.matchedCount === 0) {
        return {
          status: 409,
          body: { error: "This bill changed before your vote could be recorded." },
        };
      }
      await clearWhippedFromVote(
        db,
        "bills",
        bill._id,
        character._id,
        "otherChamberWhippedFromVote"
      );
    } else {
      const voteResult = await billsCollection(db).updateOne(
        {
          _id: bill._id,
          status: isConcurrent ? "active_both" : isJpOverride ? "override_shugiin" : "active",
        },
        buildEmbeddedVoteTallyUpdate({
          voteField: "votes",
          voteKey: charKey,
          vote,
          tallyFieldByVote: {
            for: "votesFor",
            against: "votesAgainst",
            abstain: "votesAbstain",
          },
          updatedAt: now,
          weight,
        })
      );
      if (voteResult.matchedCount === 0) {
        return {
          status: 409,
          body: { error: "This bill changed before your vote could be recorded." },
        };
      }
      await clearWhippedFromVote(db, "bills", bill._id, character._id);
    }

    recordAudit({
      source: "api",
      action: "vote.cast",
      category: "governance",
      subject: { type: "bill", id: bill._id.toString(), name: bill.title },
      refs: { billId: bill._id },
      meta: {
        vote,
        // Follows the VOTER's chamber: under active_both, isOtherChamber is false for
        // everyone, so every upper-chamber vote would be logged as an origin vote.
        chamber: isOtherChamber || concurrentField === "otherChamberVotes" ? "other" : "origin",
        weight,
        countryId,
      },
      outcome: "ok",
    });

    // Read from the VOTER's own map. Under active_both, isOtherChamber is false for
    // everyone, so an upper-chamber voter's prior vote was looked up in the lower map --
    // always absent -- and the policy shift re-fired every time they changed their vote.
    const votesInOtherChamber = isOtherChamber || concurrentField === "otherChamberVotes";
    // A whip may have written the recorded vote; only the member's own vote counts
    // as a prior vote. The snapshot was read with the bill, before clearWhippedFromVote.
    const previousVote = personalPreviousVote(
      votesInOtherChamber ? bill.otherChamberVotes?.[charKey] : bill.votes?.[charKey],
      votesInOtherChamber
        ? bill.otherChamberWhippedFromVote?.[charKey]
        : bill.whippedFromVote?.[charKey]
    );
    const ledgerEntry = bill.policyShiftLedger?.[charKey];
    if (
      bill.provisions?.some((p) => p.type === "reset_law") ||
      shouldApplyVoteShift(previousVote, ledgerEntry)
    ) {
      try {
        const applyShift = bill.provisions?.some((p) => p.type === "reset_law")
          ? (input: Parameters<typeof applyBillVotePolicyShift>[1]) =>
              applyV2BillVotePolicyShift(
                db,
                input,
                votesInOtherChamber ? "otherChamberVotes" : "votes"
              )
          : (input: Parameters<typeof applyBillVotePolicyShift>[1]) =>
              applyBillVotePolicyShift(db, input);
        await applyShift({
          collection: "bills",
          billId: bill._id,
          characterId: character._id,
          provisions: billVotePositions(bill.provisions ?? []),
          vote,
          currentPolicies: character.policies,
          ledgerEntry,
        });
      } catch (error) {
        logger.warn("policyShift", "Failed to apply policy shift from congress vote", {
          error,
          billId: bill._id.toString(),
        });
        if (bill.provisions?.some((p) => p.type === "reset_law"))
          return {
            status: 503,
            body: {
              error:
                "Your vote was recorded, but its policy position update is pending. Please retry your vote.",
            },
          };
      }
    }

    return { status: 200, body: { message: `Vote recorded: ${vote}.` } };
  }

  if (action === "veto_override_vote") {
    const { vote } = input;
    if (bill.status !== "veto_override") {
      return {
        status: 409,
        body: { error: "This bill is not currently in a veto override vote." },
      };
    }
    if (
      isVotingDeadlinePassed(
        bill.overrideVotingEndsAt,
        now,
        bill.overrideVotingEndsOnTurn,
        currentTurn
      )
    ) {
      return {
        status: 409,
        body: { error: "Override voting has ended for this bill." },
      };
    }

    const memberOfEither = await electedOfficialsCollection(db).findOne({
      characterId: character._id,
      officeType: { $in: chamberOfficeTypes },
      countryId,
    });
    if (!memberOfEither) {
      return {
        status: 403,
        body: { error: `Only ${config.legislature.name} members can vote on a veto override.` },
      };
    }

    const charKey = character._id.toString();
    const overrideWeight = memberOfEither.seatsHeld ?? 1;
    const voteResult = await billsCollection(db).updateOne(
      { _id: bill._id, status: "veto_override" },
      buildEmbeddedVoteTallyUpdate({
        voteField: "vetoOverrideVotes",
        voteKey: charKey,
        vote,
        tallyFieldByVote: {
          for: "vetoOverrideVotesFor",
          against: "vetoOverrideVotesAgainst",
        },
        updatedAt: now,
        weight: overrideWeight,
      })
    );
    if (voteResult.matchedCount === 0) {
      return {
        status: 409,
        body: { error: "This bill changed before your override vote could be recorded." },
      };
    }
    await clearWhippedFromVote(db, "bills", bill._id, character._id, "vetoOverrideWhippedFromVote");

    recordAudit({
      source: "api",
      action: "vote.cast",
      category: "governance",
      subject: { type: "bill", id: bill._id.toString(), name: bill.title },
      refs: { billId: bill._id },
      meta: { vote, chamber: "veto_override", weight: overrideWeight, countryId },
      outcome: "ok",
    });

    if (bill.provisions?.some((p) => p.type === "reset_law")) {
      try {
        await applyV2BillVotePolicyShift(
          db,
          {
            collection: "bills",
            billId: bill._id,
            characterId: character._id,
            provisions: billVotePositions(bill.provisions),
            vote,
            currentPolicies: character.policies,
            ledgerEntry: bill.policyShiftLedger?.[charKey],
          },
          "vetoOverrideVotes"
        );
      } catch (error) {
        logger.warn("policyShift", "Failed to apply policy shift from override vote", {
          error,
          billId: bill._id.toString(),
        });
        if (bill.provisions?.some((p) => p.type === "reset_law"))
          return {
            status: 503,
            body: {
              error:
                "Your vote was recorded, but its policy position update is pending. Please retry your vote.",
            },
          };
      }
    }

    return { status: 200, body: { message: `Override vote recorded: ${vote}.` } };
  }

  if (action === "cosponsor") {
    if (bill.sponsorId?.toString() === character._id.toString()) {
      return { status: 409, body: { error: "You are the sponsor." } };
    }
    if (
      (bill.coSponsors ?? []).some(
        (entry) => entry.characterId.toString() === character._id.toString()
      )
    ) {
      return { status: 409, body: { error: "You are already a co-sponsor." } };
    }
    if (!["active", "proposed"].includes(bill.status)) {
      return {
        status: 409,
        body: { error: "Cannot co-sponsor a bill that is no longer active." },
      };
    }
    const official = await electedOfficialsCollection(db).findOne({
      characterId: character._id,
      officeType: { $in: chamberOfficeTypes },
      countryId,
    });
    if (!official) {
      return {
        status: 403,
        body: { error: `Only ${config.legislature.name} members can co-sponsor.` },
      };
    }

    await billsCollection(db).updateOne(
      { _id: bill._id },
      {
        $push: { coSponsors: { characterId: character._id, characterName: character.name } },
        $set: { updatedAt: now },
      }
    );
    try {
      const { awardAchievement, awardAchievements } = await import("@/lib/achievements");
      const slugs = ["cosponsor"];
      const billParty = "party" in bill && typeof bill.party === "string" ? bill.party : undefined;
      const charParty = character.party;
      const isCrossParty =
        Boolean(billParty) &&
        Boolean(charParty) &&
        billParty !== "independent" &&
        charParty !== "independent" &&
        billParty !== charParty;
      if (isCrossParty) {
        slugs.push("bi_partisan");
      }
      if (slugs.length > 1 && typeof awardAchievements === "function") {
        await awardAchievements(new ObjectId(authUser.userId), slugs, character._id);
      } else {
        await awardAchievement(new ObjectId(authUser.userId), "cosponsor", character._id);
      }
    } catch (error) {
      logger.error("nationalBillActions", "Bill cosponsor achievement check failed", error, {
        error: "achievement_check_failed",
        operation: "bill_cosponsor_achievement",
        timestamp: new Date().toISOString(),
        details: error instanceof Error ? error.message : "Unknown error",
      });
    }
    return { status: 200, body: { message: `${character.name} added as co-sponsor.` } };
  }

  if (action === "uncosponsor") {
    const isCosponsor = (bill.coSponsors ?? []).some(
      (entry) => entry.characterId.toString() === character._id.toString()
    );
    if (!isCosponsor) {
      return { status: 409, body: { error: "You are not a co-sponsor of this bill." } };
    }
    if (!["active", "proposed"].includes(bill.status)) {
      return {
        status: 409,
        body: {
          error: "Cannot change co-sponsorship on a bill that is no longer in proposal or voting.",
        },
      };
    }

    await billsCollection(db).updateOne(
      { _id: bill._id },
      {
        $pull: { coSponsors: { characterId: character._id } },
        $set: { updatedAt: now },
      }
    );
    return { status: 200, body: { message: "Your co-sponsorship has been removed." } };
  }

  if (action === "withdraw") {
    if (bill.sponsorId?.toString() !== character._id.toString()) {
      return { status: 403, body: { error: "Only the sponsor can withdraw a bill." } };
    }
    if (bill.status !== "proposed" && bill.status !== "active") {
      return {
        status: 409,
        body: {
          error: "A bill can only be withdrawn while in proposal or initial voting stage.",
        },
      };
    }
    const withdrawn = await billsCollection(db).updateOne(
      { _id: bill._id, status: bill.status },
      { $set: { status: "withdrawn", updatedAt: now } }
    );
    if (withdrawn.matchedCount !== 1) {
      return { status: 409, body: { error: "The bill status changed. Please refresh." } };
    }
    if (
      countryHasFeature("ukLib", countryId) &&
      bill.category === "budget" &&
      bill.budgetFiscalYear != null
    ) {
      await reopenWithdrawnUKBudget(
        db,
        { fiscalYear: bill.budgetFiscalYear, billId: bill._id, proposedAt: bill.proposedAt },
        now
      );
    }

    await captureBillStatusChanged({
      db,
      billId: bill._id.toString(),
      fromStatus: bill.status,
      toStatus: "withdrawn",
      scope: "national",
      chamber: bill.currentChamber ?? bill.originChamber,
      category: bill.category,
      provisionFamily: bill.provisions?.[0]?.type,
      nationId: countryId,
      turn: currentTurn,
      iteration: gameState?.iteration,
    });

    recordAudit({
      source: "api",
      action: "bill.withdraw",
      category: "governance",
      subject: { type: "bill", id: bill._id.toString(), name: bill.title },
      refs: { billId: bill._id },
      meta: { countryId },
      outcome: "ok",
    });

    return { status: 200, body: { message: "Bill withdrawn." } };
  }

  if (action === "presidential_action") {
    const presOfficial = await electedOfficialsCollection(db).findOne({
      characterId: character._id,
      officeType: "president",
      countryId,
    });
    if (!presOfficial) {
      return {
        status: 403,
        body: { error: "Only the President can sign or veto bills." },
      };
    }
    const result = await executePresidentialBillAction(
      db,
      bill._id,
      character._id,
      input.decision,
      input.vetoMessage
    );
    if (!result.success) {
      return {
        status: result.error === "Bill not found" ? 404 : 409,
        body: { error: result.error },
      };
    }
    return { status: 200, body: { message: result.message } };
  }

  if (action === "filibuster") {
    if (!countryHasFeature("usLib", countryId)) {
      return {
        status: 400,
        body: { error: "Filibuster is only available in the US Senate." },
      };
    }

    if (bill.category === "appropriations") {
      return {
        status: 400,
        body: {
          error:
            "Appropriations omnibus bills are exempt from the Senate filibuster and pass by simple majority.",
        },
      };
    }

    // `active_both` is deliberately absent from the two flags below: a filibuster
    // parks the bill and restores `preFilibusterStatus`, which only models the
    // sequential statuses, and it would stall one chamber's clock while the other
    // kept running. Refused by name so the Senate is told why, rather than being
    // told the bill is not being voted on when it plainly is.
    if (bill.status === "active_both") {
      return {
        status: 409,
        body: {
          error:
            "A bill before both chambers at once cannot be filibustered — each chamber votes on its own clock.",
        },
      };
    }
    const isSenateOrigin = bill.status === "active" && bill.currentChamber === "senate";
    const isSenateOther = bill.status === "active_other" && bill.currentChamber === "senate";
    if (!isSenateOrigin && !isSenateOther) {
      return {
        status: 409,
        body: {
          error: "Filibuster can only be invoked on a bill actively being voted on in the Senate.",
        },
      };
    }

    const senateOfficial = await electedOfficialsCollection(db).findOne({
      characterId: character._id,
      officeType: "senate",
      countryId,
    });
    if (!senateOfficial) {
      return { status: 403, body: { error: "Only US Senators can invoke the filibuster." } };
    }

    const filibusterPolicy = await statePoliciesCollection<Document>(db).findOne({
      stateId: "federal",
      legislationTypeId: "senate_filibuster_rules",
    });
    if (filibusterPolicy && filibusterPolicy.effectDirection === -1) {
      return {
        status: 409,
        body: {
          error: "The filibuster has been abolished by Senate rules. Simple majority applies.",
        },
      };
    }

    const alreadyFilibustered = (bill.filibusterInvocations ?? []).some(
      (entry) => entry.characterId === character._id.toString()
    );
    if (alreadyFilibustered) {
      return { status: 409, body: { error: "You have already filibustered this bill." } };
    }

    const filibusterActionCost = 25;
    const filibusterNpiCost = 5;
    if ((character.actions ?? 0) < filibusterActionCost) {
      return {
        status: 409,
        body: {
          error: `You need at least ${filibusterActionCost} action points to invoke the filibuster.`,
        },
      };
    }
    if ((character.politicalInfluence ?? 0) < filibusterNpiCost) {
      return {
        status: 409,
        body: { error: `You need at least ${filibusterNpiCost} NPI to invoke the filibuster.` },
      };
    }

    // Statecraft lengthens (or, when weak, shortens) the filibuster delay by the
    // gentle ±20% efficacy band. Unmigrated characters use the neutral 1.0×.
    const filibusterDelayMs = Math.round(
      12 * 60 * 60 * 1000 * statMultiplier(character.stats?.statecraft ?? NEUTRAL_STAT)
    );
    const deadlineField = isSenateOther ? "otherChamberVotingEndsAt" : "votingEndsAt";
    // The lifecycle close query and vote gating both prefer the turn-number
    // deadline when it exists, so the turn field must move in lockstep with the
    // date — extending only the date made the promised 12h a no-op (#3199).
    const deadlineTurnField = isSenateOther ? "otherChamberVotingEndsOnTurn" : "votingEndsOnTurn";
    const filibusterDelayTurns = Math.max(1, Math.round(filibusterDelayMs / (60 * 60 * 1000)));
    const invocationRecord = {
      characterId: character._id.toString(),
      characterName: character.name,
      invokedAt: now,
    };

    const spendResult = await charactersCollection<Document>(db).updateOne(
      {
        _id: character._id,
        actions: { $gte: filibusterActionCost },
        politicalInfluence: { $gte: filibusterNpiCost },
      },
      {
        $inc: {
          actions: -filibusterActionCost,
          politicalInfluence: -filibusterNpiCost,
          // Use-growth: invoking the filibuster trains Statecraft (flushed each turn).
          ...(character.stats ? { "statXp.statecraft": USE_GROWTH_INCREMENT } : {}),
        },
      }
    );
    if (spendResult.modifiedCount === 0) {
      return {
        status: 409,
        body: { error: "Your actions or NPI changed before the filibuster could be processed." },
      };
    }

    const filibusterResult = await billsCollection(db).updateOne(
      {
        _id: bill._id,
        "filibusterInvocations.characterId": { $ne: character._id.toString() },
      },
      [
        {
          $set: {
            [deadlineField]: {
              $dateAdd: {
                startDate: { $ifNull: [`$${deadlineField}`, now] },
                unit: "millisecond",
                amount: filibusterDelayMs,
              },
            },
            // Legacy bills without a turn deadline keep relying on the date
            // fallback — only bump the turn field when it exists ($$REMOVE keeps
            // it absent rather than writing null).
            [deadlineTurnField]: {
              $cond: [
                { $isNumber: `$${deadlineTurnField}` },
                { $add: [`$${deadlineTurnField}`, filibusterDelayTurns] },
                "$$REMOVE",
              ],
            },
            updatedAt: now,
            filibusterInvocations: {
              $concatArrays: [{ $ifNull: ["$filibusterInvocations", []] }, [invocationRecord]],
            },
          },
        },
      ]
    );

    if (filibusterResult.modifiedCount === 0) {
      await charactersCollection<Document>(db).updateOne(
        { _id: character._id },
        { $inc: { actions: filibusterActionCost, politicalInfluence: filibusterNpiCost } }
      );
      return {
        status: 409,
        body: {
          error: "This bill's filibuster state changed before your action could be applied.",
        },
      };
    }

    if (bill.sponsorId) {
      const sponsorChar = await charactersCollection(db).findOne(
        { _id: bill.sponsorId },
        { projection: { userId: 1 } }
      );
      if (sponsorChar) {
        await createNotification({
          userId: sponsorChar.userId,
          type: "system",
          title: "Bill Filibustered",
          message: `Senator ${character.name} has filibustered "${bill.title}". The vote deadline has been extended by 12 hours and 3/5 of votes cast are now required to pass.`,
          metadata: { billId: bill._id.toString() },
        });
      }
    }

    recordAudit({
      source: "api",
      action: "bill.filibuster",
      category: "governance",
      subject: { type: "bill", id: bill._id.toString(), name: bill.title },
      refs: { billId: bill._id },
      meta: { countryId, delayMs: filibusterDelayMs },
      outcome: "ok",
    });

    return {
      status: 200,
      body: {
        message:
          "Filibuster invoked. Vote deadline extended 12 hours. This bill now needs 3/5 of votes cast to pass.",
      },
    };
  }

  return { status: 400, body: { error: "Invalid action." } };
}
