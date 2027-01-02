import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getCurrentTurn } from "@/lib/currentTurn";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { recoverBankingSettlements } from "@/lib/banking/recovery";

// POST /api/admin/banking/recover - finish settlements and estate resolutions
// that earlier turns left unfinished. The same pass the banking turn runs
// first; here on demand, for an operator looking at the health report.
// Auth: requireAdmin only.
export async function POST() {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const state = await gameStateCollection<{
      _id: string;
      isProcessing?: boolean;
      resetAdmissionId?: string | null;
    }>(db).findOne({ _id: "current" }, { projection: { isProcessing: 1, resetAdmissionId: 1 } });
    if (state?.isProcessing === true || state?.resetAdmissionId != null) {
      return errorResponse(
        409,
        "Cannot run banking recovery while a turn or world reset is active."
      );
    }
    const turn = await getCurrentTurn(db);
    // Records from the current turn may belong to a pass still running, so
    // the worker only touches earlier turns; an admin run treats "now" as the
    // turn after the current one to include the current turn's leftovers.
    return NextResponse.json(
      await recoverBankingSettlements(db, turn + 1, undefined, { ignoreBackoff: true })
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
