import { validateOperatingBudgets } from "@/lib/corporations/validateOperatingBudgets";
import { evaluateCeoSalaryVote, openCeoSalaryVote } from "@/lib/corporations/ceoSalaryVote";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuth, requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import type { Corporation } from "@/lib/db/types/corporation";
import { getGameState } from "@/lib/gameState";
import {
  boardSeatCount,
  isEligibleForBoard,
  seatsUpForElection,
  formatSeatStatus,
  computeBoardEffectiveness,
  boardSharePriceInfluence,
  assignCommittees,
  directorCompensation,
  boardDividendRecommendation,
  boardInvestmentThreshold,
  chairTermExpired,
  tallyChairVotes,
} from "@/lib/corporations/board/rules";
import {
  boardIndependenceScore,
  ceoCompensationRecommendation,
  isEligibleToPropose,
  observerEligibility,
  createObserver,
  computeAuditScore,
  auditRiskLevel,
  generateAuditFindings,
  governanceRating,
  boardDiversityScore,
  boardReputation,
  reputationSharePriceMultiplier,
  shareholderEngagement,
  complianceScore,
  doInsuranceCost,
} from "@/lib/corporations/board/expandedRules";
import { totalVotingPower, shareholderVotingPower } from "@/lib/corporations/superShares";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import {
  loadBoardHolders,
  nextBoardElectionTurn,
  openBoardSeats,
} from "@/lib/corporations/queries/boardHolders";

