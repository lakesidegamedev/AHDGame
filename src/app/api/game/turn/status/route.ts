import { isSingleplayer } from "@/lib/singleplayer";
import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getTurnStatusSnapshot } from "@/lib/turn/turnStatusSnapshot";
import { getProcessingLockState } from "@/lib/turn/processingLock";
import { computeTurnProcessingProgress, formatTurnPhaseLabel } from "@/lib/turn/turnProgress";
import { economyPauseStatus } from "@/lib/turn/economyPause";
import { gameIterationId } from "@/lib/analytics/gameEventEnvelope";
import { nextScheduledTurnAfter, resolveTurnCronMinute } from "@/lib/cron/turnCronMinute";
import { getEstimatedTurnDurationMs } from "@/lib/turn/turnDurationEstimate";
import { serverSeason } from "@/lib/seasons";
import { calendarTurn } from "@/lib/utils/gameDate";
import { turnToLarpParts } from "@/lib/utils/formattersCore";

// GET /api/game/turn/status — Returns the current game turn, year, active status, and next scheduled turn time.
// Auth: public
// Errors: 404
export async function GET(_request: Request) {
  try {
    const gameState = await getTurnStatusSnapshot();

    if (!gameState) {
      return errorResponse(404, "Game state not initialized");
    }

    // Next scheduled fire (UTC) from the one schedule helper the turn cron
    // itself uses, so a world on TURN_CRON_MINUTE=30 does not publish :00 and
    // make its own turns look late to players and status monitors.
    const now = new Date();
    const nextCron = nextScheduledTurnAfter(now, resolveTurnCronMinute(), gameState.fastMode);

    const isSubhourRefresh =
      gameState.isProcessing === true && gameState.processingKind === "subhour";
    const isTurnProcessing = gameState.isProcessing === true && !isSubhourRefresh;
    const isHeldForRepair = isTurnProcessing && Boolean(gameState.processingHoldReason);
    const processingLockState = isTurnProcessing ? getProcessingLockState(gameState, now) : null;
    const processingPhase = isSubhourRefresh ? null : (gameState.processingPhase ?? null);
    const processingPhaseStatuses = isTurnProcessing
      ? (gameState.processingPhaseStatuses ?? null)
      : null;
    const processingProgress = isTurnProcessing
      ? computeTurnProcessingProgress(processingPhase, processingPhaseStatuses)
      : null;
    // Per-phase telemetry is tens of KB and every open client polls this route
    // every couple of seconds during a turn; no client reads it, so it stays
    // out of the public payload. Progress above is derived from it.

    const singleplayer = isSingleplayer();
    const estimatedTurnDurationMs = await getEstimatedTurnDurationMs(gameState).catch(() => null);
    const gameDateParts = turnToLarpParts(
      calendarTurn(gameState.currentTurn, {
        preIterationActive: gameState.preIteration?.active === true,
        preIterationTurns: gameState.preIterationTurns ?? 0,
      }),
      gameState.startingYear
    );
    const payload = {
      singleplayer,
      currentTurn: gameState.currentTurn,
      iterationId: gameIterationId(gameState.iteration),
      currentYear: gameState.currentYear,
      startingYear: gameState.startingYear,
      // Pre-iteration calendar offset so client date renders honor the founding
      // date-freeze (0 on normal worlds). `preIterationTurns` is only written
      // once the founding phase ENDS, so the active flag has to ship too or the
      // calendar advances through the founding turns it is meant to freeze.
      preIterationTurns: gameState.preIterationTurns ?? 0,
      preIterationActive: gameState.preIteration?.active === true,
      preset: gameState.preset,
      isActive: gameState.isActive,
      isProcessing: isTurnProcessing,
      isHeldForRepair,
      isRefreshing: isSubhourRefresh,
      lastTurnProcessed: gameState.lastTurnProcessed,
      lastMarketTickAt: gameState.lastMarketTickAt ?? null,
      nextScheduledTurn: !singleplayer
        ? gameState.isActive
          ? nextCron.toISOString()
          : !gameState.pausedAt &&
              gameState.nextScheduledTurn instanceof Date &&
              gameState.nextScheduledTurn.getTime() > now.getTime()
            ? gameState.nextScheduledTurn.toISOString()
            : null
        : null,
      pausedAt: gameState.pausedAt ?? null,
      pauseReason: gameState.pauseReason ?? null,
      pauseKind: gameState.pauseKind ?? null,
      processingPhase,
      processingPhaseLabel: processingPhase ? formatTurnPhaseLabel(processingPhase) : null,
      processingPhaseStatuses: null,
      processingProgress,
      processingTargetTurn: gameState.processingTargetTurn ?? null,
      processingHeartbeatAt: gameState.processingHeartbeatAt ?? null,
      processingStartedAt: gameState.processingStartedAt ?? null,
      processingHeldAt: isHeldForRepair ? (gameState.processingHeldAt ?? null) : null,
      canResetProcessingLock: !isHeldForRepair && (processingLockState?.isStale ?? false),
      processingLockRetryAfterSeconds: processingLockState
        ? Math.ceil(processingLockState.retryAfterMs / 1000)
        : null,
      processingLockStaleAt: processingLockState?.staleAfterAt.toISOString() ?? null,
      corporationActionsPaused: gameState.corporationActionsPaused ?? false,
      playerTransfersPaused: gameState.playerTransfersPaused ?? false,
      // Timed economy-only pause window (gameConfig.economyPauseUntilTurn).
      // Players see why prices, corporations and banking are frozen.
      economyPause: economyPauseStatus(gameState.currentTurn, gameState.economyPauseUntilTurn),
      freePartyMovesOpen: gameState.freePartyMovesOpen ?? false,
      forexEnabled: gameState.forexEnabled ?? false,
      playerRandomEventsEnabled: gameState.playerRandomEventsEnabled ?? false,
      fastMode: gameState.fastMode ?? false,
      estimatedTurnDurationMs,
      gameDate: {
        week: gameDateParts.weekOfMonth,
        month: gameDateParts.month,
        year: gameDateParts.year,
        label: `Week ${gameDateParts.weekOfMonth} · ${gameDateParts.month} ${gameDateParts.year}`,
      },
      season: serverSeason(),
    };
    // Always no-store. The CDN overrides a public max-age with its own browser
    // TTL (four hours on this zone), so a short "15 second" cache silently
    // became a four-hour frozen turn status: the countdown and the processing
    // overlay stopped updating. `no-store` is the directive the edge leaves
    // alone, and this payload is small, so a live read beats a stale clock.
    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
