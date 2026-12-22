"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { isLowRamDevice } from "@/lib/browserPreferences";
import type { EconomyPauseStatus } from "@/lib/economy/economyPauseStatus";

export interface GameEvent {
  /**
   * `market_tick` fires when a market update lands (stock prices
   * and the 15-minute market cap point). Delivered only to subscribers that
   * ask for it by type.
   */
  type: "turn_start" | "turn_complete" | "election_resolved" | "bill_enacted" | "market_tick";
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface TurnStatus {
  currentTurn: number;
  currentYear?: number;
  /**
   * Calendar year of turn 1 for the active reset preset. Surfaced via
   * `/api/game/turn/status` so client-side LARP-date helpers
   * (`turnToLarpDate`, `endTimeToGameYear`) honor 1991 vs 2019 presets.
   */
  startingYear?: number;
  /** Reset-preset id (e.g. `"1991-default"`). */
  preset?: string;
  /** Founding (pre-iteration) phase is running — the calendar is pinned to the era start. */
  preIterationActive?: boolean;
  /** Turns the founding phase consumed, subtracted from the calendar once it ends. */
  preIterationTurns?: number;
  isActive: boolean;
  isProcessing: boolean;
  /** True during non-blocking :15/:30/:45 sub-hour background refreshes. */
  isRefreshing?: boolean;
  nextScheduledTurn: string | null;
  lastTurnProcessed?: string;
  /** Last completed market update in wall-clock time (ISO), null before the first one. */
  lastMarketTickAt?: string | null;
  pausedAt?: string | null;
  pauseReason?: string | null;
  pauseKind?: "manual" | "auto-drift" | null;
  /** Timed economy-only pause window; absent or null when no pause is scheduled. */
  economyPause?: EconomyPauseStatus | null;
  corporationActionsPaused?: boolean;
  playerTransfersPaused?: boolean;
  freePartyMovesOpen?: boolean;
  playerRandomEventsEnabled?: boolean;
  fastMode?: boolean;
  /** True once the processing lock has exceeded its stale window. */
  canResetProcessingLock?: boolean;
  processingLockStaleAt?: string | null;
  isHeldForRepair?: boolean;
  processingHeldAt?: string | null;
  processingTargetTurn?: number | null;
  processingPhase?: string | null;
  processingPhaseLabel?: string | null;
  processingProgress?: number | null;
  processingStartedAt?: string | null;
  estimatedTurnDurationMs?: number | null;
  gameDate?: {
    week: number;
    month: string;
    year: number;
    label?: string;
  } | null;
  season?: {
    active: boolean;
    id: string | null;
    label: string | null;
  } | null;
}

type EventHandler = (event: GameEvent) => void;
type StatusListener = () => void;
type GameEventListener = (event: GameEvent) => void;

const ALL_TYPES: GameEvent["type"][] = [
  "turn_start",
  "turn_complete",
  "election_resolved",
  "bill_enacted",
];

let statusSnapshot: TurnStatus | null = null;
let prevTurn: number | null = null;
let prevMarketTickAt: string | null | undefined;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollInFlight: Promise<void> | null = null;
let lastPollAt = 0;
let visibilityListenerRegistered = false;

const statusListeners = new Set<StatusListener>();
const eventListeners = new Set<GameEventListener>();

/**
 * Pure helper: given the previously seen turn number and the latest status,
 * returns which game event types should be fired.
 *
 * Uses the DB-backed isProcessing flag (set by turnSystem.ts) to detect
 * turn_start, avoiding the unreliable nextScheduledTurn comparison.
 *
 * Exported for unit testing.
 */
export function detectTurnEvents(
  prevTurnValue: number | null,
  status: Pick<TurnStatus, "currentTurn" | "isActive" | "isProcessing">
): ("turn_start" | "turn_complete")[] {
  if (prevTurnValue === null) return [];
  if (status.isActive && status.currentTurn > prevTurnValue) return ["turn_complete"];
  if (status.isActive && status.isProcessing && status.currentTurn === prevTurnValue)
    return ["turn_start"];
  return [];
}

function hasSubscribers() {
  return statusListeners.size > 0 || eventListeners.size > 0;
}

function clearScheduledPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function resetSharedPoller() {
  clearScheduledPoll();
  statusSnapshot = null;
  prevTurn = null;
  prevMarketTickAt = undefined;
  pollInFlight = null;
  lastPollAt = 0;
}

function notifyStatusListeners() {
  for (const listener of statusListeners) {
    listener();
  }
}

function emitGameEvent(event: GameEvent) {
  for (const listener of eventListeners) {
    try {
      listener(event);
    } catch (error) {
      console.error("Game event listener failed:", error);
    }
  }
}

export function nextPollDelay(status: TurnStatus, now: Date, lowRam = isLowRamDevice()): number {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") {
    return lowRam ? 600_000 : 300_000;
  }
  if (status.isProcessing) return lowRam ? 3_000 : 1500;
  if (!status.nextScheduledTurn || !status.isActive) return lowRam ? 300_000 : 120_000;
  const quarterMs = 15 * 60_000;
  const nextMarketAt = (Math.floor(now.getTime() / quarterMs) + 1) * quarterMs;
  const nextTurnAt = new Date(status.nextScheduledTurn).getTime();
  const diff = Math.min(nextTurnAt, nextMarketAt) - now.getTime();
  if (diff < 120_000) return lowRam ? 30_000 : 15_000; // Align near-update polling with the API's browser cache window
  if (diff < 600_000) return lowRam ? 120_000 : 60_000; // Normal within 10 min
  return lowRam ? 300_000 : 120_000; // Relaxed when far from turn
}