const BoardActionSchema = z.discriminatedUnion("action", [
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
    ]),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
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

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const character = auth.user.character ?? null;

    const gameState = await getGameState();
    const currentTurn = gameState?.currentTurn ?? 0;

    const seatCount = corporation.boardSeatCount ?? boardSeatCount(corporation.totalShares);
    let board = corporation.boardOfDirectors ?? [];
    // Migrate legacy corporations that predate creation-time board init: persist
    // the generated roster once so subsequent requests don't re-derive it.
    if (board.length !== seatCount) {
      board = Array.from({ length: seatCount }, (_, i) => ({
        seat: i,
        directorCharacterId: null,
        directorName: null,
        termStartTurn: currentTurn,
        termEndTurn: currentTurn + 48,
        votesReceived: 0,
        upForElection: false,
      }));
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { boardOfDirectors: board, boardSeatCount: seatCount } }
      );
    }

    // A seat is open for a vote when its term has ended, and also while it has
    // no director: the turn loop fills vacant seats whenever someone runs.
    const openSeats = openBoardSeats(board);
    const upForElection = [
      ...new Set([
        ...seatsUpForElection(
          board.map((s) => ({ seat: s.seat, termEndTurn: s.termEndTurn })),
          currentTurn
        ),
        ...openSeats,
      ]),
    ].sort((a, b) => a - b);

    const holders = await loadBoardHolders(db, corporation);

    const canVote =
      character != null
        ? (await findVoterIdentities(db, corporation, character._id)).length > 0
        : false;

    const candidateHolders = holders
      .filter((holder) => holder.kind === "character")
      .filter((holder) => isEligibleForBoard(holder.shares, false, false));
    const candidates = candidateHolders.map((holder) => ({
      characterId: holder.id,
      name: holder.name,
      shares: holder.shares,
      superShares: holder.superShares,
      votingPower: holder.votingPower,
    }));

    // A candidate runs for one seat, so each open seat gets its own ballot.
    // Names are resolved here: the stored candidate row can be old or partial.
    const holderNames = new Map(holders.map((holder) => [holder.id, holder.name]));
    const declaredCandidates = corporation.boardElectionCandidates ?? [];
    // Voter -> voting power (super shares count extra) for live vote tallies.
    const voterPower = new Map<string, number>();
    for (const sh of corporation.shareholders ?? []) {
      let key: string | null = null;
      if (sh.characterId) key = sh.characterId.toString();
      else if (sh.corporationId) key = `corp:${sh.corporationId.toString()}`;
      else if (sh.nppId) key = `npp:${sh.nppId.toString()}`;
      if (key) voterPower.set(key, shareholderVotingPower(corporation, sh));
    }

    // Collapse historical duplicate candidacies: a character runs for one seat.
    const seenCandidateIds = new Set<string>();
    const dedupedCandidates = declaredCandidates.filter((candidate) => {
      if (seenCandidateIds.has(candidate.characterId)) return false;
      seenCandidateIds.add(candidate.characterId);
      return true;
    });

    const ballots = upForElection.map((seat) => {
      // Tally votes cast so far for this seat.
      const tally = new Map<string, number>();
      const seatVotes =
        (corporation as { boardElectionVotes?: Record<string, Record<string, string>> })
          .boardElectionVotes?.[String(seat)] ?? {};
      for (const [voterId, candidateId] of Object.entries(seatVotes)) {
        const weight = Math.max(1, voterPower.get(voterId) ?? 0);
        tally.set(candidateId, (tally.get(candidateId) ?? 0) + weight);
      }
      const seatTotal = [...tally.values()].reduce((sum, value) => sum + value, 0);

      return {
        seat,
        totalVotes: seatTotal,
        candidates: dedupedCandidates
          .filter((candidate) => candidate.seat === seat)
          .map((candidate) => ({
            characterId: candidate.characterId,
            name:
              candidate.name ??
              holderNames.get(candidate.characterId) ??
              `Character ${candidate.characterId.slice(-6)}`,
            shares:
              candidate.shares ??
              holders.find((holder) => holder.id === candidate.characterId)?.shares ??
              0,
            votes: tally.get(candidate.characterId) ?? 0,
          })),
      };
    });

    const filledSeats = board.filter((s) => s.directorName).length;
    const effectiveness = computeBoardEffectiveness({
      filledSeats,
      totalSeats: seatCount,
      meetingsHeld: (corporation as { boardMeetingsHeld?: number }).boardMeetingsHeld ?? 0,
      decisionsApproved:
        (corporation as { boardDecisionsApproved?: number }).boardDecisionsApproved ?? 0,
      decisionsRejected:
        (corporation as { boardDecisionsRejected?: number }).boardDecisionsRejected ?? 0,
      shareholderApprovalPct:
        (corporation as { shareholderApprovalPct?: number }).shareholderApprovalPct ?? 50,
    });

    const committees = assignCommittees({
      seatCount,
      filledSeats: board.filter((s) => s.directorName).map((s) => s.seat),
    });

    const totalShares = corporation.totalShares ?? 1;
    const shareholders = corporation.shareholders ?? [];
    const topShareholderPct =
      shareholders.length > 0
        ? Math.max(...shareholders.map((sh) => (sh.shares ?? 0) / totalShares))
        : 0;
    const dividendRecommendation = boardDividendRecommendation({
      currentRate: (corporation as { dividendRate?: number }).dividendRate ?? 5,
      boardSize: seatCount,
      filledSeats,
      averageShareholdingPct: topShareholderPct,
    });

    const investmentThreshold = boardInvestmentThreshold({
      effectiveness: effectiveness.overallScore,
      liquidCapital: corporation.liquidCapital ?? 0,
    });

    const sharePriceInfluence = boardSharePriceInfluence({
      effectiveness: effectiveness.overallScore,
      filledSeats,
      totalSeats: seatCount,
      hasSuperShares: (corporation.superShareMultiplier ?? 1) >= 2,
    });

    const independentDirectors = Math.ceil(filledSeats * 0.6);
    const independenceScore = boardIndependenceScore({
      independentDirectors,
      totalDirectors: filledSeats,
    });
    const diversityScore = boardDiversityScore({
      uniqueShareholders: filledSeats,
      totalDirectors: filledSeats,
      independentDirectors,
    });
    const reputation = boardReputation({
      effectiveness: effectiveness.overallScore,
      independence: independenceScore,
      diversity: diversityScore,
      evaluation: effectiveness.overallScore,
      scandals: (corporation as { boardScandals?: number }).boardScandals ?? 0,
    });
    const govRating = governanceRating({
      effectiveness: effectiveness.overallScore,
      independence: independenceScore,
      diversity: diversityScore,
      evaluation: effectiveness.overallScore,
    });
    const meetingsHeld = (corporation as { boardMeetingsHeld?: number }).boardMeetingsHeld ?? 0;
    const auditScore = computeAuditScore({
      financialTransparency: effectiveness.overallScore,
      internalControls: effectiveness.attendance,
      compliance: (corporation as { shareholderApprovalPct?: number }).shareholderApprovalPct ?? 50,
      meetingsHeld,
    });
    const auditFindings = generateAuditFindings({
      auditScore,
      dividendRate: (corporation as { dividendRate?: number }).dividendRate ?? 5,
      liquidCapital: corporation.liquidCapital ?? 0,
      debtLevel: 0,
    });
    const rawChairSeat = (corporation as { boardChairSeat?: number | null }).boardChairSeat ?? null;
    const rawChairTermStart =
      (corporation as { boardChairTermStartTurn?: number | null }).boardChairTermStartTurn ?? null;
    const rawChairTermEnd =
      (corporation as { boardChairTermEndTurn?: number | null }).boardChairTermEndTurn ?? null;
    const chairRow = rawChairSeat != null ? board.find((s) => s.seat === rawChairSeat) : undefined;
    const chairActive =
      rawChairSeat != null &&
      Boolean(chairRow?.directorName) &&
      !chairTermExpired(rawChairTermEnd, currentTurn);
    const chairSeat = chairActive ? rawChairSeat : null;
    const chairTermStartTurn = chairActive ? rawChairTermStart : null;
    const chairTermEndTurn = chairActive ? rawChairTermEnd : null;
    const rawChairVotes =
      (corporation as { boardChairVotes?: Record<string, number> }).boardChairVotes ?? {};
    const { counts: chairVoteTally } = tallyChairVotes({ votes: rawChairVotes, board });
    const myChairVote =
      character != null && typeof rawChairVotes[character._id.toString()] === "number"
        ? rawChairVotes[character._id.toString()]
        : null;
    const isSeatedDirector =
      character != null &&
      board.some((s) => String(s.directorCharacterId) === character._id.toString());
    const observers = (corporation as { boardObservers?: unknown[] }).boardObservers ?? [];
    const proposals =
      (corporation as { shareholderProposals?: unknown[] }).shareholderProposals ?? [];
    const ceoComp = corporation.ceoSalary ?? 0;
    const earningsHistory = (corporation as { earningsHistory?: number[] }).earningsHistory ?? [];
    const trailingProfit =
      earningsHistory.length > 0 ? earningsHistory[earningsHistory.length - 1] : 0;
    const ceoLevel = (corporation as { ceoPay?: { level?: number } }).ceoPay?.level ?? 1;
    const ceoCompRec = ceoCompensationRecommendation({
      trailingProfit: Math.max(0, trailingProfit),
      boardEffectiveness: effectiveness.overallScore,
      ceoLevel,
      currentSalary: ceoComp,
    });
    const doCoverage = (corporation as { doInsuranceCoverage?: number }).doInsuranceCoverage ?? 0;
    const doCost = doInsuranceCost({
      boardSize: seatCount,
      riskLevel: Math.max(0, 100 - auditScore),
      coverageAmount: doCoverage || 100000,
    });

    return NextResponse.json({
      seatCount,
      board: board.map((s) => ({
        seat: s.seat,
        directorCharacterId: s.directorCharacterId?.toString() ?? null,
        directorName: s.directorName ?? null,
        termStartTurn: s.termStartTurn,
        termEndTurn: s.termEndTurn,
        votesReceived: s.votesReceived ?? 0,
        upForElection: upForElection.includes(s.seat),
        status: formatSeatStatus({
          directorName: s.directorName ?? null,
          termEndTurn: s.termEndTurn,
          currentTurn,
        }),
        compensation: s.directorName
          ? directorCompensation({
              basePay: 500,
              isChair: committees.some((c) => c.chairSeat === s.seat),
              committeeCount: committees.filter((c) => c.memberSeats.includes(s.seat)).length,
              boardEffectiveness: effectiveness.overallScore,
            })
          : 0,
      })),
      upForElection,
      openSeats,
      nextElectionTurn: nextBoardElectionTurn(board),
      holders,
      candidates,
      ballots,
      nppVoteStats:
        (corporation as { boardNppVoteStats?: Record<string, number> }).boardNppVoteStats ?? {},
      canVote,
      currentTurn,
      totalVotingPower: totalVotingPower(corporation),
      effectiveness,
      committees,
      dividendRecommendation,
      investmentThreshold,
      agenda: (corporation as { boardAgenda?: unknown[] }).boardAgenda ?? [],
      boardChairSeat: chairSeat,
      boardChairTermStartTurn: chairTermStartTurn,
      boardChairTermEndTurn: chairTermEndTurn,
      chairVoteTally,
      myChairVote,
      canVoteChair: isSeatedDirector && chairSeat === null,
      boardReputation: reputation,
      governanceRating: govRating,
      boardDiversityScore: diversityScore,
      boardIndependenceScore: independenceScore,
      auditScore,
      auditRiskLevel: auditRiskLevel(auditScore),
      auditFindings,
      ceoCompensation: ceoComp,
      ceoCompensationRecommendation: ceoCompRec,
      doInsuranceCoverage: doCoverage,
      doInsuranceCost: doCost,
      poisonPillActive: Boolean((corporation as { poisonPillActive?: boolean }).poisonPillActive),
      goldenParachuteEnabled: Boolean(
        (corporation as { goldenParachuteEnabled?: boolean }).goldenParachuteEnabled
      ),
      observers,
      proposals,
      sharePriceInfluence: sharePriceInfluence * reputationSharePriceMultiplier({ reputation }),
      complianceScore: complianceScore({
        auditScore,
        meetingAttendance: effectiveness.attendance,
        filingTimeliness: meetingsHeld > 0 ? 80 : 50,
        disclosureQuality:
          (corporation as { shareholderApprovalPct?: number }).shareholderApprovalPct ?? 50,
      }),
      shareholderEngagement: shareholderEngagement({
        attendanceRate: effectiveness.attendance,
        questionCount: 0,
        votingParticipation: effectiveness.decisionSpeed,
      }),
    });
  } catch (e) {
    return handleRouteError(e);
  }
}

