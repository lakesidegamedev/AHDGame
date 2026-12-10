import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { getGameState } from "@/lib/gameState";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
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

const publishSchema = z.object({
  auto: z.boolean().optional().default(false),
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
        // Newest first: the comparison table renders the head of this list.
        .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))
        .slice(0, MAX_QUARTERLY_REPORTS),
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

    if (parsed.data.auto !== true) {
      return errorResponse(400, "Only automatic quarterly reports are supported.");
    }
    const existingReports =
      (corporation as { quarterlyReports?: ExistingQuarterlyReport[] }).quarterlyReports ?? [];

    // The cadence gate is what stops the button becoming a share-price pump:
    // an off-cadence report would let a CEO re-book a favourable margin every
    // turn. Same rule the turn pass uses.
    if (!isQuarterlyReportDue(currentTurn, existingReports)) {
      const nextTurn = nextQuarterlyReportTurn(currentTurn, existingReports);
      return errorResponse(
        409,
        `Automatic reports are published once every ${QUARTERLY_REPORT_PERIOD_TURNS} turns. The next one is due on turn ${nextTurn}.`
      );
    }

    const period = `T${currentTurn}`;
    const title = `${corporation.name} quarterly report`;
    const liquidCapital = corporation.liquidCapital ?? 0;
    const sharePrice = corporation.sharePrice ?? 0;
    const totalShares = corporation.totalShares ?? 0;
    const marketCap = totalShares * sharePrice;

    const previousReport = existingReports
      .slice()
      .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0] as
      Partial<QuarterlyReport> | undefined;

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
    const draft = buildAutoQuarterlyReport({
      currentTurn,
      corp: corporation,
      homeCurrencyCode: resolveCorpLiquidCurrencyCode(corporation),
      homeFxRate: fxRateForCorpFromMap(corporation, fxByCurrency),
      exchangeRates: fxByCurrency,
      sectors,
      lastEarningsAnnualAnchor: lastEarnings,
      liquidCapitalLocal: liquidCapital,
      dividendRate: corporation.dividendRate ?? 0,
      totalShares: corporation.totalShares ?? 0,
      previousLiquidCapital: previousReport?.liquidCapital,
      previousSectorNpvAnchor: previousReport?.sectorNpv,
      previousTotalLiabilities: previousReport?.totalLiabilities,
      previousEquity: previousReport?.equity,
      dividendsPaid: 0,
      contingentLiabilitiesAnchor: 0,
    });

    const revenue = draft.revenue;
    const sectorNpv = draft.sectorNpv;
    const netIncome = draft.netIncome;
    const contingentLiabilities = draft.contingentLiabilities;
    const totalCosts = draft.totalCosts;
    const totalAssets = draft.totalAssets;
    const totalLiabilities = draft.totalLiabilities;
    const equity = draft.equity;
    const dividendRate = draft.dividendRate;
    const dividendsPaid = draft.dividendsPaid;
    const headcount = draft.headcount;
    const operatingCashFlow = draft.operatingCashFlow;
    const investingCashFlow = draft.investingCashFlow;
    const financingCashFlow = draft.financingCashFlow;
    const netCashChange = draft.netCashChange;
    const basicEps = draft.basicEps;
    const dilutedEps = draft.dilutedEps;
    const openingEquity = draft.openingEquity;
    const closingEquity = draft.closingEquity;
    const report: QuarterlyReport = {
      id: new ObjectId().toString(),
      period,
      publishedTurn: currentTurn,
      publishedAt: new Date(),
      publishedBy: "System",
      title,
      summary: "",
      revenue,
      totalCosts,
      netIncome,
      liquidCapital,
      sectorNpv,
      totalAssets,
      totalLiabilities,
      equity,
      sharePrice,
      marketCap,
      dividendRate,
      dividendsPaid,
      headcount,
      operatingCashFlow,
      investingCashFlow,
      financingCashFlow,
      netCashChange,
      basicEps,
      dilutedEps,
      openingEquity,
      closingEquity: closingEquity || equity,
      contingentLiabilities,
      auditorStatus: "unaudited",
      accountingPoliciesNote: "",
      resultsOfOperations: "",
      liquidityAndCapitalResources: "",
      materialChangesInFinancialCondition: "",
      highlights: [],
      risks: [],
      outlook: "",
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
