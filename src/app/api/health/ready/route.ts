import { getDb } from "@/lib/mongodb";
import { serverEnv } from "@/lib/config/read";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getLatestCompletedTurnRealTime } from "@/lib/turn/turnLogQueries";
import { shouldStartHostedBackgroundServices } from "@/lib/startupMode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

declare global {
  var __ahdStartupMigrationsReady: boolean | undefined;
}

async function bounded<T>(work: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function GET() {
  const reasons: string[] = [];
  let turn = "degraded";
  try {
    const db = await bounded(
      (async () => {
        const connected = await getDb();
        await connected.command({ ping: 1 }, { timeoutMS: 1800 });
        return connected;
      })(),
      2000
    );
    try {
      turn = await bounded(
        (async () => {
          const state = await gameStateCollection(db).findOne(
            { _id: "current" },
            { projection: { _id: 1, currentTurn: 1, iteration: 1 } }
          );
          if (!state) return "degraded";
          const last = await getLatestCompletedTurnRealTime(state);
          return !last || Date.now() - last.getTime() > 90 * 60_000 ? "degraded" : "ok";
        })(),
        2000
      );
    } catch {
      // Heartbeat telemetry is advisory and must not remove healthy web instances.
    }
  } catch {
    reasons.push("mongodb_unavailable");
  }
  if (shouldStartHostedBackgroundServices(serverEnv()) && !globalThis.__ahdStartupMigrationsReady) {
    reasons.push("startup_migrations_incomplete");
  }
  return Response.json(
    { status: reasons.length ? "unready" : "ready", reasons, checks: { turn } },
    { status: reasons.length ? 503 : 200, headers: { "Cache-Control": "no-store" } }
  );
}
