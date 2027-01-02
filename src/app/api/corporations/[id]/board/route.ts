import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireAuth } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { shouldRedactCorporationForViewer } from "@/lib/corporations/reservedCorporateHoldings";
import { getCachedGameStateCore } from "@/lib/gameState";
import {
  BOARD_TERM_TURNS,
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
  boardModeEffects,
  boardSeatsForMode,
  resolveBoardMode,
} from "@/lib/corporations/board/boardMode";
import {
  boardIndependenceScore,
  ceoCompensationRecommendation,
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
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import {
  activeCorporateOfficer,
  canAppointCorporateOfficers,
  CORPORATE_OFFICER_ROLES,
  isCorporateOfficer,
} from "@/lib/corporations/rules/corporateOfficers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import {
  loadBoardHolders,
  nextBoardElectionTurn,
  openBoardSeats,
} from "@/lib/corporations/queries/boardHolders";
import {
  BOARD_VOTE_MIN_TURNS,
  boardRemovalCooldownRemaining,
  boardVoteMinTurns,
  boardVoteResolvesTurn,
  chairVoteMinTurns,
  seatedDirectorIds,
  tallyBoardRemovalVotes,
} from "@/lib/corporations/board/voteRules";
import {
  classConsentVoterWeight,
  currentVotingStructureMultiplier,
  tallyClassConsent,
} from "@/lib/corporations/board/votingStructureRules";
import { ceoMaySetOwnSalary } from "@/lib/corporations/board/payAuthority";
import { handleBoardPost } from "./_actions";
import { findVoterIdentities } from "./_shared";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    if (new URL(request.url).searchParams.get("view") === "officers") {
      const canAppoint = canAppointCorporateOfficers(corporation, auth.user);
      const canManageFinance = isCorporateOfficer(corporation, auth.user, "finance");
      const canManageOperations = isCorporateOfficer(corporation, auth.user, "operations");
      if (!canAppoint && !canManageFinance && !canManageOperations) {
        return errorResponse(403, "You do not manage corporate officer appointments or duties.");
      }
      const appointments = CORPORATE_OFFICER_ROLES.map((role) => {
        const officer = activeCorporateOfficer(corporation, role);
        return {
          role,
          officer: officer
            ? { characterId: officer.characterId.toHexString(), name: officer.name }
            : null,
        };
      });
      const sites = canManageOperations
        ? await corporateSectorsCollection(db)
            .find(
              { corporationId: corporation._id },
              { projection: { displayName: 1, sectorType: 1, stateId: 1 } }
            )
            .sort({ stateId: 1, sectorType: 1 })
            .toArray()
        : [];
      return NextResponse.json(
        {
          appointments,
          canAppoint,
          finance: canManageFinance
            ? {
                currency: corporation.liquidCurrencyCode ?? null,
                marketingBudget: corporation.marketingBudget ?? 0,
                logisticsBudget: corporation.logisticsBudget ?? 0,
                rdBudget: corporation.rdBudget ?? 0,
                escrowFundingPerTurn: corporation.escrowFundingPerTurn ?? 0,
                dividendRate: corporation.dividendRate ?? 0,
              }
            : null,
          sites: sites.map((site) => ({
            id: site._id.toHexString(),
            name: site.displayName ?? `${site.stateId} · ${site.sectorType}`,
          })),
          canManageOperations,
        },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const character = auth.user.character ?? null;

    const gameState = await getCachedGameStateCore(db);
    const currentTurn = gameState?.currentTurn ?? 0;

    const boardMode = resolveBoardMode(corporation.boardMode);
    const modeEffects = boardModeEffects({
      mode: boardMode,
      isPublic: (corporation.publicFloat ?? 0) > 0,
    });
    const seatCount =
      boardMode === "none"
        ? 0
        : (corporation.boardSeatCount ?? boardSeatsForMode(boardMode, corporation.totalShares));
    let board = boardMode === "none" ? [] : (corporation.boardOfDirectors ?? []);
    if (boardMode !== "none" && board.length !== seatCount) {
      board = Array.from({ length: seatCount }, (_, i) => ({
        seat: i,
        directorCharacterId: null,
        directorName: null,
        termStartTurn: currentTurn,
        termEndTurn: currentTurn + BOARD_TERM_TURNS,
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

    const voterIdentities =
      character != null ? await findVoterIdentities(db, corporation, character._id) : [];
    const canVote = voterIdentities.length > 0;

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

    const heldSeatByCharacter = new Map<string, number>();
    for (const seat of board) {
      if (seat.directorCharacterId) {
        const id = seat.directorCharacterId.toString();
        if (!heldSeatByCharacter.has(id)) heldSeatByCharacter.set(id, seat.seat);
      }
    }

    // Collapse historical duplicate candidacies: a character runs for one seat,
    // and a sitting director cannot run for a different seat.
    const seenCandidateIds = new Set<string>();
    const dedupedCandidates = [...declaredCandidates]
      .sort((a, b) => a.seat - b.seat)
      .filter((candidate) => {
        if (seenCandidateIds.has(candidate.characterId)) return false;
        const heldSeat = heldSeatByCharacter.get(candidate.characterId);
        if (heldSeat != null && heldSeat !== candidate.seat) return false;
        seenCandidateIds.add(candidate.characterId);
        return true;
      });

    const ballots = upForElection.map((seat) => {
      const seatCandidates = dedupedCandidates.filter((candidate) => candidate.seat === seat);
      const candidateIds = new Set(seatCandidates.map((candidate) => candidate.characterId));
      const tally = new Map<string, number>();
      const opposeTally = new Map<string, number>();
      for (const candidate of seatCandidates) {
        tally.set(candidate.characterId, 0);
        opposeTally.set(candidate.characterId, 0);
      }
      const seatVotes = corporation.boardElectionVotes?.[String(seat)] ?? {};
      for (const [voterId, candidateId] of Object.entries(seatVotes)) {
        if (!candidateIds.has(candidateId)) continue;
        const weight = Math.max(1, voterPower.get(voterId) ?? 0);
        tally.set(candidateId, (tally.get(candidateId) ?? 0) + weight);
      }
      const seatOpposeVotes = corporation.boardElectionOpposeVotes?.[String(seat)] ?? {};
      for (const [voterId, candidateId] of Object.entries(seatOpposeVotes)) {
        if (!candidateIds.has(candidateId)) continue;
        const weight = Math.max(1, voterPower.get(voterId) ?? 0);
        opposeTally.set(candidateId, (opposeTally.get(candidateId) ?? 0) + weight);
      }
      const candidatesForSeat = seatCandidates.map((candidate) => {
        const votes = tally.get(candidate.characterId) ?? 0;
        const opposedVotes = opposeTally.get(candidate.characterId) ?? 0;
        return {
          characterId: candidate.characterId,
          name:
            candidate.name ??
            holderNames.get(candidate.characterId) ??
            `Character ${candidate.characterId.slice(-6)}`,
          shares:
            candidate.shares ??
            holders.find((holder) => holder.id === candidate.characterId)?.shares ??
            0,
          votes,
          opposedVotes,
          netVotes: votes - opposedVotes,
        };
      });
      const forVotes = candidatesForSeat.reduce((sum, candidate) => sum + candidate.votes, 0);
      const againstVotes = candidatesForSeat.reduce(
        (sum, candidate) => sum + candidate.opposedVotes,
        0
      );
      const openedTurn =
        (corporation as { boardElectionVoteOpenedTurn?: Record<string, number> })
          .boardElectionVoteOpenedTurn?.[String(seat)] ?? null;
      return {
        seat,
        forVotes,
        againstVotes,
        totalVotes: forVotes + againstVotes,
        openedTurn,
        resolvesTurn: boardVoteResolvesTurn(openedTurn),
        candidates: candidatesForSeat,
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
      scandals: corporation.boardScandals ?? 0,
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
    const rawChairVoteOpenedTurn = corporation.boardChairVoteOpenedTurn ?? null;
    const chairVoteResolvesTurn =
      Object.keys(rawChairVotes).length > 0
        ? boardVoteResolvesTurn(
            rawChairVoteOpenedTurn,
            chairVoteMinTurns({ votes: rawChairVotes, board })
          )
        : null;
    const isSeatedDirector =
      character != null &&
      board.some((s) => String(s.directorCharacterId) === character._id.toString());
    const viewerCharacterId = character?._id.toString() ?? null;
    const viewerIsChair =
      viewerCharacterId != null &&
      chairSeat != null &&
      board.some(
        (s) => s.seat === chairSeat && String(s.directorCharacterId) === viewerCharacterId
      );
    const viewerIsCeo =
      viewerCharacterId != null &&
      corporation.ceoVacant !== true &&
      corporation.ceoId?.toString() === viewerCharacterId;
    const removalVoteSeat = corporation.boardRecallVoteSeat ?? null;
    const removalVoteOpenedTurn = corporation.boardRecallVoteOpenedTurn ?? null;
    const removalVoteOpenedByName = corporation.boardRecallVoteOpenedByName ?? null;
    const removalVoteOpenedBySeat = corporation.boardRecallVoteOpenedBySeat ?? null;
    const removalVotes =
      removalVoteSeat != null
        ? (corporation.boardRecallVotes?.[String(removalVoteSeat)] ?? {})
        : {};
    const removalTally = tallyBoardRemovalVotes({
      votes: removalVotes,
      shareholders: (corporation.shareholders ?? []).map((sh) => ({
        characterId: sh.characterId?.toString(),
        corporationId: sh.corporationId?.toString(),
        shares: sh.shares,
      })),
    });
    let myRemovalVote: "yes" | "no" | null = null;
    for (const identity of voterIdentities) {
      const vote = removalVotes[identity.voterKey];
      if (vote === "yes" || vote === "no") {
        myRemovalVote = vote;
        break;
      }
    }
    const removalCooldownUntilTurn = corporation.boardRecallCooldownUntilTurn ?? null;
    const removalCooldownTurnsRemaining = boardRemovalCooldownRemaining(
      removalCooldownUntilTurn,
      currentTurn
    );
    const canOpenRemovalVote =
      viewerCharacterId != null &&
      (viewerIsChair || viewerIsCeo) &&
      removalCooldownTurnsRemaining === 0 &&
      removalVoteSeat == null;
    const removalVote =
      removalVoteSeat != null
        ? {
            seat: removalVoteSeat,
            openedTurn: removalVoteOpenedTurn ?? currentTurn,
            openedByName: removalVoteOpenedByName,
            openedBySeat: removalVoteOpenedBySeat,
            resolvesTurn:
              boardVoteResolvesTurn(removalVoteOpenedTurn) ?? currentTurn + BOARD_VOTE_MIN_TURNS,
            yesShares: removalTally.yesShares,
            noShares: removalTally.noShares,
            totalCastShares: removalTally.totalCastShares,
            thresholdShares: removalTally.thresholdShares,
            myVote: myRemovalVote,
          }
        : null;
    const structureShareholders = (corporation.shareholders ?? []).map((sh) => ({
      characterId: sh.characterId?.toString(),
      corporationId: sh.corporationId?.toString(),
      shares: sh.shares,
      superShares: sh.superShares,
    }));
    const rawStructureConsent = corporation.votingStructureConsent ?? null;
    let votingStructureConsent = null;
    if (rawStructureConsent) {
      const structureTally = tallyClassConsent({
        votes: rawStructureConsent.votes ?? {},
        shareholders: structureShareholders,
        targetClass: rawStructureConsent.targetClass,
      });
      let myStructureVote: "yes" | "no" | null = null;
      for (const identity of voterIdentities) {
        const weight = classConsentVoterWeight({
          voterKey: identity.voterKey,
          shareholders: structureShareholders,
          targetClass: rawStructureConsent.targetClass,
        });
        if (weight <= 0) continue;
        const vote = rawStructureConsent.votes?.[identity.voterKey];
        if (vote === "yes" || vote === "no") myStructureVote = vote;
      }
      votingStructureConsent = {
        agendaId: rawStructureConsent.agendaId,
        targetMultiplier: rawStructureConsent.targetMultiplier,
        targetClass: rawStructureConsent.targetClass,
        openedTurn: rawStructureConsent.openedTurn,
        resolvesTurn:
          boardVoteResolvesTurn(rawStructureConsent.openedTurn) ??
          currentTurn + BOARD_VOTE_MIN_TURNS,
        ...structureTally,
        myVote: myStructureVote,
      };
    }
    const observers = (corporation as { boardObservers?: unknown[] }).boardObservers ?? [];
    const proposals =
      (
        corporation as {
          shareholderProposals?: Array<{
            id: string;
            votes?: Record<string, { vote: string; weight: number }>;
          }>;
        }
      ).shareholderProposals ?? [];
    const myAgendaVotes: Record<string, string> = {};
    const myResolutionVotes: Record<string, string> = {};
    const myElectionVotes: Record<string, string> = {};
    const myElectionOppositions: Record<string, string> = {};
    if (character) {
      for (const seat of upForElection) {
        const seatCandidateIds = new Set(
          dedupedCandidates
            .filter((candidate) => candidate.seat === seat)
            .map((candidate) => candidate.characterId)
        );
        const supportMap = corporation.boardElectionVotes?.[String(seat)] ?? {};
        const opposeMap = corporation.boardElectionOpposeVotes?.[String(seat)] ?? {};
        for (const identity of voterIdentities) {
          const support = supportMap[identity.voterKey];
          if (support && seatCandidateIds.has(support)) {
            myElectionVotes[String(seat)] = support;
            break;
          }
        }
        for (const identity of voterIdentities) {
          const opposition = opposeMap[identity.voterKey];
          if (opposition && seatCandidateIds.has(opposition)) {
            myElectionOppositions[String(seat)] = opposition;
            break;
          }
        }
      }
      const characterKey = character._id.toString();
      for (const item of (
        corporation as {
          boardAgenda?: Array<{ id: string; votes?: Record<string, string> }>;
        }
      ).boardAgenda ?? []) {
        const vote = item.votes?.[characterKey];
        if (vote) myAgendaVotes[item.id] = vote;
      }
      for (const proposal of proposals) {
        const vote = voterIdentities
          .map((identity) => proposal.votes?.[identity.voterKey]?.vote)
          .find((value) => value != null);
        if (vote) myResolutionVotes[proposal.id] = vote;
      }
    }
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
    const rawAgenda = corporation.boardAgenda ?? [];
    const agendaProposerNames = new Map(holderNames);
    for (const seat of board) {
      if (seat.directorCharacterId && seat.directorName) {
        agendaProposerNames.set(seat.directorCharacterId.toString(), seat.directorName);
      }
    }
    const missingAgendaProposerIds = [
      ...new Set(
        rawAgenda
          .map((item) => item.proposedBy)
          .filter((id): id is string => Boolean(id) && !agendaProposerNames.has(id))
      ),
    ];
    const missingAgendaProposerOids = missingAgendaProposerIds
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    if (missingAgendaProposerOids.length > 0) {
      const proposerDocs = await charactersCollection(db)
        .find({ _id: { $in: missingAgendaProposerOids } }, { projection: { name: 1 } })
        .toArray();
      for (const doc of proposerDocs) {
        if (doc.name) agendaProposerNames.set(doc._id.toString(), doc.name);
      }
    }
    const seatedVoterIds = seatedDirectorIds(board);
    const agenda = rawAgenda.map((item) => {
      const proposerId = String(item.proposedBy ?? "");
      const proposerSeat = board.find(
        (seat) =>
          seat.directorCharacterId != null && String(seat.directorCharacterId) === proposerId
      )?.seat;
      return {
        ...item,
        proposedByName: item.proposedByName ?? agendaProposerNames.get(proposerId) ?? null,
        proposedBySeat: item.proposedBySeat ?? proposerSeat ?? null,
        voteMinTurns: boardVoteMinTurns({
          seatedDirectorIds: seatedVoterIds,
          voterIds: Object.keys(item.votes ?? {}),
        }),
      };
    });
    const doCoverage = (corporation as { doInsuranceCoverage?: number }).doInsuranceCoverage ?? 0;
    const doCost = doInsuranceCost({
      boardSize: seatCount,
      riskLevel: Math.max(0, 100 - auditScore),
      coverageAmount: doCoverage || 100000,
    });

    const isRedacted = await shouldRedactCorporationForViewer(
      db,
      corporation,
      auth.user.userId,
      auth.user.isAdmin === true,
      false,
      auth.user.activeCharacterId?.toString() ?? null
    );

    return NextResponse.json({
      boardMode,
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
      totalVotingPower: isRedacted ? null : totalVotingPower(corporation),
      effectiveness,
      committees,
      dividendRecommendation,
      investmentThreshold: isRedacted ? null : investmentThreshold,
      agenda,
      boardChairSeat: chairSeat,
      boardChairTermStartTurn: chairTermStartTurn,
      boardChairTermEndTurn: chairTermEndTurn,
      chairVoteTally,
      myChairVote,
      canVoteChair: isSeatedDirector && chairSeat === null,
      boardChairVoteOpenedTurn: rawChairVoteOpenedTurn,
      boardChairVoteResolvesTurn: chairVoteResolvesTurn,
      // The CEO sets their own salary when the corporation shows no board chrome.
      maySetOwnSalary: ceoMaySetOwnSalary(corporation, viewerCharacterId),
      removalVote,
      votingStructureConsent,
      superShareMultiplier: currentVotingStructureMultiplier(corporation),
      removalCooldownUntilTurn,
      removalCooldownTurnsRemaining,
      canOpenRemovalVote,
      boardReputation: reputation,
      boardScandals: corporation.boardScandals ?? 0,
      governanceRating: govRating,
      boardDiversityScore: diversityScore,
      boardIndependenceScore: independenceScore,
      auditScore,
      auditRiskLevel: auditRiskLevel(auditScore),
      auditFindings,
      ceoCompensation: isRedacted ? null : ceoComp,
      ceoCompensationRecommendation: isRedacted ? null : ceoCompRec,
      doInsuranceCoverage: isRedacted ? null : doCoverage,
      doInsuranceCost: isRedacted ? null : doCost,
      poisonPillActive: Boolean((corporation as { poisonPillActive?: boolean }).poisonPillActive),
      goldenParachuteEnabled: Boolean(
        (corporation as { goldenParachuteEnabled?: boolean }).goldenParachuteEnabled
      ),
      observers,
      proposals,
      myAgendaVotes,
      myResolutionVotes,
      myElectionVotes,
      myElectionOppositions,
      sharePriceInfluence:
        sharePriceInfluence *
        reputationSharePriceMultiplier({ reputation }) *
        (1 + modeEffects.trustModifier),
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

export async function POST(request: Request, { params }: RouteParams) {
  return handleBoardPost(request, { params });
}
