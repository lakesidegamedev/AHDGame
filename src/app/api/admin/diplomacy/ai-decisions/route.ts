import { NextResponse } from "next/server";
import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { getDb } from "@/lib/mongodb";
import { nppForeignPolicyDecisionsCollection } from "@/lib/db/repositories/nppForeignPolicyDecisions";
import type { PersistedForeignPolicyDecision } from "@/lib/nppAutonomy/foreignPolicyShared";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/diplomacy/ai-decisions
 * Read-only audit ledger for Evil Keir & autonomous NPP foreign-policy decisions.
 */
export const GET = withAdminRoute(async (_auth, request: Request) => {
  const url = new URL(request.url);
  const country = url.searchParams.get("country")?.trim().toUpperCase() || null;
  const source = url.searchParams.get("source")?.trim() || null;
  const blockedOnly = url.searchParams.get("blockedOnly") === "true";
  const limitParam = Number(url.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(limitParam)
    ? Math.min(250, Math.max(10, Math.round(limitParam)))
    : 100;

  const filter: Record<string, unknown> = {};
  if (country) filter.countryId = country;
  if (source) filter.source = source;
  if (blockedOnly) filter.guardrailBlockReason = { $ne: null };

  const db = await getDb();
  const rows = await nppForeignPolicyDecisionsCollection<PersistedForeignPolicyDecision>(db)
    .find(filter)
    .sort({ turn: -1, createdAt: -1 })
    .limit(limit)
    .toArray();

  return NextResponse.json({
    decisions: rows.map((row) => ({
      id: row._id.toString(),
      countryId: row.countryId,
      turn: row.turn,
      mode: row.mode,
      source: row.source ?? "npp-autonomy",
      actionKind: row.antagonistActionKind ?? row.selected?.type ?? "no_action",
      targetCountryId: row.targetCountryId ?? row.selected?.targetCountryId ?? null,
      organizationId: row.organizationId ?? row.selected?.organizationId ?? null,
      conflictId: row.conflictId ?? row.selected?.conflictId ?? null,
      acted: row.acted,
      executed: row.executed ?? row.acted,
      executionStatus: row.executionStatus,
      executionNote: row.executionNote,
      guardrailBlockReason: row.guardrailBlockReason ?? null,
      rationale: row.rationale ?? row.selected?.reasons?.[0] ?? null,
      modelUsed: row.modelUsed ?? null,
      fallbackUsed: row.fallbackUsed === true,
      createdAt:
        row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    })),
  });
});
