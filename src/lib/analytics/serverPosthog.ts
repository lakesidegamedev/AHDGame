import { PostHog } from "posthog-node";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "mongodb";
import type { GameIteration } from "@/lib/db/types/gameState";
import { gameEventEnvelope } from "./gameEventEnvelope";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { analyticsRecordsCollection } from "@/lib/db/repositories/analyticsRecords";

const QUEUE_LIMIT = 512;
const FLUSH_BATCH_LIMIT = 2;
const FLUSH_WAIT_MS = 2_000;

let client: PostHog | null = null;

export function getServerPosthogClient(): PostHog | null {
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return null;
  client ??= new PostHog(key, {
    host: "https://us.i.posthog.com",
    flushAt: 1000,
    flushInterval: 0,
    maxQueueSize: 2048,
  });
  return client;
}

type CachedEnvelope = {
  turn: number;
  expiresAt: number;
  value: Promise<{ iteration?: GameIteration }>;
};

import { createDbScopedCache } from "@/lib/db/clientScopedCache";
const envelopeCache = createDbScopedCache<CachedEnvelope>();

type PendingEvent = {
  db?: Db;
  markerId?: string;
  turn: number;
  message: Parameters<PostHog["capture"]>[0];
};

const pendingEvents: PendingEvent[] = [];
const queueStats = { droppedPending: 0, droppedScoped: 0, eventDeferrals: 0 };
let activeFlush: Promise<void> | undefined;
let flushRequested = false;

/** An event carried into multiple drain windows accrues a deferral in each. */
export function getServerPosthogQueueStats() {
  return { ...queueStats, pending: pendingEvents.length };
}

function enqueue(queue: PendingEvent[], event: PendingEvent): void {
  if (queue.length < QUEUE_LIMIT) queue.push(event);
  else if (queue === pendingEvents) queueStats.droppedPending++;
  else queueStats.droppedScoped++;
}

const turnScope = new AsyncLocalStorage<{
  events: PendingEvent[];
  committed: boolean;
  disabled: boolean;
}>();

/** Keep turn outcomes isolated from concurrent request flushes until commit. */
export async function withServerTurnAnalytics<T>(callback: () => Promise<T>): Promise<T> {
  const scope = { events: [] as PendingEvent[], committed: false, disabled: false };
  return turnScope.run(scope, async () => {
    try {
      return await callback();
    } finally {
      // Failed, sandbox and local turns never release their buffered outcomes.
      scope.events.length = 0;
      if (!scope.committed) scope.disabled = true;
    }
  });
}

/** The turn shell calls this only after durable game-state commit. */
export function markServerTurnAnalyticsCommitted(options: { emit?: boolean } = {}): void {
  const scope = turnScope.getStore();
  if (!scope || scope.committed) return;
  scope.committed = true;
  scope.disabled = options.emit === false;
  if (!scope.disabled) {
    for (const event of scope.events) enqueue(pendingEvents, event);
  }
  scope.events.length = 0;
}

async function getIterationForTurn(db: Db, turn: number): Promise<GameIteration | undefined> {
  const cached = envelopeCache.peek(db);
  if (cached && cached.turn === turn && cached.expiresAt > Date.now()) {
    return (await cached.value).iteration;
  }
  const value = gameStateCollection<{
    _id: string;
    currentTurn?: number;
    iteration?: GameIteration;
  }>(db)
    .findOne({ _id: "current" }, { projection: { currentTurn: 1, iteration: 1 } })
    .then((gameState) => ({ iteration: gameState?.iteration }));
  envelopeCache.set(db, { turn, expiresAt: Date.now() + 5000, value });
  return (await value).iteration;
}

