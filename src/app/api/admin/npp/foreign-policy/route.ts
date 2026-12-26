import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveEvilKeirConfig } from "@/lib/antagonist/rules/config";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getDb } from "@/lib/mongodb";
import {
  summarizeForeignPolicyLedger,
  type ForeignPolicyLedgerDecision,
} from "@/lib/nppAutonomy/foreignPolicyLedger";
import {
  foreignPolicyModeFrom,
  foreignPolicyStageFrom,
} from "@/lib/nppAutonomy/foreignPolicyRollout";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { conflictsCollection } from "@/lib/db/repositories/conflicts";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { nppForeignPolicyDecisionsCollection } from "@/lib/db/repositories/nppForeignPolicyDecisions";

const LEDGER_WINDOW_TURNS = 120;
const LEDGER_DOCUMENT_LIMIT = 5_000;

const evilKeirUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(["off", "shadow", "active"]).optional(),
  aggression: z.enum(["cautious", "opportunistic", "hawkish"]).optional(),
  countries: z.array(z.string().trim().min(2).max(3)).max(20).optional(),
  dailyActionCap: z.number().int().min(1).max(24).optional(),
  nukeLockoutTurn: z.number().int().min(0).max(10000).optional(),
});

function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 10_000) / 100;
}

/** GET /api/admin/npp/foreign-policy returns a bounded operational ledger. */
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;
  const fromTurn = Math.max(0, currentTurn - LEDGER_WINDOW_TURNS + 1);

  const [decisions, embargoes, tradeSnapshots, activeConflictCount] = await Promise.all([
    nppForeignPolicyDecisionsCollection<ForeignPolicyLedgerDecision>(db)
      .find({ turn: { $gte: fromTurn } })
      .sort({ turn: -1, countryId: 1 })
      .limit(LEDGER_DOCUMENT_LIMIT)
      .toArray(),
    tradeEmbargoesCollection(db).find({}).toArray(),
    tradeFlowSnapshotsCollection(db).find({}).sort({ turn: -1 }).limit(2).toArray(),
    conflictsCollection(db).countDocuments({
      status: { $in: ["active", "escalating", "winding_down"] },
    }),
  ]);

  const activeEmbargoes = embargoes.filter(
    (embargo) => embargo.expiresTurn == null || embargo.expiresTurn >= currentTurn
  );
  const temporaryDurations = embargoes
    .filter((embargo) => embargo.expiresTurn != null)
    .map((embargo) => Math.max(0, embargo.expiresTurn! - embargo.createdTurn));
  const currentTrade = tradeSnapshots[0]?.world.grossVolume ?? 0;
  const previousTrade = tradeSnapshots[1]?.world.grossVolume ?? 0;

  return NextResponse.json({
    currentTurn,
    fromTurn,
    throughTurn: currentTurn,
    documentLimitReached: decisions.length >= LEDGER_DOCUMENT_LIMIT,
    rollout: {
      mode: foreignPolicyModeFrom(gameState?.nppForeignPolicyMode),
      stage: foreignPolicyStageFrom(gameState?.nppForeignPolicyStage),
    },
    evilKeirConfig: resolveEvilKeirConfig(gameState?.evilKeirConfig),
    evilKeirAudit: {
      updatedBy: gameState?.evilKeirConfigBy ?? null,
      updatedAt: gameState?.evilKeirConfigAt ?? null,
    },
    summary: summarizeForeignPolicyLedger(decisions),
    embargoes: {
      active: activeEmbargoes.length,
      activePairs: new Set(
        activeEmbargoes.map((embargo) => `${embargo.sourceCountry}:${embargo.targetCountry}`)
      ).size,
      averageTemporaryDurationTurns:
        temporaryDurations.length > 0
          ? Math.round(
              (temporaryDurations.reduce((sum, duration) => sum + duration, 0) /
                temporaryDurations.length) *
                100
            ) / 100
          : 0,
    },
    trade: {
      currentTurn: tradeSnapshots[0]?.turn ?? null,
      grossVolume: currentTrade,
      previousGrossVolume: previousTrade,
      changePercent: percentChange(currentTrade, previousTrade),
    },
    activeConflictCount,
  });
});

/** PATCH /api/admin/npp/foreign-policy updates Evil Keir antagonist controls. */
export const PATCH = withAdminRoute(async (auth, request: Request) => {
  const parsed = await parseJsonBody(request, evilKeirUpdateSchema);
  if (!parsed.success) {
    return errorResponse(parsed.status, parsed.error);
  }
  const db = await getDb();
  const current = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { evilKeirConfig: 1 } }
  );
  const existing = resolveEvilKeirConfig(current?.evilKeirConfig);
  const countries = parsed.data.countries
    ? (parsed.data.countries
        .map((code) => code.toUpperCase() as CountryId)
        .filter((code) => code in COUNTRY_CONFIGS) as CountryId[])
    : existing.countries;

  const next = resolveEvilKeirConfig({
    ...existing,
    ...parsed.data,
    countries,
  });
  const now = new Date();
  const nowIso = now.toISOString();

  await gameStateCollection(db).updateOne(
    { _id: "current" },
    {
      $set: {
        evilKeirConfig: next,
        evilKeirConfigBy: auth.admin.username,
        evilKeirConfigAt: nowIso,
        updatedAt: now,
      },
    }
  );

  return NextResponse.json({
    ok: true,
    evilKeirConfig: next,
    evilKeirAudit: {
      updatedBy: auth.admin.username,
      updatedAt: nowIso,
    },
  });
});
