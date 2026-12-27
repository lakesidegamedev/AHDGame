import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";
/**
 * GET /api/country/[code]/fomc — committee state for the FOMC panel: the board
 * roster, the active meeting (motion + live tally), the per-term rate-change
 * budget, recent resolved sessions (how the votes went), the next scheduled
 * session, and whether the viewer holds a seat / may nominate.
 */
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, notFound } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COMMAND_CEILING } from "@/lib/constants/commandEconomyTables";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getCachedGameStateCore } from "@/lib/gameState";
import { resolveJurisdiction } from "@/lib/monetaryGovernance/jurisdiction";
import { bankToJurisdictionState } from "@/lib/monetaryGovernance/governanceShell";
import { computeRateLimits } from "@/lib/centralBank/rateLimits";
import { loadInflationVsTarget } from "@/lib/monetaryGovernance/inflationGap";
import { allowedActionsFor } from "@/lib/monetaryGovernance/rules/allowedActions";
import { isBankGovernmentControlledLive } from "@/lib/centralBank/governance";
import { isFomcEnabled } from "@/lib/centralBank/rules/fomcSystem";
import type { FomcNomination } from "@/lib/db/types/centralBank";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import {
  RATE_CHANGES_PER_TERM,
  FOMC_TERM_TURNS,
  fomcMeetingIntervalFor,
} from "@/lib/db/types/centralBank";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import {
  majorityThreshold,
  seatedBallots,
  seatedCount,
  tallyMeeting,
} from "@/lib/centralBank/fomc";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { fomcNominationsCollection } from "@/lib/db/repositories/fomcNominations";

/** Resolved sessions returned to the panel (newest last in storage). */
const MEETING_HISTORY_LIMIT = 10;

