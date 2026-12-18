import { hasUnresolvedAutopilotTurn } from "@/lib/corporations/autopilotTurnGuard";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { withSessionDb } from "@/lib/db/sessionDb";

class RejectConflict extends Error {}

const schema = z.object({
  kind: z.enum(["found", "dividends"]),
  id: z.string().regex(/^[0-9a-f]{24}$/),
});
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const resolved = await resolveCorporation(db, (await params).id);
    if (!resolved.ok) return resolved.response;
    const corp = resolved.corporation;
    const denied = requireCeo(corp, auth.user);
    if (denied) return denied;
    const path = `autopilot.proposals.${parsed.data.kind}`;
    const now = new Date();
    try {
      await withSessionDb(db, async (tx) => {
        const state = await gameStateCollection(tx).findOne(
          { _id: "current" },
          {
            projection: {
              updatedAt: 1,
              currentTurn: 1,
              processingTargetTurn: 1,
              lastTurnFailure: 1,
            },
          }
        );
        if (hasUnresolvedAutopilotTurn(state)) throw new RejectConflict();
        const idle = await gameStateCollection(tx).updateOne(
          {
            _id: "current",
            $or: [{ isProcessing: { $ne: true } }, { processingKind: "subhour" }],
            updatedAt: state?.updatedAt ?? { $exists: false },
          },
          {
            $set: {
              updatedAt: new Date(Math.max(now.getTime(), state?.updatedAt?.getTime() ?? 0) + 1),
            },
          }
        );
        if (idle.matchedCount !== 1) throw new RejectConflict();
        const result = await corporationsCollection(tx).updateOne(
          {
            _id: corp._id,
            ceoId: corp.ceoId,
            userId: corp.userId,
            ceoVacant: { $ne: true },
            [`${path}.id`]: parsed.data.id,
          },
          { $unset: { [path]: "" } }
        );
        if (!result.matchedCount) throw new RejectConflict();
      });
    } catch (error) {
      if (error instanceof RejectConflict)
        return errorResponse(409, "The turn, proposal or CEO changed. Refresh and try again.");
      throw error;
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