/**
 * Find the shareholder entry for the current user in the given corporation.
 * Checks direct character ownership first, then corporate ownership (where
 * the user is CEO of a corporation that holds shares in this corp).
 * Returns { shares, voterKey } where voterKey is the characterId or "corp:<id>".
 */
async function findShareholderForUser(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  characterId: ObjectId
): Promise<{ shares: number; voterKey: string } | null> {
  // Direct character shareholder
  const charSh = (corporation.shareholders ?? []).find(
    (sh) => String(sh.characterId) === String(characterId) && (sh.shares ?? 0) > 0
  );
  if (charSh) {
    return { shares: charSh.shares, voterKey: characterId.toString() };
  }
  // Corporate shareholder — user must be CEO of a holding corporation
  const managedCorps = await corporationsCollection(db)
    .find({ ceoId: characterId, ceoType: { $ne: "npp" } }, { projection: { _id: 1 } })
    .toArray();
  const holdingCorp = managedCorps.find((mc) =>
    (corporation.shareholders ?? []).some(
      (sh) => String(sh.corporationId) === String(mc._id) && (sh.shares ?? 0) > 0
    )
  );
  if (holdingCorp) {
    const corpSh = (corporation.shareholders ?? []).find(
      (sh) => String(sh.corporationId) === String(holdingCorp._id) && (sh.shares ?? 0) > 0
    );
    if (corpSh) {
      return { shares: corpSh.shares, voterKey: `corp:${holdingCorp._id.toString()}` };
    }
  }
  return null;
}

