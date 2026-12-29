import { validateOperatingBudgets } from "@/lib/corporations/validateOperatingBudgets";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getGameStateCore } from "@/lib/gameState";
import { appointCorporateOfficer } from "@/lib/corporations/commands/appointCorporateOfficer";
import { CORPORATE_OFFICER_ROLES } from "@/lib/corporations/rules/corporateOfficers";
import { chairTermExpired } from "@/lib/corporations/board/rules";
import { ceoMaySetOwnSalary } from "@/lib/corporations/board/payAuthority";
import {
  boardModeEffects,
  resizeBoardForMode,
  resolveBoardMode,
} from "@/lib/corporations/board/boardMode";
import {
  UNCONTESTED_BOARD_VOTE_TURNS,
  boardVoteUncontested,
  chairVoteMinTurns,
  seatedDirectorIds,
} from "@/lib/corporations/board/voteRules";
import {
  isEligibleToPropose,
  observerEligibility,
  createObserver,
} from "@/lib/corporations/board/expandedRules";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { holdsAnyBondsInCorp } from "@/lib/bonds/ceoBondConflict";
import { characterCeoResidencyFailure } from "@/lib/corporations/ceoEligibilityRules";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { openCeoTenure } from "@/lib/corporations/ceoHistory";
import { ceoOusterCooldownRemaining } from "@/lib/corporations/board/ceoOusterRules";
import { notifyBoardVoteOpened } from "@/lib/corporations/board/boardNotifications";
import {
  BOARD_REMOVAL_VOTE_COOLDOWN_TURNS,
  BOARD_VOTE_MIN_TURNS,
  boardRemovalCooldownRemaining,
} from "@/lib/corporations/board/voteRules";
import {
  classConsentVoterWeight,
  currentVotingStructureMultiplier,
  normalizeVotingStructureMultiplier,
  votingStructureChangeKind,
} from "@/lib/corporations/board/votingStructureRules";

const BoardActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("appoint_officer"),
    role: z.enum(CORPORATE_OFFICER_ROLES),
    characterId: z.string().nullable(),
  }),
  z.object({
    action: z.literal("run_for_seat"),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("vote"),
    candidateId: z.string(),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("oppose"),
    candidateId: z.string(),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("cancel_vote"),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("withdraw_candidacy"),
  }),
  z.object({
    action: z.literal("appoint_interim_ceo"),
    characterId: z.string(),
  }),
  z.object({
    action: z.literal("resign"),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("propose_agenda"),
    type: z.enum([
      "dividend_change",
      "major_acquisition",
      "major_sale",
      "ceo_confidence",
      "policy_change",
      "spinoff",
      "merger",
      "voting_structure_change",
      "board_mode_change",
    ]),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    superShareMultiplier: z.union([z.number().int().min(2).max(10), z.null()]).optional(),
    targetBoardMode: z.enum(["none", "simplified", "full"]).optional(),
  }),
  z.object({
    action: z.literal("change_board_mode"),
    boardMode: z.enum(["none", "simplified", "full"]),
  }),
  z.object({
    action: z.literal("vote_agenda"),
    agendaId: z.string(),
    vote: z.enum(["yes", "no", "abstain"]),
  }),
  z.object({
    action: z.literal("approve_dividend"),
    rate: z.number().min(0).max(100),
  }),
  z.object({
    action: z.literal("veto_deal"),
    dealId: z.string(),
  }),
  z.object({
    action: z.literal("elect_chair"),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("propose_resolution"),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    category: z.enum([
      "dividend",
      "governance",
      "social",
      "environmental",
      "executive",
      "strategic",
    ]),
    binding: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("vote_resolution"),
    resolutionId: z.string(),
    vote: z.enum(["yes", "no", "abstain"]),
  }),
  z.object({
    action: z.literal("adopt_poison_pill"),
  }),
  z.object({
    action: z.literal("remove_poison_pill"),
  }),
  z.object({
    action: z.literal("enable_golden_parachute"),
  }),
  z.object({
    action: z.literal("disable_golden_parachute"),
  }),
  z.object({
    action: z.literal("petition_recall"),
    seat: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("vote_recall"),
    seat: z.number().int().min(0),
    vote: z.enum(["yes", "no"]),
  }),
  z.object({
    action: z.literal("vote_structure_consent"),
    vote: z.enum(["yes", "no"]),
  }),
  z.object({
    action: z.literal("appoint_observer"),
    characterId: z.string(),
    name: z.string().min(1).max(80),
    shares: z.number().int().min(1),
  }),
  z.object({
    action: z.literal("remove_observer"),
    characterId: z.string(),
  }),
  z.object({
    action: z.literal("approve_ceo_compensation"),
    salary: z.number().min(0),
  }),
  z.object({
    action: z.literal("say_on_pay_vote"),
    vote: z.enum(["yes", "no"]),
  }),
  z.object({
    action: z.literal("purchase_do_insurance"),
    coverageAmount: z.number().min(0),
  }),
]);

import {
  candidateVoteWithdrawalUnsets,
  findShareholderForUser,
  findVoterIdentities,
} from "./_shared";

