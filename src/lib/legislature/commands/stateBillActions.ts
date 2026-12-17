import { logger } from "@/lib/observability/logger";
import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import { applyV2BillVotePolicyShift } from "@/lib/legislature/v2VotePolicyShift";
import { billVotePositions } from "@/lib/legislature/votePositions";
import { northernIrelandAssemblyAllows } from "@/lib/countries/uk/northernIreland/service";
import { ObjectId, type Db } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import {
  getCountryConfig,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import { applyBillVotePolicyShift, shouldApplyVoteShift } from "@/lib/policyShift";
import { buildEmbeddedVoteTallyUpdate } from "@/lib/votes/embeddedVoteTally";

import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import { createNotification } from "@/lib/notifications";
import { finalizeStateBillEnactment } from "@/lib/turn/billLifecycle/regionalEngine";
import { generateBillSignedNews, generateBillVetoedNews } from "@/lib/news";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import type { LegislatureCommandResult } from "@/lib/legislature/commands/types";
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";

const OVERRIDE_VOTING_HOURS = 24;

function validateStateBillId(billId: string): LegislatureCommandResult | null {
  if (!ObjectId.isValid(billId)) {
    return { status: 400, body: { error: "Invalid bill id" } };
  }
  return null;
}

export async function castStateBillVote(
  db: Db,
  countryId: CountryId,
  stateId: string,
  billId: string,
  user: AuthUserWithCharacter,
  vote: "for" | "against" | "abstain"
): Promise<LegislatureCommandResult> {
  // `electedOfficials.state` and `stateBills.stateId` are stored uppercase
  // (e.g. "AZ"); callers may pass either case depending on URL formatting.
  // Normalize here so the same command works regardless.
  stateId = stateId.toUpperCase();
  if (!(await northernIrelandAssemblyAllows(db, countryId, stateId))) {
    return {
      status: 403,
      body: {
        error:
          "Northern Ireland's devolved institutions are suspended pending a ratified settlement.",
      },
    };
  }
  const now = new Date();
  const character = user.character;
  if (!character) {
    return { status: 400, body: { error: "No character found" } };
  }
  const invalidBillId = validateStateBillId(billId);
  if (invalidBillId) return invalidBillId;

  const countryConfig = getCountryConfig(countryId);
  const subNationalOffice = getSubNationalLegislatureKey(countryId);
  const official = await electedOfficialsCollection(db).findOne({
    officeType: subNationalOffice,
    state: stateId,
    characterId: character._id,
    countryId,
  });
  if (!official) {
    return {
      status: 403,
      body: {
        error: `You must hold ${countryConfig.subNationalChamber?.name ?? "State Senate"} seats in this region to vote`,
      },
    };
  }

  // One-party-state guard: banned parties cannot vote on state bills.
  // Reads runtime governmentType so a post-Stage-4 country's banned-party
  // restrictions lift immediately on conversion.
  const runtimeState = await getCountryState(db, countryId);
  if (runtimeState.governmentType === "onePartyState" && character.party) {
    const voterParty = await politicalPartiesCollection(db).findOne({
      sequentialId: parseInt(character.party, 10),
      countryId,
    });
    // RUNTIME shape, not `countryConfig` — see the note in `nationalBillActions`.
    if (isBannedParty({ governmentType: runtimeState.governmentType }, voterParty)) {
      return {
        status: 403,
        body: { error: "Banned parties cannot vote on legislation." },
      };
    }
  }

  const seatsHeld = official.seatsHeld ?? 1;
  const bill = await stateBillsCollection(db).findOne({
    _id: new ObjectId(billId),
    stateId,
  });
  if (!bill) {
    return { status: 404, body: { error: "Bill not found" } };
  }

  if (bill.status !== "active") {
    return { status: 400, body: { error: "Voting is not open for this bill" } };
  }

  const voteAcceptGameState = await gameStateCollection(db).findOne({ _id: "current" });
  const voteAcceptTurn = voteAcceptGameState?.currentTurn ?? 0;
  if (isVotingDeadlinePassed(bill.votingEndsAt, now, bill.votingEndsOnTurn, voteAcceptTurn)) {
    return { status: 400, body: { error: "Voting has ended" } };
  }

  const charId = character._id.toString();
  const updateResult = await stateBillsCollection(db).updateOne(
    { _id: bill._id, status: "active" },
    buildEmbeddedVoteTallyUpdate({
      voteField: "votes",
      voteKey: charId,
      vote,
      tallyFieldByVote: {
        for: "votesFor",
        against: "votesAgainst",
        abstain: "votesAbstain",
      },
      updatedAt: now,
      weight: seatsHeld,
    })
  );
  if (updateResult.matchedCount === 0) {
    return {
      status: 409,
      body: { error: "This bill changed before your vote could be recorded" },
    };
  }

  const previousVote = bill.votes?.[charId];
  const ledgerEntry = bill.policyShiftLedger?.[charId];
  if (
    bill.provisions?.some((p) => p.type === "reset_law") ||
    shouldApplyVoteShift(previousVote, ledgerEntry)
  ) {
    try {
      const applyShift = bill.provisions?.some((p) => p.type === "reset_law")
        ? (input: Parameters<typeof applyBillVotePolicyShift>[1]) =>
            applyV2BillVotePolicyShift(db, input, "votes")
        : (input: Parameters<typeof applyBillVotePolicyShift>[1]) =>
            applyBillVotePolicyShift(db, input);
      await applyShift({
        collection: "stateBills",
        billId: bill._id,
        characterId: character._id,
        provisions: billVotePositions(bill.provisions ?? []),
        vote,
        currentPolicies: character.policies,
        ledgerEntry,
      });
    } catch (error) {
      logger.warn("policyShift", "Failed to apply policy shift from state vote", {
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

  return { status: 200, body: { success: true, vote, seatsHeld } };
}

export async function castStateBillOverrideVote(
  db: Db,
  countryId: CountryId,
  stateId: string,
  billId: string,
  user: AuthUserWithCharacter,
  vote: "for" | "against"
): Promise<LegislatureCommandResult> {
  stateId = stateId.toUpperCase();
  if (!(await northernIrelandAssemblyAllows(db, countryId, stateId))) {
    return {
      status: 403,
      body: {
        error:
          "Northern Ireland's devolved institutions are suspended pending a ratified settlement.",
      },
    };
  }
  const character = user.character;
  if (!character) {
    return { status: 400, body: { error: "No character found" } };
  }
  const invalidBillId = validateStateBillId(billId);
  if (invalidBillId) return invalidBillId;

  const subNationalOffice = getSubNationalLegislatureKey(countryId);
  const official = await electedOfficialsCollection(db).findOne({
    officeType: subNationalOffice,
    state: stateId,
    characterId: character._id,
    countryId,
  });
  if (!official) {
    return {
      status: 403,
      body: {
        error: `You must hold ${getCountryConfig(countryId).subNationalChamber?.name ?? "State Senate"} seats in this region to vote`,
      },
    };
  }

  const seatsHeld = official.seatsHeld ?? 1;
  const bill = await stateBillsCollection(db).findOne({
    _id: new ObjectId(billId),
    stateId,
  });
  if (!bill) {
    return { status: 404, body: { error: "Bill not found" } };
  }

  const now = new Date();
  if (bill.status !== "veto_override") {
    return { status: 400, body: { error: "Override voting is not open for this bill" } };
  }
  const overrideAcceptGameState = await gameStateCollection(db).findOne({ _id: "current" });
  const overrideAcceptTurn = overrideAcceptGameState?.currentTurn ?? 0;
  if (
    isVotingDeadlinePassed(
      bill.overrideVotingEndsAt,
      now,
      bill.overrideVotingEndsOnTurn,
      overrideAcceptTurn
    )
  ) {
    return { status: 400, body: { error: "Override voting has ended" } };
  }

  const charId = character._id.toString();
  const updateResult = await stateBillsCollection(db).updateOne(
    { _id: bill._id, status: "veto_override" },
    buildEmbeddedVoteTallyUpdate({
      voteField: "overrideVotes",
      voteKey: charId,
      vote,
      tallyFieldByVote: {
        for: "overrideVotesFor",
        against: "overrideVotesAgainst",
      },
      updatedAt: now,
      weight: seatsHeld,
    })
  );
  if (updateResult.matchedCount === 0) {
    return {
      status: 409,
      body: { error: "This bill changed before your override vote could be recorded" },
    };
  }

  if (bill.provisions?.some((p) => p.type === "reset_law")) {
    try {
      await applyV2BillVotePolicyShift(
        db,
        {
          collection: "stateBills",
          billId: bill._id,
          characterId: character._id,
          provisions: billVotePositions(bill.provisions),
          vote,
          currentPolicies: character.policies,
          ledgerEntry: bill.policyShiftLedger?.[charId],
        },
        "overrideVotes"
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

  return { status: 200, body: { success: true, vote, seatsHeld } };
}

export async function takeStateBillGovernorAction(
  db: Db,
  countryId: CountryId,
  stateId: string,
  billId: string,
  user: AuthUserWithCharacter,
  action: "signed" | "vetoed",
  vetoMessage?: string
): Promise<LegislatureCommandResult> {
  return withSessionDb(db, (tx) =>
    takeStateBillGovernorActionInTransaction(
      tx,
      countryId,
      stateId,
      billId,
      user,
      action,
      vetoMessage
    )
  );
}

async function takeStateBillGovernorActionInTransaction(
  db: Db,
  countryId: CountryId,
  stateId: string,
  billId: string,
  user: AuthUserWithCharacter,
  action: "signed" | "vetoed",
  vetoMessage?: string
): Promise<LegislatureCommandResult> {
  // Regional bills go through the regional chief executive (governor / First
  // Minister / Minister-President / Premier) for assent whenever the office is
  // filled — across presidential AND parliamentary systems alike. When the
  // office is vacant (or none is seated), the vote-resolution phase
  // (resolveStateBillVoting) auto-enacts the bill instead of routing it here,
  // so there is no parliamentary carve-out at this stage.
  stateId = stateId.toUpperCase();
  if (!(await northernIrelandAssemblyAllows(db, countryId, stateId))) {
    return {
      status: 403,
      body: {
        error:
          "Northern Ireland's devolved institutions are suspended pending a ratified settlement.",
      },
    };
  }
  const character = user.character;
  if (!character) {
    return { status: 400, body: { error: "No character found" } };
  }
  const invalidBillId = validateStateBillId(billId);
  if (invalidBillId) return invalidBillId;

  // Country-aware authorization: the regional chief executive (UK FM, DE
  // Minister-President, JP governor, Mayor of London, …) may act. For an
  // NPP-held office, the holding party's authorized officer (state Chair/Vice,
  // or national Chair/Vice when the state party has neither) may act in their
  // stead — same delegation used by the office's Orders/Legislation tabs.
  const { getRegionalBillAssentTitleForState } = await import("@/lib/constants/countries");
  const { canManageOffice } = await import("@/lib/governorOffice/access");
  const canManage = await canManageOffice(db, countryId, stateId, character._id);
  if (!canManage) {
    return {
      status: 403,
      body: {
        error: `Only the ${getRegionalBillAssentTitleForState(countryId, stateId)} can take action on bills`,
      },
    };
  }

  const bill = await stateBillsCollection(db).findOne({
    _id: new ObjectId(billId),
    stateId,
  });
  if (!bill) {
    return { status: 404, body: { error: "Bill not found" } };
  }

  if (bill.status !== "passed") {
    return { status: 400, body: { error: "Bill is not awaiting Governor action" } };
  }

  const now = new Date();
  if (action === "signed") {
    // State budget hard gate (audit S6): reject the sign action up-front with a
    // clear error instead of letting an unfundable bill enact. The same gate
    // runs again inside finalizeStateBillEnactment as the safety net for every
    // other enactment path.
    if (bill.legislationTypeId || bill.provisions?.length) {
      const { validateStateBudgetImpact } = await import("@/lib/budget/validation");
      const budgetResult = await validateStateBudgetImpact(db, stateId, countryId, bill);
      if (!budgetResult.allowed) {
        const formatBudgetAmount = (amount: number) =>
          amount >= 1_000_000_000
            ? `${(amount / 1_000_000_000).toFixed(1)}B`
            : `${Math.round(amount / 1_000_000)}M`;
        const shortfall = Math.max(0, budgetResult.shortfall ?? 0);
        const headroom = Math.max(0, budgetResult.costAmount - shortfall);
        return {
          status: 400,
          body: {
            error: `Cannot sign: this bill has an annual cost of ${formatBudgetAmount(budgetResult.costAmount)}, but the state has ${formatBudgetAmount(headroom)} funding headroom. Shortfall: ${formatBudgetAmount(shortfall)}. Amounts are in the state budget currency.`,
          },
        };
      }
    }

    const signed = await stateBillsCollection(db).updateOne(
      { _id: bill._id, status: "passed" },
      {
        $set: {
          status: "enacted",
          governorAction: "signed",
          enactedAt: now,
          updatedAt: now,
        },
      }
    );

    if (signed.modifiedCount === 0) {
      return { status: 409, body: { error: "This bill already received a governor decision." } };
    }

    const gameState = await gameStateCollection(db).findOne({ _id: "current" });
    const currentTurn = gameState?.currentTurn ?? 1;
    await captureBillStatusChanged({
      db,
      billId: bill._id.toString(),
      fromStatus: bill.status,
      toStatus: "enacted",
      scope: "regional",
      chamber: "regional",
      category: bill.category,
      provisionFamily: bill.provisions?.[0]?.type,
      voteMargin: bill.votesFor - bill.votesAgainst,
      nationId: countryId,
      turn: currentTurn,
      iteration: gameState?.iteration,
    });
    const outcome = await finalizeStateBillEnactment(
      db,
      { ...bill, status: "enacted" },
      currentTurn
    );
    if (!outcome.enacted) {
      // Race safety net: the internal gate rejected between the pre-check above
      // and finalization. The bill is already marked failed with budgetRejection.
      return {
        status: 409,
        body: { error: "The state can no longer fund this bill, so it was not enacted." },
      };
    }

    if (bill.sponsorId) {
      const sponsor = await charactersCollection(db).findOne(
        { _id: bill.sponsorId },
        { projection: { userId: 1 } }
      );
      if (sponsor) {
        await afterCommit(db, () =>
          createNotification({
            userId: sponsor.userId,
            type: "bill_signed",
            title: "Bill Signed Into Law",
            message: `Your bill "${bill.title}" has been signed by the Governor and is now law.`,
            metadata: { billId: bill._id.toString(), stateId },
          })
        );
      }
    }

    // bill.sponsorName is the source of truth (set on creation): it's the
    // character name for member-sponsored bills, the NPP name for
    // governor-queued bills (sponsorId is null in that case).
    const sponsorName = bill.sponsorId
      ? ((
          await charactersCollection(db).findOne(
            { _id: bill.sponsorId },
            { projection: { name: 1 } }
          )
        )?.name ??
        bill.sponsorName ??
        "Unknown")
      : (bill.sponsorName ?? "Unknown");
    afterCommit(db, () => generateBillSignedNews(bill.title, sponsorName, "state", stateId)).catch(
      (error) =>
        logger.error("News", "Failed to generate state bill news", error, {
          billId: bill._id.toString(),
          stateId,
        })
    );

    return { status: 200, body: { success: true, action: "signed", statusText: "enacted" } };
  }

  const overrideVotingEndsAt = new Date(now.getTime() + OVERRIDE_VOTING_HOURS * 3_600_000);
  const vetoGameState = await gameStateCollection(db).findOne({ _id: "current" });
  const vetoTurn = vetoGameState?.currentTurn ?? 1;
  const overrideVotingEndsOnTurn = vetoTurn + OVERRIDE_VOTING_HOURS;
  const trimmedVetoMessage = vetoMessage?.trim();
  const vetoed = await stateBillsCollection(db).updateOne(
    { _id: bill._id, status: "passed" },
    {
      $set: {
        status: "veto_override",
        governorAction: "vetoed",
        overrideVotingStartedAt: now,
        overrideVotingEndsAt,
        overrideVotingEndsOnTurn,
        overrideVotesFor: 0,
        overrideVotesAgainst: 0,
        overrideVotes: {},
        ...(trimmedVetoMessage ? { vetoMessage: trimmedVetoMessage } : {}),
        vetoedByCharacterId: character._id,
        vetoedAtTurn: vetoTurn,
        updatedAt: now,
      },
    }
  );

  if (vetoed.modifiedCount === 0) {
    return { status: 409, body: { error: "This bill already received a governor decision." } };
  }

  await captureBillStatusChanged({
    db,
    billId: bill._id.toString(),
    fromStatus: bill.status,
    toStatus: "veto_override",
    scope: "regional",
    chamber: "regional",
    category: bill.category,
    provisionFamily: bill.provisions?.[0]?.type,
    nationId: countryId,
    turn: vetoTurn,
    iteration: vetoGameState?.iteration,
  });

  if (bill.sponsorId) {
    const sponsor = await charactersCollection(db).findOne(
      { _id: bill.sponsorId },
      { projection: { userId: 1 } }
    );
    if (sponsor) {
      await afterCommit(db, () =>
        createNotification({
          userId: sponsor.userId,
          type: "bill_vetoed",
          title: "Bill Vetoed",
          message: `Your bill "${bill.title}" has been vetoed by the Governor. Override voting is now open.`,
          metadata: { billId: bill._id.toString(), stateId },
        })
      );
    }
  }

  afterCommit(db, () => generateBillVetoedNews(bill.title, "state", stateId, countryId)).catch(
    (error) =>
      logger.error("News", "Failed to generate state veto news", error, {
        billId: bill._id.toString(),
        stateId,
      })
  );

  return {
    status: 200,
    body: {
      success: true,
      action: "vetoed",
      statusText: "veto_override",
      overrideVotingEndsAt: overrideVotingEndsAt.toISOString(),
    },
  };
}