/**
 * Every holding the signed-in user votes with: their own shares and any company
 * they run. A corporation's shares are voted by its CEO, so a CEO who holds
 * stock both ways casts both stakes instead of losing one of them.
 */
async function findVoterIdentities(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  characterId: ObjectId
): Promise<Array<{ voterKey: string; shares: number; name: string }>> {
  const identities: Array<{ voterKey: string; shares: number; name: string }> = [];
  const charSh = (corporation.shareholders ?? []).find(
    (sh) => String(sh.characterId) === String(characterId) && (sh.shares ?? 0) > 0
  );
  if (charSh) {
    identities.push({
      voterKey: characterId.toString(),
      shares: charSh.shares,
      name: "your own shares",
    });
  }

  const managedCorps = await corporationsCollection(db)
    .find({ ceoId: characterId, ceoType: { $ne: "npp" } }, { projection: { _id: 1, name: 1 } })
    .toArray();
  for (const corp of managedCorps) {
    const corpSh = (corporation.shareholders ?? []).find(
      (sh) => String(sh.corporationId) === String(corp._id) && (sh.shares ?? 0) > 0
    );
    if (corpSh) {
      identities.push({
        voterKey: `corp:${corp._id.toString()}`,
        shares: corpSh.shares,
        name: `${corp.name ?? "your corporation"} shares`,
      });
    }
  }
  return identities;
}

