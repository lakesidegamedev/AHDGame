// DELETE /api/banking/loans/[loanId] — cancel the caller's own pending loan request.
// Auth: requireAuthWithCharacter (character borrower, or corp CEO / directing parent)
// Errors: 400, 401, 403, 404, 429

import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, notFound, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  resolveCorporation,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { cancelPendingLoan } from "@/lib/banking/loanRepayment";

interface RouteParams {
  params: Promise<{ loanId: string }>;
}

export async function DELETE(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/banking/loans/cancel:${auth.user.userId}`, 15, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!(await isPrivateBankingEnabled())) {
      throw notFound("Not found");
    }

    const { loanId } = await params;
    if (!ObjectId.isValid(loanId)) {
      return errorResponse(400, "Invalid loan ID");
    }

    const db = await getDb();
    const loan = await bankLoansCollection(db).findOne({ _id: new ObjectId(loanId) });
    if (!loan) return errorResponse(404, "Loan request not found");

    if (loan.borrowerType === "character") {
      if (!loan.borrowerId || !loan.borrowerId.equals(auth.user.character._id)) {
        return errorResponse(403, "Only the borrower can cancel this loan request");
      }
    } else if (loan.borrowerType === "corporation") {
      if (!loan.borrowerId) return errorResponse(400, "Loan has no borrower corporation");
      const resolved = await resolveCorporation(db, loan.borrowerId.toHexString());
      if (!resolved.ok) return resolved.response;
      const ceoAuth = await requireCeoOrDirectingParent(db, resolved.corporation, auth.user);
      if (!ceoAuth.ok) return ceoAuth.response;
    } else {
      return errorResponse(400, "Only named loan requests can be cancelled");
    }

    const result = await cancelPendingLoan(db, loan._id);
    if (!result.ok) return errorResponse(400, result.error);

    return NextResponse.json({
      success: true,
      loan: result.loan,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