/** Emit a scalar-only game event. Player action events use the client consent gate instead. */
export async function captureServerGameEvent(input: {
  db?: Db;
  event: string;
  distinctId: string;
  turn: number;
  iteration?: GameIteration | null;
  nationId?: string;
  flush?: boolean;
  insertId?: string;
  properties?: Record<string, string | number | boolean>;
}): Promise<void> {
  try {
    const scope = turnScope.getStore();
    if (scope?.disabled) return;
    if (!getServerPosthogClient()) return;
    const iteration =
      input.iteration ?? (input.db ? await getIterationForTurn(input.db, input.turn) : null);
    if (scope?.disabled) return;
    const envelope = gameEventEnvelope(iteration, input.turn);
    const message: PendingEvent["message"] = {
      distinctId: input.distinctId,
      event: input.event,
      properties: {
        ...input.properties,
        ...envelope,
        ...(input.nationId && /^[A-Z]{2,3}$/.test(input.nationId)
          ? { nation_id: input.nationId }
          : {}),
        ...(input.insertId ? { $insert_id: input.insertId } : {}),
        $process_person_profile: false,
      },
    };
    // $insert_id is useful for tracing, but is not a PostHog delivery deduplication
    // guarantee. Persist claims together at flush instead of adding a query per row.
    const markerId = input.insertId
      ? `posthog-event:${createHash("sha256")
          .update(JSON.stringify([envelope.iteration_id, input.event, input.insertId]))
          .digest("hex")}`
      : undefined;
    if (markerId && !input.db) return;
    const queue = scope && !scope.committed ? scope.events : pendingEvents;
    enqueue(queue, { db: input.db, markerId, turn: envelope.turn_number, message });
    if (input.flush) await flushServerPosthog();
  } catch {
    // Telemetry failures must never affect an action or turn phase.
  }
}

export function flushServerPosthog(): Promise<void> {
  const scope = turnScope.getStore();
  if (scope && (scope.disabled || !scope.committed)) return Promise.resolve();
  if (activeFlush) {
    flushRequested = true;
    return activeFlush;
  }

  let expired = false;
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<void>((resolve) => {
    timeout = setTimeout(() => {
      expired = true;
      queueStats.eventDeferrals += pendingEvents.length;
      resolve();
    }, FLUSH_WAIT_MS);
  });
  const drain = Promise.resolve()
    .then(async () => {
      const posthog = getServerPosthogClient();
      if (!posthog) return;
      for (let batch = 0; batch < FLUSH_BATCH_LIMIT && !expired; batch++) {
        flushRequested = false;
        await flushBatch(posthog, pendingEvents.splice(0));
        if (pendingEvents.length === 0 && !flushRequested) break;
      }
    })
    .catch(() => {
      // The SDK owns captured items. Untouched events stay queued for the next flush.
    })
    .finally(() => {
      clearTimeout(timeout);
      if (!expired) queueStats.eventDeferrals += pendingEvents.length;
      activeFlush = undefined;
    });

  // Keep the settled deadline available until the physical drain finishes.
  activeFlush = Promise.race([drain, deadline]);
  return activeFlush;
}

async function flushBatch(posthog: PostHog, batch: PendingEvent[]): Promise<void> {
  const claimGroups = new Map<Db, Map<string, PendingEvent>>();
  for (const event of batch) {
    if (!event.markerId || !event.db) continue;
    let group = claimGroups.get(event.db);
    if (!group) {
      group = new Map();
      claimGroups.set(event.db, group);
    }
    if (!group.has(event.markerId)) group.set(event.markerId, event);
  }

  const claimedEvents = new Set<PendingEvent>();
  for (const [db, group] of claimGroups) {
    for (const claimed of await claimMarkerGroup(db, group)) {
      claimedEvents.add(claimed);
    }
  }
  for (const event of batch) {
    if (event.markerId && !claimedEvents.has(event)) continue;
    try {
      posthog.capture(event.message);
    } catch {
      // One malformed SDK item must not prevent the remaining batch.
    }
  }
  await posthog.flush();
}

async function claimMarkerGroup(db: Db, group: Map<string, PendingEvent>): Promise<PendingEvent[]> {
  const events = [...group.values()];
  try {
    const result = await analyticsRecordsCollection<{ _id: string; value: number }>(db).bulkWrite(
      events.map((event) => ({
        updateOne: {
          filter: { _id: event.markerId! },
          update: { $setOnInsert: { value: event.turn } },
          upsert: true,
        },
      })),
      { ordered: false }
    );
    const claimed: PendingEvent[] = [];
    for (const index of Object.keys(result.upsertedIds)) {
      const event = events[Number(index)];
      if (event) claimed.push(event);
    }
    return claimed;
  } catch {
    // Ownership is uncertain. Suppressing these outcomes preserves at-most-once emission.
    return [];
  }
}
