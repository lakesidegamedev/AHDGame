/**
 * PUT /api/corporations/[id]/bank/risk-policy
 * Bank CEO configures risk-tier spread add-ons, minimum coverage multipliers,
 * and collateral cap factors by borrower credit tier (`clean`, `priorDefault`,
 * `activePenalty`).
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { getCurrentTurn } from "@/lib/currentTurn";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import {
  RISK_TIER_COLLATERAL_MAX,
  RISK_TIER_COLLATERAL_MIN,
  RISK_TIER_COVERAGE_MAX,
  RISK_TIER_COVERAGE_MIN,
  RISK_TIER_SPREAD_MAX_PP,
  RISK_TIER_SPREAD_MIN_PP,
  validateRiskTierPolicy,
} from "@/lib/banking/rules/riskTierPolicy";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const tierTermsSchema = z.object({
  spreadAddOnPp: z.number().finite().min(RISK_TIER_SPREAD_MIN_PP).max(RISK_TIER_SPREAD_MAX_PP),
  minCoverageMultiplier: z
    .number()
    .finite()
    .min(RISK_TIER_COVERAGE_MIN)
    .max(RISK_TIER_COVERAGE_MAX),
  collateralCapFactor: z
    .number()
    .finite()
    .min(RISK_TIER_COLLATERAL_MIN)
    .max(RISK_TIER_COLLATERAL_MAX),
});

const riskPolicySchema = z.object({
  riskTierPolicy: z.object({
    clean: tierTermsSchema,
    priorDefault: tierTermsSchema,
    activePenalty: tierTermsSchema,
  }),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PUT(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`bank-risk-policy:${auth.user.userId}`, 20, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const parsed = await parseJsonBody(request, riskPolicySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const policy = await loadBankingPolicy(db);
    if (!policy.privateBanking) {
      return errorResponse(403, "Private banking is not enabled");
    }

    const { id } = await params;
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoAuth = await requireCeoOrDirectingParent(db, corporation, auth.user);
    if (!ceoAuth.ok) return ceoAuth.response;

    if (corporation.bankCharter?.status !== "active") {
      return errorResponse(400, "No active bank charter");
    }

    const validated = validateRiskTierPolicy(parsed.data.riskTierPolicy);
    if (!validated.ok) return errorResponse(400, validated.error);

    const now = new Date();
    const res = await corporationsCollection(db).updateOne(
      { _id: corporation._id, "bankCharter.status": "active" },
      {
        $set: {
          "bankCharter.riskTierPolicy": validated.policy,
          updatedAt: now,
        },
      }
    );
    if (res.matchedCount !== 1) {
      return errorResponse(409, "Active bank charter changed; refresh and retry.");
    }

    const turn = await getCurrentTurn(db);
    emitBankingAuditEvent(
      {
        kind: "charter.issued",
        command: "bank.riskPolicy.update",
        turn,
        outcome: "ok",
        currency: corporation.bankCharter.currency,
        bankId: corporation._id.toString(),
        statusAfter: "active",
        meta: {
          cleanSpreadPp: validated.policy.clean.spreadAddOnPp,
          priorDefaultSpreadPp: validated.policy.priorDefault.spreadAddOnPp,
          activePenaltySpreadPp: validated.policy.activePenalty.spreadAddOnPp,
        },
      },
      db
    );

    return NextResponse.json({
      ok: true,
      riskTierPolicy: validated.policy,
      message: "Risk-tier lending policy updated.",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
