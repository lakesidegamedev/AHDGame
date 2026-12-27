import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { requireAntagonistToken } from "@/lib/api/requireAntagonistToken";
import { listEligibleAntagonistCountries } from "@/lib/antagonist/resolveHead";
import { resolveEvilKeirConfig } from "@/lib/antagonist/rules/config";
import type { EvilKeirConfig } from "@/lib/db/types/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getDb } from "@/lib/mongodb";

/** GET /api/internal/antagonist/eligible lists explicit + auto-eligible NPP-governed countries. */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await requireAntagonistToken(request);
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const gameState = await gameStateCollection<{
      _id: string;
      preset?: string;
      evilKeirConfig?: Partial<EvilKeirConfig>;
    }>(db).findOne({ _id: "current" }, { projection: { preset: 1, evilKeirConfig: 1 } });

    const config = resolveEvilKeirConfig(gameState?.evilKeirConfig);
    const countries = await listEligibleAntagonistCountries(db, config, gameState?.preset);
    return NextResponse.json(
      { enabled: config.enabled, mode: config.mode, countries },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
