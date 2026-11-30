import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { policyBeforeEdit } from "@/lib/corporations/supplyExchange/turnTradePolicy";
import { withNoStore } from "@/lib/api/withNoStore";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withSessionDb } from "@/lib/db/sessionDb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const schema = z
  .object({
    corporationId: z.string().regex(/^[0-9a-fA-F]{24}$/),
    action: z.enum(["block", "unblock"]),
  })
  .strict();
type Params = { params: Promise<{ id: string }> };

const getBlocks = withNoStore(async (_request: Request, { params }: Params) => {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const resolved = await resolveCorporation(db, (await params).id);
    if (!resolved.ok) return resolved.response;
    const denied = requireCeo(resolved.corporation, auth.user);
    if (denied) return denied;
    const ids = (resolved.corporation.blockedTradeCorporationIds ?? []).filter((id) =>
      /^[0-9a-f]{24}$/.test(id)
    );
    const rows = await corporationsCollection(db)
      .find(
        { _id: { $in: ids.map((id) => new ObjectId(id)) } },
        { projection: { name: 1, tickerSymbol: 1 } }
      )
      .toArray();
    const byId = new Map(rows.map((row) => [row._id.toHexString(), row]));
    return NextResponse.json({
      results: ids.map((id) => ({
        id,
        name: byId.get(id)?.name ?? "Unavailable company",
        ticker: byId.get(id)?.tickerSymbol ?? null,
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
});

export async function GET(request: Request, params: Params) {
  const response = await getBlocks(request, params);
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return response;
}

export async function POST(request: Request, { params }: Params) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit(`trade-blocks:${auth.user.userId}`, 30, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const targetId = new ObjectId(parsed.data.corporationId);
    const target = targetId.toHexString();
    const db = await getDb();
    const id = (await params).id;
    return await withSessionDb(db, async (transactionDb) => {
      const resolved = await resolveCorporation(transactionDb, id);
      if (!resolved.ok) return resolved.response;
      const corp = resolved.corporation;
      const denied = requireCeo(corp, auth.user);
      if (denied) return denied;
      if (corp._id.equals(targetId))
        return errorResponse(400, "You cannot block your own company.");
      const exists = (corp.blockedTradeCorporationIds ?? []).includes(target);
      if ((parsed.data.action === "block") === exists) return NextResponse.json({ success: true });
      if (parsed.data.action === "block") {
        if (
          !(await corporationsCollection(transactionDb).findOne(
            { _id: targetId },
            { projection: { _id: 1 } }
          ))
        )
          return errorResponse(404, "Company not found.");
      }
      // Turn acquisition writes this same document. The transaction retries if
      // acquisition races our read, so the turn cutoff has one ordering.
      const clock = await gameStateCollection(transactionDb).findOneAndUpdate(
        { _id: "current" },
        { $inc: { tradePolicyFence: 1 } },
        {
          projection: {
            currentTurn: 1,
            worldEpochId: 1,
            isProcessing: 1,
            processingKind: 1,
            processingTargetTurn: 1,
            processingPhase: 1,
            processingPhaseStatuses: 1,
          },
        }
      );
      if (!clock) return errorResponse(503, "Game state is unavailable.");
      const snapshot = policyBeforeEdit(corp, clock);
      await corporationsCollection(transactionDb).updateOne(
        { _id: corp._id },
        {
          ...(parsed.data.action === "block"
            ? { $addToSet: { blockedTradeCorporationIds: target } }
            : { $pull: { blockedTradeCorporationIds: target } }),
          ...(snapshot
            ? { $set: { inFlightTradePolicy: snapshot } }
            : { $unset: { inFlightTradePolicy: "" } }),
          $inc: { tradePolicyRevision: 1 },
        }
      );
      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
