import type { AnyBulkWriteOperation } from "mongodb";
import { NextResponse } from "next/server";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireAntagonistToken } from "@/lib/api/requireAntagonistToken";
import { parseJsonBody } from "@/lib/api/validate";
import {
  backgroundBatchPayloadSchema,
  clampBackgroundBatchDecision,
} from "@/lib/antagonist/rules/backgroundBatch";
import { getCountryBriefsCollection } from "@/lib/db/collections/countryBriefs";
import type { CountryBrief } from "@/lib/db/types/countryBrief";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { getDb } from "@/lib/mongodb";
import { ACTIVE_MACRO_COUNTRY_FILTER } from "@/lib/world/macro/retirement";
import type { MacroCountryState } from "@/lib/world/macro/types";

/**
 * POST /api/internal/antagonist/background-batch
 * Validates and clamps a batch of background-nation AI policy decisions, then
 * persists updates to macroCountries and countryBriefs in batched bulkWrites.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const auth = await requireAntagonistToken(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, backgroundBatchPayloadSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const entityIds = [...new Set(parsed.data.decisions.map((d) => d.entityId))];

    const [gameState, docs] = await Promise.all([
      gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      ),
      macroCountriesCollection<MacroCountryState>(db)
        .find(
          {
            entityId: { $in: entityIds as MacroCountryState["entityId"][] },
            simulationTier: "background-macro",
            ...ACTIVE_MACRO_COUNTRY_FILTER,
          },
          {
            projection: {
              entityId: 1,
              displayName: 1,
              tradeExposure: 1,
              stability: 1,
            },
          }
        )
        .toArray(),
    ]);

    const currentTurn = typeof gameState?.currentTurn === "number" ? gameState.currentTurn : 0;
    const byId = new Map(docs.map((doc) => [String(doc.entityId).toUpperCase(), doc]));
    const now = new Date();

    const macroOps: AnyBulkWriteOperation<MacroCountryState>[] = [];
    const briefOps: AnyBulkWriteOperation<CountryBrief>[] = [];
    const skippedEntityIds: string[] = [];

    for (const decision of parsed.data.decisions) {
      const current = byId.get(decision.entityId);
      if (!current) {
        skippedEntityIds.push(decision.entityId);
        continue;
      }

      const clamped = clampBackgroundBatchDecision(decision, {
        tradeExposure: current.tradeExposure,
        stability: current.stability,
      });

      macroOps.push({
        updateOne: {
          filter: { entityId: current.entityId },
          update: {
            $set: {
              tradeExposure: clamped.tradeExposure,
              stability: clamped.stability,
              lastBackgroundBatchTurn: currentTurn,
              backgroundPolicyOutlook: {
                tradeStance: clamped.tradeStance,
                fiscalStance: clamped.fiscalStance,
                alignmentTilt: clamped.alignmentTilt,
                headline: clamped.headline,
                rationale: clamped.rationale,
                updatedTurn: currentTurn,
              },
              updatedAt: now,
            },
          },
        },
      });

      const briefId = `${current.entityId}:outlook:batch-${currentTurn}`;
      const briefDoc: CountryBrief = {
        _id: briefId,
        countryId: String(current.entityId),
        kind: "outlook",
        turn: currentTurn,
        headline: clamped.headline,
        body: clamped.rationale,
        actions: [{ kind: "trade", label: "World trade", href: "/world/trade" }],
        createdAt: now,
      };
      briefOps.push({
        updateOne: {
          filter: { _id: briefId },
          update: { $set: briefDoc },
          upsert: true,
        },
      });
    }

    if (macroOps.length > 0) {
      await macroCountriesCollection<MacroCountryState>(db).bulkWrite(macroOps, { ordered: false });
    }
    if (briefOps.length > 0) {
      await getCountryBriefsCollection(db).bulkWrite(briefOps, { ordered: false });
    }

    return NextResponse.json(
      {
        ok: true,
        currentTurn,
        updatedCount: macroOps.length,
        briefCount: briefOps.length,
        skippedEntityIds,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
