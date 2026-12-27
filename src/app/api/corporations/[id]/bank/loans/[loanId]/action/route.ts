import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, notFound, badRequest, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { performLoanAction } from "@/lib/banking/loanRecourseActions";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";

interface RouteParams {
  params: Promise<{ id: string; loanId: string }>;
}

const actionSchema = z.object({
  action: z.enum(["restructure", "write_off", "forgive"]),
});

// POST /api/corporations/[id]/bank/loans/[loanId]/action — CEO recourse action
// on an arrears or defaulted loan (`restructure`, `write_off`, `forgive`).
// Auth: requireAuth (CEO)
// Errors: 400, 401, 403, 404
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/bank/loans/[loanId]/action:${auth.user.userId}`,
      20,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isPrivateBankingEnabled())) {
      throw notFound("Not found");
    }

    const { id, loanId } = await params;
    if (!ObjectId.isValid(loanId)) {
      throw badRequest("Invalid loan id");
    }
    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const turnGuard = await rejectDuringTurn(db);
    if (turnGuard) return turnGuard;

    return await withAtomicEconomicCommand(db, async (txDb) => {
      const resolved = await resolveCorporation(txDb, id);
      if (!resolved.ok) return resolved.response;
      const { corporation } = resolved;

      const ceoAuth = await requireCeoOrDirectingParent(txDb, corporation, auth.user);
      if (!ceoAuth.ok) return ceoAuth.response;

      const result = await performLoanAction(
        txDb,
        corporation._id,
        new ObjectId(loanId),
        parsed.data.action,
        {
          userId: auth.user.userId,
          activeCharacterId: auth.user.activeCharacterId ?? null,
        }
      );
      if (!result.ok) {
        return errorResponse(400, result.error);
      }

      return NextResponse.json({
        success: true,
        status: result.status,
        loan: {
          id: result.loan._id.toHexString(),
          status: result.loan.status,
          outstanding: result.loan.outstanding,
          termTurns: result.loan.termTurns,
          arrearsTurns: result.loan.arrearsTurns ?? 0,
          writtenOffAmount: result.loan.writtenOffAmount ?? null,
          writtenOffAtTurn: result.loan.writtenOffAtTurn ?? null,
          restructuredAtTurn: result.loan.restructuredAtTurn ?? null,
        },
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