function scheduleNextPoll(ms: number) {
  clearScheduledPoll();
  if (!hasSubscribers()) return;
  pollTimer = setTimeout(() => {
    void pollTurnStatus();
  }, ms);
}

async function pollTurnStatus(force = false) {
  if (!hasSubscribers()) {
    clearScheduledPoll();
    return;
  }

  if (pollInFlight) {
    await pollInFlight;
    return;
  }

  pollInFlight = (async () => {
    try {
      const res = await fetch("/api/game/turn/status", {
        signal: AbortSignal.timeout(8_000),
        ...(force ? { cache: "no-store" as const } : {}),
      });

      if (res.ok) {
        const status: TurnStatus = await res.json();
        const now = new Date();
        const events = detectTurnEvents(prevTurn, status);

        const marketTicked =
          prevMarketTickAt !== undefined &&
          status.lastMarketTickAt != null &&
          status.lastMarketTickAt !== prevMarketTickAt;
        prevMarketTickAt = status.lastMarketTickAt ?? null;
        prevTurn = status.currentTurn;
        statusSnapshot = status;
        notifyStatusListeners();
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("ahd:turn-status", { detail: status }));
        }

        for (const eventType of events) {
          emitGameEvent({
            type: eventType,
            payload: { turn: status.currentTurn },
            timestamp: now.toISOString(),
          });
        }
        if (marketTicked) {
          emitGameEvent({
            type: "market_tick",
            payload: { turn: status.currentTurn, at: status.lastMarketTickAt },
            timestamp: now.toISOString(),
          });
        }

        scheduleNextPoll(nextPollDelay(status, now));
      } else {
        scheduleNextPoll(30_000);
      }
    } catch {
      scheduleNextPoll(30_000);
    } finally {
      lastPollAt = Date.now();
      pollInFlight = null;
    }
  })();

  await pollInFlight;
}

/** A completed manual turn must update clocks and turn subscribers immediately. */
export async function refreshGameTurnStatus(): Promise<void> {
  clearScheduledPoll();
  // A poll started during processing can carry the previous turn. Wait for it,
  // then fetch the committed result instead of accepting that stale snapshot.
  if (pollInFlight) await pollInFlight;
  await pollTurnStatus(true);
}

function handleVisibilityChange() {
  if (typeof document === "undefined") return;

  if (document.visibilityState === "visible") {
    if (hasSubscribers() && Date.now() - lastPollAt > 5_000) {
      void pollTurnStatus();
    }
    return;
  }

  clearScheduledPoll();
  if (statusSnapshot && hasSubscribers()) {
    scheduleNextPoll(nextPollDelay(statusSnapshot, new Date()));
  }
}

function ensureVisibilityListener() {
  if (visibilityListenerRegistered || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", handleVisibilityChange);
  visibilityListenerRegistered = true;
}

function ensurePolling() {
  if (!hasSubscribers()) return;
  ensureVisibilityListener();

  if (!pollTimer && !pollInFlight) {
    void pollTurnStatus();
  }
}

function subscribeToTurnStatus(listener: StatusListener) {
  statusListeners.add(listener);
  ensurePolling();

  return () => {
    statusListeners.delete(listener);
    if (!hasSubscribers()) {
      resetSharedPoller();
    }
  };
}

function subscribeToGameEvents(listener: GameEventListener) {
  eventListeners.add(listener);
  ensurePolling();

  return () => {
    eventListeners.delete(listener);
    if (!hasSubscribers()) {
      resetSharedPoller();
    }
  };
}

function subscribeNoop() {
  return () => {};
}

function getTurnStatusSnapshot() {
  return statusSnapshot;
}

function getNullSnapshot() {
  return null;
}

export function useGameTurnStatus(enabled = true) {
  return useSyncExternalStore(
    enabled ? subscribeToTurnStatus : subscribeNoop,
    enabled ? getTurnStatusSnapshot : getNullSnapshot,
    getNullSnapshot
  );
}

/**
 * Subscribe to game turn events via a shared polling loop. All consumers on the
 * page reuse the same `/api/game/turn/status` requests to avoid multiplying
 * traffic from separate components.
 *
 * @param onEvent - callback invoked for matching game events
 * @param eventTypes - optional filter; only fire for these event types
 * @param enabled - set false to disable polling (e.g. on excluded pages)
 */
export function useGameEvents(
  onEvent: EventHandler,
  eventTypes?: GameEvent["type"][],
  enabled = true
) {
  const handlerRef = useRef(onEvent);
  useEffect(() => {
    handlerRef.current = onEvent;
  }, [onEvent]);

  const typesRef = useRef(eventTypes);
  useEffect(() => {
    typesRef.current = eventTypes;
  }, [eventTypes]);

  useEffect(() => {
    if (!enabled) return;

    return subscribeToGameEvents((event) => {
      const types = typesRef.current ?? ALL_TYPES;
      if (types.includes(event.type)) {
        handlerRef.current(event);
      }
    });
  }, [enabled]);
}