interface RouteContext {
  params: Promise<{ code: string }>;
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    const { code } = await context.params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId])
      return NextResponse.json(notFound("Country not found").toJson(), { status: 404 });

    const db = await getDb();
    const jurisdiction = await resolveJurisdiction(db, countryId);
    const { institutionId: bankId, memberCountryIds: memberCountries } = jurisdiction;
    const bank = await centralBanksCollection(db).findOne({ _id: bankId });
    if (!bank?.fomcBoard) return NextResponse.json({ hasCommittee: false, governance: null });

    const gameConfig = await gameConfigCollection<{
      _id: string;
      commandEconomyEnabled?: boolean;
      fomcEnabled?: boolean;
    }>(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1, fomcEnabled: 1 } }
    );
    const commandEconomyEnabled = gameConfig?.commandEconomyEnabled === true;
    const fomcEnabled = isFomcEnabled(gameConfig);

    const board = bank.fomcBoard;
    const viewerId = auth.character._id;
    const viewerSeat = board.find(
      (s) => s.occupantType === "player" && s.characterId?.equals(viewerId)
    );
    const viewerIsChair =
      viewerSeat?.isChair === true || bank.chairCharacterId?.toString() === viewerId.toString();

    // NPP seats store nppId with characterName null at seed/refill; resolve names
    // in one batch so the Board of Governors doesn't render every technocrat as Vacant.
    const nppIds = board
      .filter((s) => s.occupantType === "npp" && s.nppId && !s.characterName)
      .map((s) => s.nppId!);
    const nppNameById = new Map<string, string>();
    if (nppIds.length > 0) {
      const npps = await nppsCollection(db)
        .find({ _id: { $in: nppIds } }, { projection: { name: 1 } })
        .toArray();
      for (const npp of npps) nppNameById.set(npp._id.toString(), npp.name);
    }

    const callerCountryId = auth.character.countryId as CountryId;
    const execOffice = COUNTRY_CONFIGS[callerCountryId]?.officeTypes.find((o) => o.isExecutive);
    const callerOffice = auth.character.currentOffice;
    const hasExecutiveOffice = Boolean(
      execOffice &&
      memberCountries.includes(callerCountryId) &&
      callerOffice &&
      callerOffice.type === execOffice.key
    );

    // Active Senate confirmations for this bank, and whether the viewer is a
    // senator who may vote on them. This is the "Senate confirms and it actually
    // works" surface — player senators cast ballots via the vote route.
    const [activeNoms, viewerSenator, viewerPresident] = await Promise.all([
      fomcNominationsCollection(db)
        .find({
          countryId,
          status: { $in: ["active", "awaiting_choice", "confirmed_pending_term"] },
        })
        .sort({ proposedAt: 1 })
        .toArray(),
      electedOfficialsCollection(db).findOne({
        characterId: viewerId,
        officeType: "senate",
        countryId,
      }),
      isFedChairCountry(countryId)
        ? electedOfficialsCollection(db).findOne({
            characterId: viewerId,
            officeType: "president",
            countryId,
          })
        : Promise.resolve(null),
    ]);
    const canNominate = isFedChairCountry(countryId)
      ? Boolean(viewerPresident)
      : hasExecutiveOffice;
    const viewerIsSenator = Boolean(viewerSenator);
    const seatLabelById = new Map(board.map((s) => [s.seatId, s.isChair ? "Chair" : s.seatId]));
    const nominations = activeNoms.map((n) => ({
      id: n._id.toString(),
      seatId: n.seatId,
      seatLabel: n.makeChair ? "Chair" : (seatLabelById.get(n.seatId) ?? n.seatId),
      makeChair: n.makeChair === true,
      nomineeName: n.nomineeName,
      occupantType: n.occupantType,
      status: n.status,
      effectiveTurn: n.effectiveTurn ?? null,
      votesFor: n.votesFor ?? 0,
      votesAgainst: n.votesAgainst ?? 0,
      votesAbstain: n.votesAbstain ?? 0,
      votingEndsOnTurn: n.votingEndsOnTurn ?? null,
      viewerHasVoted: viewerId.toString() in (n.votes ?? {}),
    }));

    const meeting = fomcEnabled ? (bank.activeFomcMeeting ?? null) : null;
    const seatedGovernorCount = seatedCount(board);
    const chair = board.find((s) => s.isChair) ?? board[0];
    const seatedChairId = chair && chair.occupantType !== "vacant" ? chair.seatId : null;
    const liveBallots = meeting ? seatedBallots(meeting.ballots, board) : [];
    const votedSeatIds = new Set(liveBallots.map((b) => b.seatId));
    const tally = meeting
      ? tallyMeeting(liveBallots, meeting.motion, seatedGovernorCount, seatedChairId)
      : null;

    // Scheduling + budget context so players can see when sessions happen and
    // where their per-term rate-change budget went (ticket #1184).
    const currentTurn = await getCurrentTurn(db);
    const termEndsAtTurn =
      typeof bank.fomcTermStartedAtTurn === "number"
        ? bank.fomcTermStartedAtTurn + FOMC_TERM_TURNS
        : null;
    // Machine-driven eligibility: what this viewer may do right now, why not,
    // the next deadline, and the grid of rates a direct set may pick.
    const fxDoc = await exchangeRatesCollection(db).findOne(
      { countryId },
      { projection: { fxRegime: 1, capitalControls: 1 } }
    );
    // Per-country command gate (ticket #1270): the global flag alone blocked
    // EVERY bank, including the US Fed. Mirror the central-bank rate POST gate:
    // resolve this country's marketization level from the persisted value,
    // falling back to the era schedule.
    const gameState = await getCachedGameStateCore(db);
    const rateBudget = commandEconomyEnabled
      ? await federalBudgetCollection(db).findOne(
          { _id: getNationalBudgetId(countryId) } as { _id: "federal" },
          {
            projection: { "economicFactors.marketizationLevel": 1 },
          }
        )
      : null;
    const persistedLevel = rateBudget?.economicFactors?.marketizationLevel;
    const resolvedLevel =
      typeof persistedLevel === "number" && Number.isFinite(persistedLevel)
        ? persistedLevel
        : scheduledMarketizationLevel(countryId, gameState?.currentYear);
    const inflationVsTarget = await loadInflationVsTarget(
      db,
      jurisdiction.anchorCountryId,
      gameState?.currentYear
    );
    const meetingInterval = fomcMeetingIntervalFor(inflationVsTarget?.gap);
    const nextMeetingAtTurn = !fomcEnabled
      ? null
      : meeting === null
        ? typeof bank.lastFomcMeetingTurn === "number"
          ? bank.lastFomcMeetingTurn + meetingInterval
          : currentTurn
        : null;
    const governanceState = bankToJurisdictionState(bank, {
      jurisdiction,
      governmentControlled: await isBankGovernmentControlledLive(
        bank,
        jurisdiction.anchorCountryId
      ),
      fxCommitment: fxDoc
        ? {
            regime: fxDoc.fxRegime ?? "float",
            capitalControls: fxDoc.capitalControls === true,
          }
        : null,
      commandEconomy: commandEconomyEnabled && resolvedLevel < COMMAND_CEILING,
      inflationGap: inflationVsTarget?.gap ?? null,
      neutralRate: inflationVsTarget?.neutralRate ?? null,
      fomcEnabled,
    });
    const isAdmin = (auth as { isAdmin?: boolean }).isAdmin === true;
    const viewerRole = isAdmin
      ? "admin"
      : viewerIsChair
        ? "chair"
        : viewerSeat
          ? "member"
          : canNominate
            ? "executive"
            : "outsider";
    const governanceView = allowedActionsFor(
      governanceState,
      {
        kind: isAdmin ? "admin" : viewerIsChair ? "chair" : "governor",
        ...(viewerSeat ? { seatId: viewerSeat.seatId } : {}),
        characterId: viewerId.toString(),
        countryId: callerCountryId,
      },
      { turn: currentTurn, now: Date.now(), currentYear: null }
    );
    const governance = {
      institutionId: bankId,
      currency: jurisdiction.currency,
      memberCountryIds: memberCountries,
      viewerRole,
      allowedActions: governanceView.actions,
      nextDeadline: governanceView.nextDeadline,
      normalizedRateChoices: governanceView.normalizedRateChoices,
      primeRateOnGrid: governanceView.primeRateOnGrid,
      rateLimits: computeRateLimits({
        primeRate: bank.primeRate,
        inflation: inflationVsTarget?.inflation,
        expectedInflation: inflationVsTarget?.expectedInflation,
        target: inflationVsTarget?.target,
        neutralRate: inflationVsTarget?.neutralRate,
      }),
    };

    const history = (bank.fomcMeetingHistory ?? []).slice(-MEETING_HISTORY_LIMIT).map((m) => {
      const t = tallyMeeting(m.ballots, m.motion, seatedGovernorCount, seatedChairId);
      return {
        motion: m.motion,
        proposedDelta: m.proposedDelta,
        result: m.result,
        executionOutcome: m.executionOutcome,
        executionBlockedReason: m.executionBlockedReason,
        openedAtTurn: m.openedAtTurn,
        resolvedAtTurn: m.resolvedAtTurn ?? null,
        agree: t.agree,
        disagree: t.disagree,
        abstain: t.abstain,
      };
    });

    return NextResponse.json({
      hasCommittee: true,
      fomcEnabled,
      governance,
      primeRate: bank.primeRate,
      rateChangesThisTerm: bank.rateChangesThisTerm ?? 0,
      rateChangesPerTerm: RATE_CHANGES_PER_TERM,
      currentTurn,
      nextMeetingAtTurn,
      termEndsAtTurn,
      /** Votes needed to carry a motion: strict majority of seated governors. */
      majorityNeeded: majorityThreshold(seatedGovernorCount),
      meetingHistory: history,
      canNominate,
      viewerIsSenator,
      nominations,
      viewerSeatId: viewerSeat?.seatId ?? null,
      board: board.map((s) => ({
        seatId: s.seatId,
        isChair: s.isChair,
        occupantType: s.occupantType,
        name:
          s.characterName ??
          (s.nppId ? nppNameById.get(s.nppId.toString()) : undefined) ??
          "Vacant",
        alignment: s.alignment,
        termExpiresAtTurn: s.termExpiresAtTurn,
      })),
      meeting: meeting
        ? {
            motion: meeting.motion,
            proposedDelta: meeting.proposedDelta,
            playerVoteDeadline: meeting.playerVoteDeadline,
            resolvesOnTurn: meeting.resolvesOnTurn,
            agree: tally?.agree ?? 0,
            disagree: tally?.disagree ?? 0,
            abstain: tally?.abstain ?? 0,
            needed: tally?.needed ?? 0,
            viewerHasVoted: viewerSeat ? votedSeatIds.has(viewerSeat.seatId) : false,
            viewerCanVote:
              Boolean(viewerSeat) && !(viewerSeat && votedSeatIds.has(viewerSeat.seatId)),
          }
        : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
