import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { getCachedGameStateCore } from "@/lib/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import {
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import {
  buildAutoQuarterlyReport,
  isQuarterlyReportDue,
  MAX_QUARTERLY_REPORTS,
  nextQuarterlyReportTurn,
  QUARTERLY_REPORT_PERIOD_TURNS,
  type ExistingQuarterlyReport,
} from "@/lib/turn/corporation/autoQuarterlyReport";
import { ObjectId } from "mongodb";
import { createNotification } from "@/lib/notifications";
import type { QuarterlyReport } from "@/lib/db/types/corporation";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// Every financial field is optional: a manual report may omit any leg, and an
// auto report is derived server-side. Omitted is NOT zero - a dormant corp
// legitimately reports zero revenue, so the two must stay distinguishable.
const publishSchema = z.object({
  auto: z.boolean().optional().default(false),
  period: z.string().max(40).optional(),
  title: z.string().max(120).optional(),
  summary: z.string().max(2000).default(""),
  revenue: z.number().min(0).optional(),
  totalCosts: z.number().min(0).optional(),
  netIncome: z.number().optional(),
  liquidCapital: z.number().optional(),
  totalAssets: z.number().min(0).optional(),
  totalLiabilities: z.number().min(0).optional(),
  equity: z.number().optional(),
  sharePrice: z.number().min(0).optional(),
  marketCap: z.number().min(0).optional(),
  dividendRate: z.number().min(0).max(100).optional(),
  dividendsPaid: z.number().min(0).optional(),
  headcount: z.number().int().min(0).optional(),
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
    const gameState = await getCachedGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 0;
    const autoReportDue = isQuarterlyReportDue(currentTurn, reports);
    const nextAutoReportTurn =
      currentTurn > 0
        ? autoReportDue
          ? currentTurn
          : nextQuarterlyReportTurn(currentTurn, reports)
        : null;
    return NextResponse.json({
      reports: reports
        .slice()
        // Newest first: the comparison table renders the head of this list.
        .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))
        .slice(0, MAX_QUARTERLY_REPORTS),
      nextAutoReportTurn,
      autoReportDue,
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

    const gameState = await getCachedGameStateCore();
    const currentTurn = gameState?.currentTurn ?? 0;

    const auto = parsed.data.auto === true;
    const existingReports =
      (corporation as { quarterlyReports?: ExistingQuarterlyReport[] }).quarterlyReports ?? [];

    // The cadence gate is what stops the button becoming a share-price pump:
    // an off-cadence report would let a CEO re-book a favourable margin every
    // turn. Same rule the turn pass uses.
    if (auto && !isQuarterlyReportDue(currentTurn, existingReports)) {
      const nextTurn = nextQuarterlyReportTurn(currentTurn, existingReports);
      return errorResponse(
        409,
        `Automatic reports are published once every ${QUARTERLY_REPORT_PERIOD_TURNS} turns. The next one is due on turn ${nextTurn}.`
      );
    }

    const period =
      parsed.data.period && parsed.data.period.trim().length > 0
        ? parsed.data.period
        : `T${currentTurn}`;
    const title =
      parsed.data.title && parsed.data.title.trim().length > 0
        ? parsed.data.title
        : `${corporation.name} quarterly report`;
    const liquidCapital = parsed.data.liquidCapital ?? corporation.liquidCapital ?? 0;
    const sharePrice = parsed.data.sharePrice ?? corporation.sharePrice ?? 0;
    const totalShares = corporation.totalShares ?? 0;
    const marketCap =
      parsed.data.marketCap && parsed.data.marketCap > 0
        ? parsed.data.marketCap
        : totalShares * sharePrice;

    // Manual reports fall back to the corp's own stored figures only for legs
    // the CEO left out. Balance-sheet values carried forward from the previous
    // report are better than a fabricated zero.
    const previousReport = existingReports
      .slice()
      .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0] as
      Partial<QuarterlyReport> | undefined;

    let revenue = parsed.data.revenue ?? previousReport?.revenue ?? 0;
    let netIncome = parsed.data.netIncome ?? previousReport?.netIncome ?? 0;
    let totalCosts = parsed.data.totalCosts ?? Math.max(0, revenue - netIncome);
    let totalAssets = parsed.data.totalAssets ?? previousReport?.totalAssets ?? liquidCapital;
    let totalLiabilities = parsed.data.totalLiabilities ?? previousReport?.totalLiabilities ?? 0;
    let equity = parsed.data.equity ?? totalAssets - totalLiabilities;
    let dividendRate = parsed.data.dividendRate ?? corporation.dividendRate ?? 0;
    const dividendsPaid = parsed.data.dividendsPaid ?? 0;
    let headcount = parsed.data.headcount ?? previousReport?.headcount ?? 0;

    if (auto) {
      // Derived server-side from earned sector revenue and the rolling earnings
      // history, so the reported margin is the corp's real one. `earningsHistory`
      // is annualised anchor; the builder de-annualises it and both legs come
      // back in home currency per turn.
      const fxByCurrency = authoritativeCurrencyRates(
        await exchangeRatesCollection(db).find({}).toArray()
      );
      // full-read(corporateSectors): auto report needs sector revenue, country and workers
      const sectors = await corporateSectorsCollection(db)
        .find({ corporationId: corporation._id })
        .toArray();
      const earningsHistory = (corporation as { earningsHistory?: number[] }).earningsHistory ?? [];
      const lastEarnings =
        earningsHistory.length > 0 ? earningsHistory[earningsHistory.length - 1] : 0;
      // Settled figures from the most recent corporationHistory row, so the
      // report matches the income statement rather than a pro-forma estimate.
      const latestHistory = await corporationHistoryCollection(db).findOne(
        { corporationId: corporation._id },
        { sort: { turn: -1 } }
      );
      const realizedLocal =
        latestHistory && typeof latestHistory.revenue === "number"
          ? {
              revenue: latestHistory.revenue,
              totalCosts: latestHistory.totalCosts ?? 0,
              netIncome: latestHistory.income ?? 0,
            }
          : undefined;
      const draft = buildAutoQuarterlyReport({
        currentTurn,
        corp: corporation,
        homeCurrencyCode: resolveCorpLiquidCurrencyCode(corporation),
        homeFxRate: fxRateForCorpFromMap(corporation, fxByCurrency),
        exchangeRates: fxByCurrency,
        sectors,
        lastEarningsAnnualAnchor: lastEarnings,
        liquidCapitalLocal: liquidCapital,
        dividendRate,
        realizedLocal,
      });
      revenue = parsed.data.revenue ?? draft.revenue;
      netIncome = parsed.data.netIncome ?? draft.netIncome;
      totalCosts = parsed.data.totalCosts ?? draft.totalCosts;
      totalAssets = parsed.data.totalAssets ?? draft.totalAssets;
      totalLiabilities = parsed.data.totalLiabilities ?? draft.totalLiabilities;
      equity = parsed.data.equity ?? draft.equity;
      dividendRate = parsed.data.dividendRate ?? draft.dividendRate;
      headcount = parsed.data.headcount ?? draft.headcount;
    }

    const report: QuarterlyReport = {
      id: new ObjectId().toString(),
      period,
      publishedTurn: currentTurn,
      publishedAt: new Date(),
      publishedBy: auto ? "System" : (auth.user.character?.name ?? "CEO"),
      title,
      summary: parsed.data.summary,
      revenue,
      totalCosts,
      netIncome,
      liquidCapital,
      totalAssets,
      totalLiabilities,
      equity,
      sharePrice,
      marketCap,
      dividendRate,
      dividendsPaid,
      headcount,
      highlights: parsed.data.highlights,
      risks: parsed.data.risks,
      outlook: parsed.data.outlook,
    };

    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      {
        $push: {
          quarterlyReports: { $each: [report], $slice: -MAX_QUARTERLY_REPORTS },
        } as never,
        $set: { updatedAt: new Date() },
      }
    );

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