export async function POST(request: Request, { params }: RouteParams) {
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

    const gameState = await getGameState();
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

    if (body.action === "run_for_seat") {
      const shResult = await findShareholderForUser(db, corporation, character._id);
      if (!shResult) {
        return errorResponse(403, "You must be a shareholder to run for the board");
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
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $pull: {
            boardElectionCandidates: { characterId: character._id.toString() },
          } as never,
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

    if (body.action === "vote") {
      if (!ObjectId.isValid(body.candidateId)) {
        return errorResponse(400, "Invalid candidate ID");
      }
      const identities = await findVoterIdentities(db, corporation, character._id);
      if (identities.length === 0) {
        return errorResponse(403, "You must be a shareholder to vote");
      }
      const seat = body.seat;
      // Record the vote for every holding this user votes: voter -> candidate.
      const update: Record<string, unknown> = { updatedAt: new Date() };
      for (const identity of identities) {
        update[`boardElectionVotes.${seat}.${identity.voterKey}`] = body.candidateId;
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: update as never }
      );
      return NextResponse.json({
        ok: true,
        votedWith: identities.map((identity) => identity.name),
        message: `Vote recorded with ${identities.map((identity) => identity.name).join(" and ")}. Board elections resolve at the end of the turn.`,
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

      const agendaItem = {
        id: new ObjectId().toString(),
        type: body.type,
        title: body.title,
        description: body.description,
        proposedBy: character._id.toString(),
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

      return NextResponse.json({
        ok: true,
        message: "Agenda item proposed. The board will vote on it at the next meeting.",
      });
    }

    if (body.action === "vote_agenda") {
      const agenda = (
        (corporation as { boardAgenda?: Array<{ id: string; status: string }> }).boardAgenda ?? []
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

      const field =
        body.vote === "yes" ? "yesVotes" : body.vote === "no" ? "noVotes" : "abstentions";

      await corporationsCollection(db).updateOne(
        { _id: corporation._id, "boardAgenda.id": body.agendaId },
        {
          $inc: { [`boardAgenda.$.${field}`]: 1 },
          $set: { updatedAt: new Date() },
        }
      );

      return NextResponse.json({
        ok: true,
        message: "Your vote has been recorded.",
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
      const agendaItem = {
        id: new ObjectId().toString(),
        type: "dividend_change" as const,
        title: `Dividend rate change to ${body.rate}%`,
        description: `Proposal to set the corporate dividend rate to ${body.rate}%.`,
        rate: body.rate,
        proposedBy: character._id.toString(),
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

      return NextResponse.json({
        ok: true,
        message: `Dividend change to ${body.rate}% proposed for board vote.`,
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
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        {
          $set: {
            [`boardChairVotes.${character._id.toString()}`]: body.seat,
            updatedAt: new Date(),
          },
        }
      );
      return NextResponse.json({
        ok: true,
        message: `Your vote for Seat ${body.seat + 1} as board chair has been recorded. The chair is elected at the end of the turn.`,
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
      const gameState = await getGameState();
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
      return NextResponse.json({
        ok: true,
        message: "Shareholder resolution proposed. Voting is open for 12 turns.",
      });
    }

    if (body.action === "vote_resolution") {
      const proposals =
        (corporation as { shareholderProposals?: Array<{ id: string; status: string }> })
          .shareholderProposals ?? [];
      const proposal = proposals.find((p) => p.id === body.resolutionId);
      if (!proposal) return errorResponse(404, "Resolution not found");
      if (proposal.status !== "open") return errorResponse(400, "Resolution is no longer open");
      const shResult = await findShareholderForUser(db, corporation, character._id);
      if (!shResult) return errorResponse(403, "Must be a shareholder to vote");
      const field =
        body.vote === "yes" ? "yesVotes" : body.vote === "no" ? "noVotes" : "abstentions";
      const voteWeight = Math.max(1, shResult.shares);
      await corporationsCollection(db).updateOne(
        { _id: corporation._id, "shareholderProposals.id": body.resolutionId },
        {
          $inc: { [`shareholderProposals.$.${field}`]: voteWeight },
          $set: { updatedAt: new Date() },
        }
      );
      return NextResponse.json({ ok: true, message: "Your vote has been recorded." });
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
      const shResult = await findShareholderForUser(db, corporation, character._id);
      if (!shResult) return errorResponse(403, "Must be a shareholder to petition for recall");
      const board = corporation.boardOfDirectors ?? [];
      const seat = board.find((s) => s.seat === body.seat);
      if (!seat || !seat.directorName) return errorResponse(400, "Seat is vacant");
      return NextResponse.json({
        ok: true,
        message: `Recall petition filed for Seat ${body.seat + 1} (${seat.directorName}). Shareholders may now vote on the recall.`,
      });
    }

    if (body.action === "vote_recall") {
      const identities = await findVoterIdentities(db, corporation, character._id);
      if (identities.length === 0) {
        return errorResponse(403, "Must be a shareholder to vote on recall");
      }
      // Record the recall vote for every holding; resolution happens at turn end.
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
        message: `Your ${body.vote} vote on the recall has been recorded. Recall resolves at turn end.`,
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
      const gameState = await getGameState();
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
      if (!isChair) return errorResponse(403, "Only the board chair may approve CEO compensation");
      const budgetError = await validateOperatingBudgets(db, corporation, {
        ceoSalary: body.salary,
      });
      if (budgetError) return budgetError;
      const gate = await evaluateCeoSalaryVote(db, corporation, body.salary);
      if (gate.required) {
        const gameState = await getGameState();
        const opened = await openCeoSalaryVote({
          db,
          corporation,
          newSalary: body.salary,
          currentTurn: gameState?.currentTurn ?? 0,
        });
        if (!opened.ok)
          return errorResponse(400, `Salary vote could not be opened: ${opened.error}`);
        return NextResponse.json({
          ok: true,
          message: "A shareholder vote is required. The salary stays the same until it passes.",
        });
      }
      await corporationsCollection(db).updateOne(
        { _id: corporation._id },
        { $set: { ceoSalary: body.salary, updatedAt: new Date() } }
      );
      return NextResponse.json({ ok: true, message: `CEO salary set to ${body.salary} per day.` });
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