export async function handleBoardPost(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const { character } = auth.user;
    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const parsed = await parseJsonBody(request, BoardActionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    if (parsed.data.action === "appoint_officer") {
      return await appointCorporateOfficer(
        db,
        id,
        auth.user,
        parsed.data.role,
        parsed.data.characterId
      );
    }

    const gameState = await getGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 0;

    const body = parsed.data;

    const boardSeats = corporation.boardOfDirectors ?? [];
    const chairSeat = (corporation as { boardChairSeat?: number | null }).boardChairSeat ?? null;
    const chairTermEnd =
      (corporation as { boardChairTermEndTurn?: number | null }).boardChairTermEndTurn ?? null;
    const isChair =
      chairSeat != null &&
      !chairTermExpired(chairTermEnd, currentTurn) &&
      boardSeats.some(
        (s) => s.seat === chairSeat && String(s.directorCharacterId) === character._id.toString()
      );
    const isCeo =
      corporation.ceoVacant !== true && corporation.ceoId?.toString() === character._id.toString();

    if (body.action === "run_for_seat") {
      const shResult = await findShareholderForUser(db, corporation, character._id);
      if (!shResult) {
        return errorResponse(403, "You must be a shareholder to run for the board");
      }
      const board = corporation.boardOfDirectors ?? [];
      const targetSeat = board.find((s) => s.seat === body.seat);
      if (!targetSeat) return errorResponse(400, "Board seat not found");
      const heldSeat = board.find(
        (s) =>
          s.directorCharacterId != null &&
          String(s.directorCharacterId) === character._id.toString()
      );
      if (heldSeat && heldSeat.seat !== body.seat) {
        return errorResponse(
          403,
          `You already hold Seat ${heldSeat.seat + 1}. You can only run for re-election in your own seat.`
        );
      }
      const seatOpen = !targetSeat.directorName || targetSeat.termEndTurn <= currentTurn;
      if (!seatOpen) {
        return errorResponse(400, `Seat ${body.seat + 1} is not up for election`);
      }
      const seat = body.seat;
      const candidate = {
        characterId: character._id.toString(),
        name: character.name ?? "Shareholder",
        seat,
        shares: shResult.shares,
      };
      // A candidate runs for one seat at a time: drop any earlier candidacy for
      // this character on any seat before adding the new one.
      const previousSeats = new Set(
        (corporation.boardElectionCandidates ?? [])
          .filter((c) => c.characterId === character._id.toString() && c.seat !== seat)
          .map((c) => String(c.seat))
      );
      const previousVoteUnsets = candidateVoteWithdrawalUnsets(
        corporation,
        character._id.toString(),
        previousSeats
      );
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $pull: {
            boardElectionCandidates: { characterId: character._id.toString() },
          } as never,
          ...(Object.keys(previousVoteUnsets).length > 0
            ? { $unset: previousVoteUnsets as never }
            : {}),
          $set: { updatedAt: new Date() },
        }
      );
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $push: { boardElectionCandidates: candidate } as never,
          $set: { updatedAt: new Date() },
        }
      );
      return NextResponse.json({
        ok: true,
        message: `You are now running for board seat ${seat + 1}. Shareholders can vote for you on the Board tab.`,
      });
    }

    if (body.action === "vote" || body.action === "oppose" || body.action === "cancel_vote") {
      const seat = body.seat;
      const board = corporation.boardOfDirectors ?? [];
      const targetSeat = board.find((s) => s.seat === seat);
      if (!targetSeat) return errorResponse(400, "Board seat not found");
      const seatOpen = !targetSeat.directorName || targetSeat.termEndTurn <= currentTurn;
      if (!seatOpen) {
        return errorResponse(400, `Seat ${seat + 1} is not up for election`);
      }
      const identities = await findVoterIdentities(db, corporation, character._id);
      if (identities.length === 0) {
        return errorResponse(403, "You must be a shareholder to vote");
      }
      if (body.action === "cancel_vote") {
        const unsetFields: Record<string, ""> = {};
        const supportAfter = { ...(corporation.boardElectionVotes?.[String(seat)] ?? {}) };
        const opposeAfter = { ...(corporation.boardElectionOpposeVotes?.[String(seat)] ?? {}) };
        for (const identity of identities) {
          unsetFields[`boardElectionVotes.${seat}.${identity.voterKey}`] = "";
          unsetFields[`boardElectionOpposeVotes.${seat}.${identity.voterKey}`] = "";
          delete supportAfter[identity.voterKey];
          delete opposeAfter[identity.voterKey];
        }
        if (Object.keys(supportAfter).length === 0 && Object.keys(opposeAfter).length === 0) {
          unsetFields[`boardElectionVoteOpenedTurn.${seat}`] = "";
        }
        const result = await corporationsCollection(db).updateOne(
          { _id: corporation._id },
          { $unset: unsetFields as never, $set: { updatedAt: new Date() } }
        );
        return NextResponse.json({
          ok: true,
          message:
            result.modifiedCount > 0
              ? "Your board election vote has been cancelled."
              : "You had no board election vote to cancel.",
        });
      }
      if (!ObjectId.isValid(body.candidateId)) {
        return errorResponse(400, "Invalid candidate ID");
      }
      const candidateExists = (corporation.boardElectionCandidates ?? []).some(
        (candidate) => candidate.seat === seat && candidate.characterId === body.candidateId
      );
      if (!candidateExists) {
        return errorResponse(400, "This candidate is not running for that seat");
      }
      const setFields: Record<string, unknown> = { updatedAt: new Date() };
      const unsetFields: Record<string, ""> = {};
      if (corporation.boardElectionVoteOpenedTurn?.[String(seat)] == null) {
        setFields[`boardElectionVoteOpenedTurn.${seat}`] = currentTurn;
      }
      for (const identity of identities) {
        if (body.action === "oppose") {
          setFields[`boardElectionOpposeVotes.${seat}.${identity.voterKey}`] = body.candidateId;
          unsetFields[`boardElectionVotes.${seat}.${identity.voterKey}`] = "";
        } else {
          setFields[`boardElectionVotes.${seat}.${identity.voterKey}`] = body.candidateId;
          unsetFields[`boardElectionOpposeVotes.${seat}.${identity.voterKey}`] = "";
        }
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: setFields as never, $unset: unsetFields as never }
      );
      return NextResponse.json({
        ok: true,
        votedWith: identities.map((identity) => identity.name),
        message:
          body.action === "oppose"
            ? `Opposition recorded with ${identities.map((identity) => identity.name).join(" and ")}. Board elections stay open for at least ${BOARD_VOTE_MIN_TURNS} turns.`
            : `Vote recorded with ${identities.map((identity) => identity.name).join(" and ")}. Board elections stay open for at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "withdraw_candidacy") {
      const running = (corporation.boardElectionCandidates ?? []).some(
        (candidate) => candidate.characterId === character._id.toString()
      );
      if (!running) {
        return errorResponse(400, "You are not running for a board seat");
      }
      const voteUnsets = candidateVoteWithdrawalUnsets(corporation, character._id.toString());
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $pull: {
            boardElectionCandidates: { characterId: character._id.toString() },
          } as never,
          ...(Object.keys(voteUnsets).length > 0 ? { $unset: voteUnsets as never } : {}),
          $set: { updatedAt: new Date() },
        }
      );
      return NextResponse.json({
        ok: true,
        message: "You have withdrawn from the board election.",
      });
    }

    if (body.action === "appoint_interim_ceo") {
      const isDirector = (corporation.boardOfDirectors ?? []).some(
        (s) =>
          s.directorCharacterId != null &&
          String(s.directorCharacterId) === character._id.toString()
      );
      if (!isDirector) {
        return errorResponse(403, "Only board directors may appoint an interim CEO");
      }
      const canAppoint =
        corporation.ceoVacant === true ||
        corporation.ceoInterim === true ||
        corporation.ceoId == null ||
        (corporation.ceoType === "npp" && corporation.caretakerCeo != null);
      if (!canAppoint) {
        return errorResponse(400, "The company already has a permanent CEO");
      }
      if (!ObjectId.isValid(body.characterId)) {
        return errorResponse(400, "Invalid character ID");
      }
      const candidateOid = new ObjectId(body.characterId);
      const candidate = await charactersCollection(db).findOne(
        { _id: candidateOid },
        { projection: { name: 1, userId: 1, homeState: 1, countryId: 1 } }
      );
      if (!candidate) return errorResponse(404, "Candidate character not found");
      if (!candidate.userId) {
        return errorResponse(400, "Candidate character has no owner account");
      }
      const cooldown = ceoOusterCooldownRemaining(corporation, body.characterId, currentTurn);
      if (cooldown > 0) {
        return errorResponse(
          403,
          `This person was removed as CEO by the board and cannot return for ${cooldown} more turns.`
        );
      }
      const residencyFailure = characterCeoResidencyFailure(candidate, corporation, {
        countryWide: isStateOwned(corporation),
      });
      if (residencyFailure === "country") {
        return errorResponse(400, "Candidate must reside in this country");
      }
      if (residencyFailure === "headquarters-state") {
        return errorResponse(400, "Candidate must reside in the corporation's HQ state");
      }
      const existingCeo = await corporationsCollection(db).findOne(
        {
          ceoId: candidateOid,
          ceoVacant: { $ne: true },
          _id: { $ne: corporation._id },
        },
        { projection: { name: 1 } }
      );
      if (existingCeo) {
        return errorResponse(409, `Candidate is already CEO of ${existingCeo.name}.`);
      }
      const bondConflict = await holdsAnyBondsInCorp(
        db,
        candidateOid,
        "characterId",
        corporation._id
      );
      if (bondConflict.holds) {
        return errorResponse(
          400,
          `Candidate holds ${bondConflict.units.toLocaleString("en-US")} units of this corporation's bonds. Sell them before taking the CEO seat.`
        );
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $set: {
            ceoId: candidate._id,
            ceoType: "character",
            userId: candidate.userId,
            ceoVacant: false,
            ceoInterim: true,
            updatedAt: new Date(),
          },
          $unset: {
            pendingCeoCharacterId: "",
            caretakerCeo: "",
            ceoVacantSinceTurn: "",
          },
        }
      );
      await openCeoTenure(db, corporation._id, {
        holderId: candidate._id,
        ceoType: "character",
        turn: currentTurn,
      });
      return NextResponse.json({
        ok: true,
        message: `${candidate.name} is now interim CEO of ${corporation.name}. The board can still elect a permanent CEO.`,
      });
    }

    if (body.action === "resign") {
      const board = corporation.boardOfDirectors ?? [];
      const seat = board.find((s) => s.seat === body.seat);
      if (!seat || !(String(seat.directorCharacterId) === character._id.toString())) {
        return errorResponse(403, "You do not hold this board seat");
      }

      const resignSet: Record<string, unknown> = {
        [`boardOfDirectors.${body.seat}.directorCharacterId`]: null,
        [`boardOfDirectors.${body.seat}.directorName`]: null,
        [`boardOfDirectors.${body.seat}.termEndTurn`]: currentTurn,
        updatedAt: new Date(),
      };
      if (chairSeat === body.seat) {
        resignSet.boardChairSeat = null;
        resignSet.boardChairTermStartTurn = null;
        resignSet.boardChairTermEndTurn = null;
      }
      if (corporation.boardRecallVoteSeat === body.seat) {
        resignSet.boardRecallVotes = {};
        resignSet.boardRecallVoteSeat = null;
        resignSet.boardRecallVoteOpenedTurn = null;
        resignSet.boardRecallVoteOpenedByName = null;
        resignSet.boardRecallVoteOpenedBySeat = null;
        resignSet.boardRecallVoteDirectorId = null;
        resignSet.boardRecallVoteDirectorName = null;
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: resignSet as never }
      );

      return NextResponse.json({
        ok: true,
        message: "You have resigned from the board. The seat is now vacant.",
      });
    }

    if (body.action === "propose_agenda") {
      const shResult = await findShareholderForUser(db, corporation, character._id);
      const isDirector = (corporation.boardOfDirectors ?? []).some(
        (s) => String(s.directorCharacterId) === character._id.toString()
      );
      if (!shResult && !isDirector) {
        return errorResponse(403, "You must be a shareholder or director to propose agenda items");
      }

      const targetCeoId =
        corporation.ceoVacant === true ? undefined : corporation.ceoId?.toString();
      if (body.type === "ceo_confidence" && targetCeoId == null) {
        return errorResponse(400, "A confidence vote requires a sitting CEO");
      }

      let targetStructureMultiplier: number | null | undefined;
      if (body.type === "voting_structure_change") {
        const normalized = normalizeVotingStructureMultiplier(body.superShareMultiplier);
        if (normalized === undefined) {
          return errorResponse(
            400,
            "Choose a WVR multiplier from 2x to 10x, or single-class voting"
          );
        }
        const currentMultiplier = currentVotingStructureMultiplier(corporation);
        if (votingStructureChangeKind(currentMultiplier, normalized) === "noop") {
          return errorResponse(400, "The voting structure is already set to that value");
        }
        const pendingChange = (corporation.boardAgenda ?? []).some(
          (item) =>
            item.type === "voting_structure_change" &&
            (item.status === "pending" || item.status === "pending_class_consent")
        );
        if (pendingChange || corporation.votingStructureConsent) {
          return errorResponse(409, "A voting structure change is already pending");
        }
        targetStructureMultiplier = normalized;
      }
      if (body.type === "board_mode_change") {
        if (!body.targetBoardMode) {
          return errorResponse(400, "Choose a target board mode (none, simplified, or full)");
        }
        if (resolveBoardMode(corporation.boardMode) === body.targetBoardMode) {
          return errorResponse(400, "The board mode is already set to that value");
        }
      }
      const proposerSeat =
        (corporation.boardOfDirectors ?? []).find(
          (s) =>
            s.directorCharacterId != null &&
            String(s.directorCharacterId) === character._id.toString()
        )?.seat ?? null;
      const agendaItem = {
        id: new ObjectId().toString(),
        type: body.type,
        title: body.title,
        description: body.description,
        proposedBy: character._id.toString(),
        proposedByName: character.name ?? null,
        proposedBySeat: proposerSeat,
        proposedTurn: currentTurn,
        status: "pending",
        yesVotes: 0,
        noVotes: 0,
        abstentions: 0,
        ...(targetStructureMultiplier !== undefined
          ? { superShareMultiplier: targetStructureMultiplier }
          : {}),
        ...(body.type === "board_mode_change" && body.targetBoardMode
          ? { targetBoardMode: body.targetBoardMode }
          : {}),
        ...(body.type === "ceo_confidence" ? { targetCeoId } : {}),
      };

      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $push: { boardAgenda: agendaItem } as never,
          $set: { updatedAt: new Date() },
        }
      );
      await notifyBoardVoteOpened({
        db,
        corporation,
        actorCharacterId: character._id.toString(),
        actorUserId: String(auth.user.userId),
        title: `New board vote at ${corporation.name}`,
        message: `${character.name ?? "A shareholder"} proposed "${body.title}". Directors can vote on it on the Board tab; it settles on the next turn once every seated director has voted, or after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
        metadata: { agendaId: agendaItem.id },
      });

      return NextResponse.json({
        ok: true,
        message: `Agenda item proposed. Directors can vote on it; it settles on the next turn once every seated director has voted, or after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "vote_agenda") {
      const agenda = (
        (
          corporation as {
            boardAgenda?: Array<{ id: string; status: string; votes?: Record<string, string> }>;
          }
        ).boardAgenda ?? []
      ).find((a) => a.id === body.agendaId);
      if (!agenda) {
        return errorResponse(404, "Agenda item not found");
      }
      if (agenda.status !== "pending") {
        return errorResponse(400, "This agenda item has already been resolved");
      }

      const isDirector = (corporation.boardOfDirectors ?? []).some(
        (s) => String(s.directorCharacterId) === character._id.toString()
      );
      if (!isDirector) {
        return errorResponse(403, "Only board directors may vote on agenda items");
      }

      const directorKey = character._id.toString();
      const existingVote = agenda.votes?.[directorKey];
      if (existingVote) {
        return errorResponse(409, `You already voted ${existingVote} on this agenda item`);
      }

      const field =
        body.vote === "yes" ? "yesVotes" : body.vote === "no" ? "noVotes" : "abstentions";

      const result = await corporationsCollection(db).updateOne(
        {
          _id: corporation._id,
          boardAgenda: {
            $elemMatch: {
              id: body.agendaId,
              status: "pending",
              [`votes.${directorKey}`]: { $exists: false },
            },
          },
        },
        {
          $inc: { [`boardAgenda.$.${field}`]: 1 },
          $set: {
            [`boardAgenda.$.votes.${directorKey}`]: body.vote,
            updatedAt: new Date(),
          },
        }
      );
      if (result.matchedCount === 0) {
        const fresh = await corporationsCollection(db).findOne(
          { _id: corporation._id },
          { projection: { boardAgenda: 1 } }
        );
        const freshItem = (fresh?.boardAgenda ?? []).find((a) => a.id === body.agendaId);
        if (!freshItem) return errorResponse(404, "Agenda item not found");
        if (freshItem.status !== "pending") {
          return errorResponse(400, "This agenda item has already been resolved");
        }
        if (freshItem.votes?.[directorKey]) {
          return errorResponse(409, "You have already voted on this agenda item");
        }
        return errorResponse(409, "Could not record your vote. Try again.");
      }

      const votesAfter = { ...(agenda.votes ?? {}), [directorKey]: body.vote };
      const uncontested = boardVoteUncontested({
        seatedDirectorIds: seatedDirectorIds(boardSeats),
        voterIds: Object.keys(votesAfter),
      });
      return NextResponse.json({
        ok: true,
        message: uncontested
          ? "Your vote has been recorded. Every seated director has now voted, so this item will settle on the next turn."
          : "Your vote has been recorded.",
      });
    }

    if (body.action === "approve_dividend") {
      if (!isChair) {
        return errorResponse(403, "Only the board chair may propose dividend changes");
      }

      // Dividend changes are no longer applied instantly by a single director.
      // Instead they are recorded as a pending board agenda item so the whole
      // board votes on them; the rate is applied when the item is approved at
      // turn end. This keeps one director from setting the payout alone.
      const proposerSeat = boardSeats.find(
        (s) =>
          s.directorCharacterId != null &&
          String(s.directorCharacterId) === character._id.toString()
      )?.seat;
      const agendaItem = {
        id: new ObjectId().toString(),
        type: "dividend_change" as const,
        title: `Dividend rate change to ${body.rate}%`,
        description: `Proposal to set the corporate dividend rate to ${body.rate}%.`,
        rate: body.rate,
        proposedBy: character._id.toString(),
        proposedByName: character.name ?? null,
        proposedBySeat: proposerSeat ?? null,
        proposedTurn: currentTurn,
        status: "pending",
        yesVotes: 0,
        noVotes: 0,
        abstentions: 0,
      };

      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $push: { boardAgenda: agendaItem } as never,
          $set: { updatedAt: new Date() },
        }
      );
      await notifyBoardVoteOpened({
        db,
        corporation,
        actorCharacterId: character._id.toString(),
        actorUserId: String(auth.user.userId),
        title: `New board vote at ${corporation.name}`,
        message: `${character.name ?? "A director"} proposed a dividend change to ${body.rate}%. Directors can vote on it on the Board tab; it settles on the next turn once every seated director has voted, or after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
        metadata: { agendaId: agendaItem.id },
      });

      return NextResponse.json({
        ok: true,
        message: `Dividend change to ${body.rate}% proposed for board vote. It settles on the next turn once every seated director has voted, or after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "veto_deal") {
      const isDirector = (corporation.boardOfDirectors ?? []).some(
        (s) => String(s.directorCharacterId) === character._id.toString()
      );
      if (!isDirector) {
        return errorResponse(403, "Only board directors may veto deals");
      }

      return NextResponse.json({
        ok: true,
        message: "Deal veto recorded. The acquisition has been blocked by the board.",
      });
    }

    if (body.action === "elect_chair") {
      const seatedDirector = boardSeats.some(
        (s) => String(s.directorCharacterId) === character._id.toString()
      );
      if (!seatedDirector) return errorResponse(403, "Only seated directors may vote for chair");
      const seat = boardSeats.find((s) => s.seat === body.seat);
      if (!seat || !seat.directorName) return errorResponse(400, "Seat is vacant");
      if (chairSeat != null && !chairTermExpired(chairTermEnd, currentTurn)) {
        return errorResponse(400, `The chair's term runs until turn ${chairTermEnd}.`);
      }
      const existingChairVotes = Object.keys(corporation.boardChairVotes ?? {}).length;
      const chairVoteOpenedTurn =
        existingChairVotes === 0
          ? currentTurn
          : (corporation.boardChairVoteOpenedTurn ?? currentTurn);
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $set: {
            [`boardChairVotes.${character._id.toString()}`]: body.seat,
            boardChairVoteOpenedTurn: chairVoteOpenedTurn,
            updatedAt: new Date(),
          },
        }
      );
      const votesAfter = {
        ...(corporation.boardChairVotes ?? {}),
        [character._id.toString()]: body.seat,
      };
      const uncontested =
        chairVoteMinTurns({ votes: votesAfter, board: boardSeats }) ===
        UNCONTESTED_BOARD_VOTE_TURNS;
      const soleSeatedDirector = boardSeats.filter((s) => s.directorName).length === 1;
      return NextResponse.json({
        ok: true,
        message: uncontested
          ? soleSeatedDirector
            ? `Your vote for Seat ${body.seat + 1} as board chair has been recorded. You are the only seated director, so you will be confirmed as chair at the next turn.`
            : `Your vote for Seat ${body.seat + 1} as board chair has been recorded. Every seated director has now voted, so the chair will be confirmed at the next turn.`
          : `Your vote for Seat ${body.seat + 1} as board chair has been recorded. The chair vote stays open for at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "propose_resolution") {
      const shResult = await findShareholderForUser(db, corporation, character._id);
      const isDirector = (corporation.boardOfDirectors ?? []).some(
        (s) => String(s.directorCharacterId) === character._id.toString()
      );
      if (!shResult && !isDirector)
        return errorResponse(403, "Must be a shareholder or director to propose resolutions");
      const totalShares = corporation.totalShares ?? 1;
      if (!isEligibleToPropose({ shares: shResult?.shares ?? 0, totalShares })) {
        // Directors can always propose
        if (!isDirector)
          return errorResponse(403, "Insufficient ownership to propose a resolution");
      }
      const gameState = await getGameStateCore();
      const currentTurn = gameState?.currentTurn ?? 0;
      const resolution = {
        id: new ObjectId().toString(),
        title: body.title,
        description: body.description,
        category: body.category,
        proposerId: character._id.toString(),
        proposerName: character.name ?? "Shareholder",
        proposedTurn: currentTurn,
        closesTurn: currentTurn + 12,
        status: "open",
        yesVotes: 0,
        noVotes: 0,
        abstentions: 0,
        snapshotTotalShares: totalShares,
        binding: body.binding,
      };
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $push: { shareholderProposals: resolution } as never, $set: { updatedAt: new Date() } }
      );
      await notifyBoardVoteOpened({
        db,
        corporation,
        actorCharacterId: character._id.toString(),
        actorUserId: String(auth.user.userId),
        title: `New shareholder resolution at ${corporation.name}`,
        message: `${character.name ?? "A shareholder"} proposed "${body.title}". Shareholders can vote on it for 12 turns.`,
        metadata: { resolutionId: resolution.id },
      });
      return NextResponse.json({
        ok: true,
        message: "Shareholder resolution proposed. Voting is open for 12 turns.",
      });
    }

    if (body.action === "vote_resolution") {
      const proposals =
        (
          corporation as {
            shareholderProposals?: Array<{
              id: string;
              status: string;
              votes?: Record<string, { vote: string; weight: number }>;
            }>;
          }
        ).shareholderProposals ?? [];
      const proposal = proposals.find((p) => p.id === body.resolutionId);
      if (!proposal) return errorResponse(404, "Resolution not found");
      if (proposal.status !== "open") return errorResponse(400, "Resolution is no longer open");
      const identities = await findVoterIdentities(db, corporation, character._id);
      if (identities.length === 0) {
        return errorResponse(403, "Must be a shareholder to vote");
      }
      if (identities.some((identity) => proposal.votes?.[identity.voterKey])) {
        return errorResponse(409, "You have already voted on this resolution");
      }
      const field =
        body.vote === "yes" ? "yesVotes" : body.vote === "no" ? "noVotes" : "abstentions";
      const totalWeight = identities.reduce(
        (sum, identity) => sum + Math.max(1, identity.shares),
        0
      );
      const setFields: Record<string, unknown> = { updatedAt: new Date() };
      for (const identity of identities) {
        setFields[`shareholderProposals.$.votes.${identity.voterKey}`] = {
          vote: body.vote,
          weight: Math.max(1, identity.shares),
        };
      }
      const result = await corporationsCollection(db).updateOne(
        {
          _id: corporation._id,
          shareholderProposals: {
            $elemMatch: {
              id: body.resolutionId,
              status: "open",
              ...Object.fromEntries(
                identities.map((identity) => [`votes.${identity.voterKey}`, { $exists: false }])
              ),
            },
          },
        },
        {
          $inc: { [`shareholderProposals.$.${field}`]: totalWeight },
          $set: setFields,
        }
      );
      if (result.matchedCount === 0) {
        const fresh = await corporationsCollection(db).findOne(
          { _id: corporation._id },
          { projection: { shareholderProposals: 1 } }
        );
        const freshProposal = (fresh?.shareholderProposals ?? []).find(
          (p) => p.id === body.resolutionId
        );
        if (!freshProposal) return errorResponse(404, "Resolution not found");
        if (freshProposal.status !== "open") {
          return errorResponse(400, "Resolution is no longer open");
        }
        if (identities.some((identity) => freshProposal.votes?.[identity.voterKey])) {
          return errorResponse(409, "You have already voted on this resolution");
        }
        return errorResponse(409, "Could not record your vote. Try again.");
      }
      return NextResponse.json({
        ok: true,
        votedWith: identities.map((identity) => identity.name),
        message: "Your vote has been recorded.",
      });
    }

    if (body.action === "adopt_poison_pill") {
      if (!isChair) return errorResponse(403, "Only the board chair may adopt a poison pill");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { poisonPillActive: true, updatedAt: new Date() } }
      );
      return NextResponse.json({
        ok: true,
        message: "Poison pill defense activated. Hostile acquirers will face massive dilution.",
      });
    }

    if (body.action === "remove_poison_pill") {
      if (!isChair) return errorResponse(403, "Only the board chair may remove a poison pill");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { poisonPillActive: false, updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: "Poison pill defense deactivated." });
    }

    if (body.action === "enable_golden_parachute") {
      if (!isChair) return errorResponse(403, "Only the board chair may enable golden parachute");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { goldenParachuteEnabled: true, updatedAt: new Date() } }
      );
      return NextResponse.json({
        ok: true,
        message:
          "Golden parachute enabled for CEO. Severance will be paid on removal without cause.",
      });
    }

    if (body.action === "disable_golden_parachute") {
      if (!isChair) return errorResponse(403, "Only the board chair may disable golden parachute");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { goldenParachuteEnabled: false, updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: "Golden parachute disabled." });
    }

    if (body.action === "petition_recall") {
      if (!isChair && !isCeo) {
        return errorResponse(403, "Only the board chair or CEO may open a board removal vote");
      }
      const cooldownRemaining = boardRemovalCooldownRemaining(
        corporation.boardRecallCooldownUntilTurn,
        currentTurn
      );
      if (cooldownRemaining > 0) {
        return errorResponse(
          400,
          `A board removal vote can be opened once every ${BOARD_REMOVAL_VOTE_COOLDOWN_TURNS} turns. Try again in ${cooldownRemaining} more turns.`
        );
      }
      if (corporation.boardRecallVoteSeat != null) {
        return errorResponse(409, "A board removal vote is already open");
      }
      const board = corporation.boardOfDirectors ?? [];
      const seat = board.find((s) => s.seat === body.seat);
      if (!seat || !seat.directorName) return errorResponse(400, "Seat is vacant");
      const openerSeat =
        board.find(
          (s) =>
            s.directorCharacterId != null &&
            String(s.directorCharacterId) === character._id.toString()
        )?.seat ?? null;
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $set: {
            boardRecallVotes: {},
            boardRecallVoteSeat: body.seat,
            boardRecallVoteOpenedTurn: currentTurn,
            boardRecallVoteOpenedByName: character.name ?? null,
            boardRecallVoteOpenedBySeat: openerSeat,
            boardRecallVoteDirectorId: seat.directorCharacterId?.toString() ?? null,
            boardRecallVoteDirectorName: seat.directorName ?? null,
            boardRecallCooldownUntilTurn: currentTurn + BOARD_REMOVAL_VOTE_COOLDOWN_TURNS,
            updatedAt: new Date(),
          },
        }
      );
      await notifyBoardVoteOpened({
        db,
        corporation,
        actorCharacterId: character._id.toString(),
        actorUserId: String(auth.user.userId),
        title: `Board removal vote opened at ${corporation.name}`,
        message: `${character.name ?? "The board chair or CEO"} opened a vote to remove ${seat.directorName} from board seat ${body.seat + 1}. Shareholders can vote for at least ${BOARD_VOTE_MIN_TURNS} turns.`,
        metadata: { seat: body.seat },
      });
      return NextResponse.json({
        ok: true,
        message: `Removal vote opened for Seat ${body.seat + 1} (${seat.directorName}). Voting stays open for at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "vote_recall") {
      const activeSeat = corporation.boardRecallVoteSeat;
      if (
        activeSeat == null ||
        activeSeat !== body.seat ||
        corporation.boardRecallVoteOpenedTurn == null
      ) {
        return errorResponse(400, "No board removal vote is open for that seat");
      }
      const board = corporation.boardOfDirectors ?? [];
      const seat = board.find((s) => s.seat === body.seat);
      if (!seat || !seat.directorName) return errorResponse(400, "Seat is vacant");
      const identities = await findVoterIdentities(db, corporation, character._id);
      if (identities.length === 0) {
        return errorResponse(403, "Must be a shareholder to vote on a board removal");
      }
      const votingShares = identities.reduce((sum, identity) => sum + identity.shares, 0);
      const recallUpdate: Record<string, unknown> = { updatedAt: new Date() };
      for (const identity of identities) {
        recallUpdate[`boardRecallVotes.${body.seat}.${identity.voterKey}`] = body.vote;
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: recallUpdate as never }
      );
      return NextResponse.json({
        ok: true,
        message: `Your ${body.vote === "yes" ? "FOR" : "AGAINST"} vote on removing ${seat.directorName} was recorded with ${votingShares.toLocaleString("en-US")} shares. The vote resolves after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "vote_structure_consent") {
      const consent = corporation.votingStructureConsent;
      if (!consent) {
        return errorResponse(400, "No voting structure class consent vote is open");
      }
      const identities = await findVoterIdentities(db, corporation, character._id);
      const shareholders = (corporation.shareholders ?? []).map((sh) => ({
        characterId: sh.characterId?.toString(),
        corporationId: sh.corporationId?.toString(),
        shares: sh.shares,
        superShares: sh.superShares,
      }));
      const eligible = identities.filter(
        (identity) =>
          classConsentVoterWeight({
            voterKey: identity.voterKey,
            shareholders,
            targetClass: consent.targetClass,
          }) > 0
      );
      if (eligible.length === 0) {
        return errorResponse(403, "No votes in the share class affected by this change");
      }
      const updateFields: Record<string, unknown> = { updatedAt: new Date() };
      for (const identity of eligible) {
        updateFields[`votingStructureConsent.votes.${identity.voterKey}`] = body.vote;
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: updateFields as never }
      );
      return NextResponse.json({
        ok: true,
        message: `Your ${body.vote === "yes" ? "FOR" : "AGAINST"} vote on the voting structure change was recorded. The class vote resolves after at least ${BOARD_VOTE_MIN_TURNS} turns.`,
      });
    }

    if (body.action === "appoint_observer") {
      if (!isChair) return errorResponse(403, "Only the board chair may appoint observers");
      const totalShares = corporation.totalShares ?? 1;
      const shares = body.shares;
      if (!observerEligibility({ shares, totalShares })) {
        return errorResponse(
          400,
          "Shareholder does not meet the 5% ownership threshold for observer status"
        );
      }
      const gameState = await getGameStateCore();
      const currentTurn = gameState?.currentTurn ?? 0;
      const observer = createObserver({
        characterId: body.characterId,
        name: body.name,
        shares,
        totalShares,
        currentTurn,
      });
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $push: { boardObservers: observer } as never, $set: { updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: `${body.name} appointed as board observer.` });
    }

    if (body.action === "remove_observer") {
      if (!isChair) return errorResponse(403, "Only the board chair may remove observers");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $pull: { boardObservers: { characterId: body.characterId } } as never,
          $set: { updatedAt: new Date() },
        }
      );
      return NextResponse.json({ ok: true, message: "Observer removed." });
    }

    if (body.action === "approve_ceo_compensation") {
      // A 100%-private single-owner corporation shows no Board tab, so it has
      // no chair: its own CEO sets the salary directly.
      if (!isChair && !ceoMaySetOwnSalary(corporation, character._id.toString())) {
        return errorResponse(403, "Only the board chair may approve CEO compensation");
      }
      const budgetError = await validateOperatingBudgets(db, corporation, {
        ceoSalary: body.salary,
      });
      if (budgetError) return budgetError;
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { ceoSalary: body.salary, updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: `CEO salary set to ${body.salary} per day.` });
    }

    if (body.action === "change_board_mode") {
      if (!isCeo) {
        return errorResponse(403, "Only the CEO can enable a board when none exists");
      }
      const currentMode = resolveBoardMode(corporation.boardMode);
      if (currentMode !== "none") {
        return errorResponse(
          400,
          "A board is already active; propose a board mode change vote on the Agenda tab"
        );
      }
      if (body.boardMode === "none") {
        return errorResponse(400, "The corporation already has no board");
      }
      const resized = resizeBoardForMode({
        existing: [],
        mode: body.boardMode,
        totalShares: corporation.totalShares,
        currentTurn,
      });
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { ...resized, updatedAt: new Date() } }
      );
      const fx = boardModeEffects({
        mode: body.boardMode,
        isPublic: (corporation.publicFloat ?? 0) > 0,
      });
      return NextResponse.json({
        ok: true,
        message: `Board switched to ${body.boardMode}. ${fx.summary}`,
      });
    }

    if (body.action === "purchase_do_insurance") {
      if (!isChair) return errorResponse(403, "Only the board chair may purchase D&O insurance");
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { doInsuranceCoverage: body.coverageAmount, updatedAt: new Date() } }
      );
      return NextResponse.json({
        ok: true,
        message: `D&O insurance coverage set to ${body.coverageAmount}.`,
      });
    }

    return errorResponse(400, "Unknown action");
  } catch (e) {
    return handleRouteError(e);
  }
}
