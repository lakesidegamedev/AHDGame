import { NextResponse } from "next/server";
import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { collectProcStats } from "@/lib/observability/procStats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/health/procstats - Returns process RSS, V8 heap spaces,
 * recent turn heap deltas, and Project Svelte floor status.
 * Auth: requireAdmin()
 * Errors: 403
 */
export const GET = withAdminRoute(async () => {
  const procStats = collectProcStats();
  return NextResponse.json(procStats, {
    headers: { "Cache-Control": "no-store, no-transform" },
  });
});
