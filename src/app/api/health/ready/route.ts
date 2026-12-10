import { getDb } from "@/lib/mongodb";
import { getGameState } from "@/lib/gameState";
import { getLatestCompletedTurnRealTime } from "@/lib/turn/turnLogQueries";
import { shouldStartHostedBackgroundServices } from "@/lib/startupMode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

declare global {
  var __ahdStartupMigrationsReady: boolean | undefined;
}

export async function GET() {
  const reasons: string[] = [];
  let turn: string = "unknown";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        const db = await getDb();
        await db.command({ ping: 1 }, { timeoutMS: 1800 });
        const state = await getGameState(db);
        if (state) {
          const last = await getLatestCompletedTurnRealTime(state);
          turn = !last || Date.now() - last.getTime() > 90 * 60_000 ? "degraded" : "ok";
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 2000);
      }),
    ]);
  } catch {
    reasons.push("mongodb_unavailable");
  } finally {
    clearTimeout(timer);
  }
  if (shouldStartHostedBackgroundServices(process.env) && !globalThis.__ahdStartupMigrationsReady) {
    reasons.push("startup_migrations_incomplete");
  }
  return Response.json(
    { status: reasons.length ? "unready" : "ready", reasons, checks: { turn } },
    { status: reasons.length ? 503 : 200, headers: { "Cache-Control": "no-store, no-transform" } }
  );
}
