import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api/errors";
import { requireAntagonistToken } from "@/lib/api/requireAntagonistToken";
import {
  BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS,
  BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES,
  isBackgroundBatchDue,
  type BackgroundBatchBrief,
} from "@/lib/antagonist/rules/backgroundBatch";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { getDb } from "@/lib/mongodb";
import { ACTIVE_MACRO_COUNTRY_FILTER } from "@/lib/world/macro/retirement";
import type { MacroCountryState } from "@/lib/world/macro/types";

function parsePositiveInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * GET /api/internal/antagonist/background-brief
 * Returns batch due status and up to maxCountries sovereign background-macro
 * nations ordered stalest-first, then by highest population.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await requireAntagonistToken(request);
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const cadenceTurns = parsePositiveInt(
      url.searchParams.get("cadence"),
      BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS,
      1,
      168
    );
    const maxCountries = parsePositiveInt(
      url.searchParams.get("maxCountries"),
      BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES,
      1,
      32
    );

    const db = await getDb();
    const [gameState, docs] = await Promise.all([
      gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      ),
      macroCountriesCollection<MacroCountryState>(db)
        .find(
          {
            simulationTier: "background-macro",
            ...ACTIVE_MACRO_COUNTRY_FILTER,
          },
          {
            projection: {
              entityId: 1,
              displayName: 1,
              economicSystem: 1,
              population: 1,
              fiscalCapacity: 1,
              stability: 1,
              tradeExposure: 1,
              lastBackgroundBatchTurn: 1,
              backgroundPolicyOutlook: 1,
              nationalPolitics: 1,
            },
          }
        )
        .toArray(),
    ]);

    const currentTurn = typeof gameState?.currentTurn === "number" ? gameState.currentTurn : 0;

    const sorted = [...docs].sort((a, b) => {
      const turnA =
        typeof a.lastBackgroundBatchTurn === "number" ? a.lastBackgroundBatchTurn : -Infinity;
      const turnB =
        typeof b.lastBackgroundBatchTurn === "number" ? b.lastBackgroundBatchTurn : -Infinity;
      if (turnA !== turnB) return turnA - turnB;
      const popA = typeof a.population === "number" ? a.population : 0;
      const popB = typeof b.population === "number" ? b.population : 0;
      if (popA !== popB) return popB - popA;
      return String(a.entityId).localeCompare(String(b.entityId));
    });

    const selected = sorted.slice(0, maxCountries);
    const oldestTurn =
      selected.length > 0 && typeof selected[0].lastBackgroundBatchTurn === "number"
        ? selected[0].lastBackgroundBatchTurn
        : null;
    const due = selected.length > 0 && isBackgroundBatchDue(currentTurn, oldestTurn, cadenceTurns);

    const countries: BackgroundBatchBrief[] = selected.map((doc) => ({
      entityId: String(doc.entityId),
      displayName: doc.displayName ?? String(doc.entityId),
      economicSystem: doc.economicSystem === "planned" ? "planned" : "market",
      population: typeof doc.population === "number" ? doc.population : 0,
      fiscalCapacity: typeof doc.fiscalCapacity === "number" ? doc.fiscalCapacity : 0.2,
      stability: typeof doc.stability === "number" ? doc.stability : 0.65,
      tradeExposure: typeof doc.tradeExposure === "number" ? doc.tradeExposure : 0.4,
      lastBackgroundBatchTurn:
        typeof doc.lastBackgroundBatchTurn === "number" ? doc.lastBackgroundBatchTurn : null,
      growthPct:
        typeof doc.nationalPolitics?.economy?.growth === "number"
          ? doc.nationalPolitics.economy.growth
          : null,
      inflationPct:
        typeof doc.nationalPolitics?.economy?.inflation === "number"
          ? doc.nationalPolitics.economy.inflation
          : null,
      currentHeadline: doc.backgroundPolicyOutlook?.headline ?? null,
    }));

    return NextResponse.json(
      {
        due,
        currentTurn,
        cadenceTurns,
        lastBatchTurn: oldestTurn,
        maxCountries,
        countries,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
