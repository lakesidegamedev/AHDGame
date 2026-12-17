"use client";

import { useEffect, useState } from "react";
import type { ElectionResultsResponse } from "@/lib/elections/liveResults/types";

const POLL_INTERVAL_MS = 30_000;
/** Presidential election night: calls and poll closings land every few seconds. */
const NIGHT_POLL_INTERVAL_MS = 10_000;

function initialSnapshot(electionId: string, data: ElectionResultsResponse) {
  return { electionId, data, dataVersion: 0, lastFetchedAt: null as Date | null };
}

/**
 * Keeps a live election results payload fresh: polls the results endpoint
 * every 30s (10s during a presidential election night) while the election is
 * active and the tab is visible, following the auto-refresh convention from
 * the election detail page. Stops entirely
 * for completed elections (static data) and while `paused` (simulation mode).
 *
 * `dataVersion` bumps only when the payload actually changed, so views can
 * key animations off it without replaying on no-op polls.
 */
export function useLiveResultsPoll(
  electionId: string,
  isActive: boolean,
  initialData: ElectionResultsResponse,
  paused = false
): { data: ElectionResultsResponse; dataVersion: number; lastFetchedAt: Date | null } {
  const [snapshot, setSnapshot] = useState(() => initialSnapshot(electionId, initialData));
  if (snapshot.electionId !== electionId) {
    setSnapshot(initialSnapshot(electionId, initialData));
  }
  const { data, dataVersion, lastFetchedAt } = snapshot;
  const nightActive = data.election.night != null;

  useEffect(() => {
    if (!isActive || paused) return;

    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight || controller.signal.aborted || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const res = await fetch(`/api/elections/${electionId}/results`, {
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;
        const next = (await res.json()) as ElectionResultsResponse;
        if (controller.signal.aborted) return;
        const fetchedAt = new Date();
        setSnapshot((current) => {
          if (current.electionId !== electionId) return current;
          const prev = current.data;
          const changed =
            next.lastUpdated !== prev.lastUpdated ||
            next.election.finalHour?.progress !== prev.election.finalHour?.progress ||
            next.summary.totalVotes !== prev.summary.totalVotes ||
            next.summary.unitsCalled !== prev.summary.unitsCalled ||
            next.election.night?.feed.length !== prev.election.night?.feed.length ||
            (next.election.night == null) !== (prev.election.night == null);
          return changed
            ? {
                electionId,
                data: next,
                dataVersion: current.dataVersion + 1,
                lastFetchedAt: fetchedAt,
              }
            : { ...current, lastFetchedAt: fetchedAt };
        });
      } catch {
        // Keep showing the last good payload.
      } finally {
        inFlight = false;
      }
    };

    const interval = setInterval(
      () => void poll(),
      nightActive ? NIGHT_POLL_INTERVAL_MS : POLL_INTERVAL_MS
    );
    // Refresh promptly when the tab regains focus rather than waiting a cycle.
    let visibilityTimer: ReturnType<typeof setTimeout> | null = null;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (visibilityTimer) clearTimeout(visibilityTimer);
      visibilityTimer = setTimeout(() => void poll(), 100);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      controller.abort();
      clearInterval(interval);
      if (visibilityTimer) clearTimeout(visibilityTimer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [electionId, isActive, paused, nightActive]);

  return { data, dataVersion, lastFetchedAt };
}
