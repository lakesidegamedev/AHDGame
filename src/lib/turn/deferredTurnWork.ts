/**
 * Work a turn phase hands off to run after the turn, off its critical path.
 *
 * Only for telemetry and other work no later phase, player or turn reads
 * during the turn that queued it. The turn runner drains the queue after it
 * releases the turn lock; a phase that needs the previous turn's deferred
 * output drains it first, so ordering across turns holds even if a drain was
 * missed. Such a phase must drain through a mark it took before the turn queued
 * anything it does not need: a full drain mid-turn runs this turn's own
 * deferred work on the critical path. A failed job is logged and dropped, never
 * retried.
 */
import { logger } from "@/lib/observability/logger";

type DeferredJob = { id: number; label: string; run: () => Promise<void> };

const queue: DeferredJob[] = [];
let draining: Promise<void> | null = null;
let lastQueuedId = 0;
/** The running drain stops after this job. Concurrent callers only raise it. */
let drainThroughId = 0;

export function deferAfterTurn(label: string, run: () => Promise<void>): void {
  queue.push({ id: ++lastQueuedId, label, run });
}

/** Marks the work queued so far, for {@link drainDeferredTurnWorkThrough}. */
export function deferredTurnWorkMark(): number {
  return lastQueuedId;
}

export function pendingDeferredTurnWork(): number {
  return queue.length + (draining ? 1 : 0);
}

/** Run every queued job in order. Concurrent callers share one drain. */
export function drainDeferredTurnWork(): Promise<void> {
  return drainDeferredTurnWorkThrough(Number.POSITIVE_INFINITY);
}

/** Run the jobs queued up to `mark`, in order, and leave later ones queued. */
export function drainDeferredTurnWorkThrough(mark: number): Promise<void> {
  drainThroughId = Math.max(drainThroughId, mark);
  if (draining) return draining;
  const hasWork = () => queue.length > 0 && queue[0].id <= drainThroughId;
  if (!hasWork()) {
    drainThroughId = 0;
    return Promise.resolve();
  }
  draining = (async () => {
    while (hasWork()) {
      const job = queue.shift()!;
      const started = Date.now();
      try {
        await job.run();
        logger.info("deferredTurnWork", `${job.label} finished in ${Date.now() - started}ms`);
      } catch (error) {
        logger.warn("deferredTurnWork", `${job.label} failed`, { error: error });
      }
    }
    // Cleared in the same tick as the last check, so a caller arriving next
    // starts a new drain instead of joining one that has already stopped.
    draining = null;
    drainThroughId = 0;
  })();
  return draining;
}

/** Wait for queued work, but never longer than `timeoutMs` (shutdown). */
export async function drainDeferredTurnWorkWithin(timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = await Promise.race([
    drainDeferredTurnWork().then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  return finished;
}
