// GET/POST /api/admin/econometrics - pure in-memory balance audits, What-If
// spending simulations, policy bundle stress tests, and hypothesis testing.
// Auth: requireAdmin (junior devs may GET; POST requires admin).
import { NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { BoundedLruMap } from "@/lib/db/clientScopedCache";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { parseJsonBody } from "@/lib/api/validate";
import {
  runAppropriationsDeliveryAudit,
  runCorporateMarginShockAudit,
  runVoterApprovalRoiAudit,
} from "@/lib/econometrics/rules/approvalAndMarginsAudit";
import { runPoliticalLawRoiAudit } from "@/lib/econometrics/rules/catalogAudit";
import {
  runComparativeEffectiveness,
  runEconomistSuite,
} from "@/lib/econometrics/rules/comparativeEffectiveness";
import { testHypothesis } from "@/lib/econometrics/rules/hypothesisEngine";
import {
  SPENDING_CHANNELS,
  generateSyntheticEconometricPanel,
  runSpendingElasticityAudit,
} from "@/lib/econometrics/rules/spendingElasticity";
import { runTaxLafferAudit } from "@/lib/econometrics/rules/taxLafferAudit";
import {
  evaluateBalanceGate,
  simulatePolicyBundle,
  simulateWhatIfSpending,
} from "@/lib/econometrics/rules/whatIfAndPortfolio";
import { loadCountryFiscalBases } from "@/lib/econometrics/seedBases";
import { LAW_COUNTRY_IDS, type LawCountryId } from "@/lib/politicalLegislation/types";

const QuerySchema = z.object({
  year: z.coerce.number().int().min(1953).max(2050).default(2027),
  turns: z.coerce.number().int().min(12).max(600).default(180),
  countries: z.string().optional(),
});

const PostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("what_if"),
    channel: z.enum(SPENDING_CHANNELS),
    proposedHalfSat: z.number().finite().positive().max(1_000_000),
    proposedBaselinePerCapita: z.number().finite().positive().max(1_000_000).optional(),
  }),
  z.object({
    action: z.literal("bundle"),
    countryId: z.enum(LAW_COUNTRY_IDS),
    year: z.number().int().min(1953).max(2050).default(2027),
    presetName: z.enum(["welfare_expansion", "fiscal_austerity", "defense_buildup"]).optional(),
    laws: z
      .array(
        z.object({
          lawId: z.string().min(1).max(120),
          level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
          fundingRatio: z.number().finite().min(0).max(2).optional(),
        })
      )
      .max(120)
      .optional(),
  }),
  z.object({
    action: z.literal("hypothesis"),
    x: z.string().min(1).max(120),
    y: z.string().min(1).max(120),
    controls: z.array(z.string().min(1).max(120)).max(10).optional(),
    method: z.enum(["ols", "panel_fe", "did", "dose_response"]).default("dose_response"),
    lag: z.number().int().min(0).max(100).default(0),
    expectedDirection: z.enum(["positive", "negative", "any"]).default("any"),
  }),
]);

const ECONOMETRICS_CACHE_TTL_MS = 10 * 60_000;
const econometricsGetCache = new BoundedLruMap<
  string,
  { expiresAt: number; payload: Record<string, unknown> }
>(24);

export async function GET(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`admin:econometrics:get:${auth.admin.userId}`, 10, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { searchParams } = new URL(request.url);
    const parsed = QuerySchema.safeParse({
      year: searchParams.get("year") ?? undefined,
      turns: searchParams.get("turns") ?? undefined,
      countries: searchParams.get("countries") ?? undefined,
    });
    if (!parsed.success) return errorResponse(400, "Invalid query parameters");

    const { year, turns, countries: countriesRaw } = parsed.data;
    const countryFilter = countriesRaw?.trim()
      ? countriesRaw
          .split(",")
          .map((c) => c.trim().toUpperCase())
          .filter((c): c is LawCountryId => (LAW_COUNTRY_IDS as readonly string[]).includes(c))
      : undefined;

    const loaded = loadCountryFiscalBases(year, countryFilter);
    if (loaded.length === 0) {
      return errorResponse(400, "No fiscal seed bases found for requested year/countries");
    }

    const countries = loaded.map((c) => ({ countryId: c.countryId, base: c.base }));
    const countryIds = loaded.map((c) => c.countryId);
    const cacheKey = `${year}:${turns}:${[...countryIds].sort().join(",")}`;
    const now = Date.now();
    const cached = econometricsGetCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return NextResponse.json(cached.payload);
    }
    econometricsGetCache.prune((entry) => entry.expiresAt <= now);

    const lawReport = runPoliticalLawRoiAudit({ countries, year });
    const spendReport = runSpendingElasticityAudit({ turns });
    const taxReport = runTaxLafferAudit({ countries: countryIds, year });
    const approvalReport = runVoterApprovalRoiAudit(countries, year);
    const marginReport = runCorporateMarginShockAudit(year);
    const deliveryReport = runAppropriationsDeliveryAudit();
    const comparativeReport = runComparativeEffectiveness(spendReport);
    const suiteReport = runEconomistSuite({
      lawReport,
      spendReport,
      taxReport,
      approvalReport,
      marginReport,
      deliveryReport,
      comparativeReport,
    });
    const gate = evaluateBalanceGate(suiteReport);

    const payload = {
      year,
      turns,
      countries: countryIds,
      lawsAudited: lawReport.lawsAudited,
      taxSlidersAudited: taxReport.taxSlidersAudited,
      gate,
      counts: suiteReport.counts,
      scorecard: suiteReport.scorecard,
      crossCountrySkew: lawReport.crossCountrySkew.slice(0, 20),
      marginHighlights: marginReport.categories.map((c) => ({
        category: c.category,
        topSector: c.topSector,
        topDeltaPp: c.topDeltaPp,
        maxAbsDeltaPp: c.maxAbsDeltaPp,
      })),
      showdowns: comparativeReport.showdowns.slice(0, 10),
      deficitTrapLaws: approvalReport.deficitTrapLaws.slice(0, 10),
      flags: suiteReport.allFlags.slice(0, 150),
    };
    econometricsGetCache.set(cacheKey, {
      expiresAt: now + ECONOMETRICS_CACHE_TTL_MS,
      payload,
    });
    return NextResponse.json(payload);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`admin:econometrics:post:${auth.admin.userId}`, 20, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, PostSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const payload = parsed.data;
    if (payload.action === "what_if") {
      const result = simulateWhatIfSpending({
        channel: payload.channel,
        proposedHalfSat: payload.proposedHalfSat,
        proposedBaselinePerCapita: payload.proposedBaselinePerCapita,
      });
      return NextResponse.json({ action: payload.action, result });
    }

    if (payload.action === "bundle") {
      const loaded = loadCountryFiscalBases(payload.year, [payload.countryId]);
      if (loaded.length === 0) {
        return errorResponse(
          400,
          `No fiscal seed base for ${payload.countryId} at ${payload.year}`
        );
      }
      const result = simulatePolicyBundle({
        countryId: payload.countryId,
        base: loaded[0].base,
        year: payload.year,
        presetName: payload.presetName,
        laws: payload.laws,
      });
      return NextResponse.json({ action: payload.action, result });
    }

    const panel = generateSyntheticEconometricPanel();
    const result = testHypothesis(panel, {
      x: payload.x,
      y: payload.y,
      controls: payload.controls,
      method: payload.method,
      lag: payload.lag,
      expectedDirection: payload.expectedDirection,
    });
    return NextResponse.json({ action: payload.action, result });
  } catch (error) {
    return handleRouteError(error);
  }
}
