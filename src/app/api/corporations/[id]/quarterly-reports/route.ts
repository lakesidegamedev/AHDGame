import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { getGameState } from "@/lib/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { ObjectId } from "mongodb";
import { createNotification } from "@/lib/notifications";
import type { QuarterlyReport } from "@/lib/db/types/corporation";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const publishSchema = z.object({
  period: z.string().min(1).max(40),
  title: z.string().min(1).max(120),
  summary: z.string().min(1).max(2000),
  revenue: z.number().min(0),
  totalCosts: z.number().min(0),
  netIncome: z.number(),
  liquidCapital: z.number(),
  totalAssets: z.number().min(0),
  totalLiabilities: z.number().min(0),
  equity: z.number(),
  sharePrice: z.number().min(0),
  marketCap: z.number().min(0),
  dividendRate: z.number().min(0).max(100),
  dividendsPaid: z.number().min(0),
  headcount: z.number().int().min(0),
  highlights: z.array(z.string().min(1).max(300)).max(12).default([]),
  risks: z.array(z.string().min(1).max(300)).max(12).default([]),
  outlook: z.string().max(2000).default(""),
});

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const reports =
      (corporation as { quarterlyReports?: QuarterlyReport[] }).quarterlyReports ?? [];
    return NextResponse.json({
      reports: reports
        .slice()
        .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))
        .map((r) => ({
          id: r.id,
          period: r.period,
          publishedTurn: r.publishedTurn,
          publishedAt: r.publishedAt,
          publishedBy: r.publishedBy,
          title: r.title,
          summary: r.summary,
          revenue: r.revenue,
          totalCosts: r.totalCosts,
          netIncome: r.netIncome,
          liquidCapital: r.liquidCapital,
          totalAssets: r.totalAssets,
          totalLiabilities: r.totalLiabilities,
          equity: r.equity,
          sharePrice: r.sharePrice,
          marketCap: r.marketCap,
          dividendRate: r.dividendRate,
          dividendsPaid: r.dividendsPaid,
          headcount: r.headcount,
          highlights: r.highlights ?? [],
          risks: r.risks ?? [],
          outlook: r.outlook ?? "",
        })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const parsed = await parseJsonBody(request, publishSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const gameState = await getGameState();
    const currentTurn = gameState?.currentTurn ?? 0;

    const report: QuarterlyReport = {
      id: new ObjectId().toString(),
      period: parsed.data.period,
      publishedTurn: currentTurn,
      publishedAt: new Date(),
      publishedBy: auth.user.character?.name ?? "CEO",
      title: parsed.data.title,
      summary: parsed.data.summary,
      revenue: parsed.data.revenue,
      totalCosts: parsed.data.totalCosts,
      netIncome: parsed.data.netIncome,
      liquidCapital: parsed.data.liquidCapital,
      totalAssets: parsed.data.totalAssets,
      totalLiabilities: parsed.data.totalLiabilities,
      equity: parsed.data.equity,
      sharePrice: parsed.data.sharePrice,
      marketCap: parsed.data.marketCap,
      dividendRate: parsed.data.dividendRate,
      dividendsPaid: parsed.data.dividendsPaid,
      headcount: parsed.data.headcount,
      highlights: parsed.data.highlights,
      risks: parsed.data.risks,
      outlook: parsed.data.outlook,
    };

    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      {
        $push: { quarterlyReports: report } as never,
        $set: { updatedAt: new Date() },
      }
    );

    // Notify shareholders/CEO's account? At least notify the CEO's user (already acting).
    // Also create a system notification to the corporation owner for the record.
    try {
      if (corporation.userId) {
        await createNotification({
          userId: corporation.userId,
          type: "system",
          title: "Quarterly report published",
          message: `${report.title} (${report.period}) was published for ${corporation.name}.`,
          metadata: { corporationId: corporation._id.toString(), reportId: report.id },
        });
      }
    } catch {
      // non-fatal
    }

    return NextResponse.json({ ok: true, report });
  } catch (error) {
    return handleRouteError(error);
  }
}
