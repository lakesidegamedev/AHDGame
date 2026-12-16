import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { turnLogsCollection } from "@/lib/db/repositories/turnLogs";

/**
 * GET /api/admin/logs/hourly
 * Fetch the last 24 hours of turn logs (verbose hourly logging).
 */
// Auth: requireAdmin
// Errors: 403
export const GET = withAdminRoute(async (_auth) => {
  const db = await getDb();

  // Fetch last 24 hours of logs, sorted newest first
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const logs = await turnLogsCollection(db)
    .find({ createdAt: { $gte: twentyFourHoursAgo } })
    .sort({ createdAt: -1 })
    .toArray();

  return NextResponse.json({
    logs: logs.map((log) => ({
      id: log._id.toString(),
      turn: log.turn,
      year: log.year,
      gameTime: log.gameTime,
      realTime: log.realTime,
      durationMs: log.durationMs,
      success: log.success,
      warnings: log.warnings,
      phaseStatuses: log.phaseStatuses ?? null,
      phases: log.phases,
      createdAt: log.createdAt,
    })),
    count: logs.length,
  });
});
