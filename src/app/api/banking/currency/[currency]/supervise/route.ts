import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { badRequest, errorResponse, handleRouteError } from "@/lib/api/errors";
import { ZOD_CURRENCY_ENUM, type CurrencyCode } from "@/lib/constants/currencies";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { isChairOfCurrencyBank } from "@/lib/banking/charter";
import {
  applySupervisoryPcaOrder,
  executeTargetedBankLiquidity,
  runSupervisoryStressTest,
  superviseRevokeBankCharter,
} from "@/lib/banking/supervisionActions";

interface RouteParams {
  params: Promise<{ currency: string }>;
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_pca_order"),
    corporationId: z.string().min(1),
    dividendFreeze: z.boolean().optional(),
    lendingCapFraction: z.number().min(0).max(1).nullable().optional(),
    maxDepositOffset: z.number().min(-8).max(4).nullable().optional(),
    reason: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("targeted_liquidity"),
    corporationId: z.string().min(1),
    amount: z.number().positive(),
    operationId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{8,128}$/)
      .optional(),
    reason: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("stress_test"),
    corporationId: z.string().min(1),
    loanLossRate: z.number().min(0).max(1).optional(),
    depositRunRate: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal("revoke_charter"),
    corporationId: z.string().min(1),
    reason: z.string().trim().min(3).max(240),
  }),
]);

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const { currency: raw } = await params;
    const code = raw.toUpperCase();
    if (!(ZOD_CURRENCY_ENUM as readonly string[]).includes(code)) {
      throw badRequest("Invalid currency");
    }
    const currency = code as CurrencyCode;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    if (!(await isPrivateBankingEnabled())) {
      return errorResponse(409, "Private banking is not enabled");
    }

    const isAdmin = auth.user.isAdmin === true;
    const isChair = auth.user.character
      ? await isChairOfCurrencyBank(db, auth.user.character._id, currency)
      : false;
    if (!isAdmin && !isChair) {
      return errorResponse(
        403,
        "Only the central bank chair or an administrator may supervise banks"
      );
    }

    const actorName = auth.user.character?.name ?? auth.user.username;
    const cmd = parsed.data;

    if (cmd.action === "set_pca_order") {
      const result = await applySupervisoryPcaOrder(db, {
        corporationId: cmd.corporationId,
        currency,
        actorName,
        dividendFreeze: cmd.dividendFreeze,
        lendingCapFraction: cmd.lendingCapFraction,
        maxDepositOffset: cmd.maxDepositOffset,
        reason: cmd.reason,
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json({ success: true, order: result.order });
    }

    if (cmd.action === "targeted_liquidity") {
      const result = await executeTargetedBankLiquidity(db, {
        corporationId: cmd.corporationId,
        currency,
        amount: cmd.amount,
        actorName,
        operationId: cmd.operationId ?? crypto.randomUUID(),
        reason: cmd.reason,
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json({
        success: true,
        amount: result.amount,
        bankName: result.bankName,
      });
    }

    if (cmd.action === "stress_test") {
      const result = await runSupervisoryStressTest(db, {
        corporationId: cmd.corporationId,
        currency,
        loanLossRate: cmd.loanLossRate,
        depositRunRate: cmd.depositRunRate,
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json({
        success: true,
        bankName: result.bankName,
        stressTest: result.stressTest,
      });
    }

    const result = await superviseRevokeBankCharter(db, {
      corporationId: cmd.corporationId,
      currency,
      isAdmin,
      reason: cmd.reason,
    });
    if (!result.ok) return errorResponse(result.status, result.error);
    return NextResponse.json({
      success: true,
      bankName: result.bankName,
      refundedCapital: result.refundedCapital,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
