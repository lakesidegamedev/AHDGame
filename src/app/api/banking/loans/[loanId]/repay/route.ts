// POST /api/banking/loans/[loanId]/repay pays down or pays off a named loan.
// Auth: requireAuthWithCharacter (character borrower, or corp CEO / directing parent)
// Errors: 400, 401, 403, 404, 409, 429

import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import {
  economicRequestId,
  withRecordedEconomicCommand,
} from "@/lib/api/withRecordedEconomicCommand";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { repayNamedLoan } from "@/lib/banking/loanRepayment";

interface RouteParams {
  params: Promise<{ loanId: string }>;
}

const schema = z.object({
  amount: z.number().finite().positive().optional(),
  payOff: z.boolean().optional(),
  intentKey: z.string().min(1).max(120).optional(),
});

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/banking/loans/repay:${auth.user.userId}`, 15, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isPrivateBankingEnabled())) {
      throw notFound("Not found");
    }

    const { loanId } = await params;
    if (!ObjectId.isValid(loanId)) {
      return errorResponse(400, "Invalid loan ID");
    }

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const requestedAmount: number | "payOff" | undefined = parsed.data.payOff
      ? "payOff"
      : parsed.data.amount;
    if (
      requestedAmount !== "payOff" &&
      !(typeof requestedAmount === "number" && requestedAmount > 0)
    ) {
      return errorResponse(400, "Provide a positive amount or set payOff: true");
    }

    const intentKey = economicRequestId(request, parsed.data.intentKey);
    const targetId = new ObjectId(loanId);
    const authorize = async (db: Db) => {
      const loan = await bankLoansCollection(db).findOne({ _id: targetId });
      if (!loan) return errorResponse(404, "Loan not found");

      if (loan.borrowerType === "character") {
        if (!loan.borrowerId || !loan.borrowerId.equals(auth.user.character._id)) {
          return errorResponse(403, "Only the borrower can repay this loan");
        }
      } else if (loan.borrowerType === "corporation") {
        if (!loan.borrowerId) return errorResponse(400, "Loan has no borrower corporation");
        const resolved = await resolveCorporation(db, loan.borrowerId.toHexString());
        if (!resolved.ok) return resolved.response;
        const ceoAuth = await requireCeoOrDirectingParent(db, resolved.corporation, auth.user);
        if (!ceoAuth.ok) return ceoAuth.response;
      } else {
        return errorResponse(400, "Only named loans can be repaid early");
      }
    };

    const commandId = new ObjectId().toHexString();
    const repay = async (db: Db) => {
      const result = await repayNamedLoan(db, targetId, requestedAmount, commandId);
      if (!result.ok) return errorResponse(result.conflict ? 409 : 400, result.error);

      return NextResponse.json({
        success: true,
        loan: result.loan,
        payment: result.payment,
        interestPaid: result.interestPaid,
        principalPaid: result.principalPaid,
        remainingOutstanding: result.remainingOutstanding,
      });
    };

    const db = await getDb();
    if (intentKey === undefined) {
      return await withAtomicEconomicCommand(db, async (db) => (await authorize(db)) ?? repay(db));
    }

    const actorId = JSON.stringify([auth.user.userId, auth.user.character._id.toHexString()]);
    return await withRecordedEconomicCommand(
      db,
      "bank-loan-repay",
      actorId,
      intentKey,
      { loanId: targetId.toHexString(), amount: requestedAmount },
      repay,
      authorize
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
