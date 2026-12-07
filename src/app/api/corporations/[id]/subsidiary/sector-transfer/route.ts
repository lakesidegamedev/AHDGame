import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { respondSubsidiarySectorTransfer } from "@/lib/corporations/subsidiaries/commands/transferToSubsidiary";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

type RouteContext = { params: Promise<{ id: string }> };
const noStore = { "Cache-Control": "private, no-store" };
export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const resolved = await resolveCorporation(db, (await params).id);
    if (!resolved.ok) return resolved.response;
    if (
      !isCeoActor(resolved.corporation, {
        userId: auth.user.userId,
        activeCharacterId: auth.user.activeCharacterId,
      })
    )
      return errorResponse(403, "Only the subsidiary CEO can review this offer.");
    const offer = resolved.corporation.subsidiarySectorTransfer;
    if (
      !offer ||
      offer.recipientUserId.toString() !== auth.user.userId ||
      !auth.user.activeCharacterId ||
      offer.recipientCeoId.toString() !== auth.user.activeCharacterId ||
      resolved.corporation.ceoId?.toString() !== auth.user.activeCharacterId ||
      (resolved.corporation.ceoHistory?.length ?? 0) !== offer.recipientCeoHistoryLength
    )
      return NextResponse.json({ offer: null }, { headers: noStore });
    const parent = await corporationsCollection(db).findOne(
      { _id: offer.parentId },
      { projection: { name: 1 } }
    );
    return NextResponse.json(
      {
        offer: {
          id: offer.id.toString(),
          parentName: parent?.name ?? "Parent",
          expiresTurn: offer.expiresTurn,
          sites: offer.sites.map((site) => ({
            id: site.id.toString(),
            name: site.name,
            loanOutstanding: site.loanOutstanding,
            loanCurrency: site.loanCurrency,
          })),
        },
      },
      { headers: noStore }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
const schema = z.object({ offerId: schemas.objectId, accept: z.boolean() });
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rl = checkRateLimit(`subsidiary-transfer-response:${auth.user.userId}`, 10, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (tx) => {
      const guard = await requireCorporationActionsEnabled(tx);
      if (guard) return guard;
      const resolved = await resolveCorporation(tx, (await params).id);
      if (!resolved.ok) return resolved.response;
      const result = await respondSubsidiarySectorTransfer(tx, {
        target: resolved.corporation,
        actor: { userId: auth.user.userId, activeCharacterId: auth.user.activeCharacterId },
        offerId: new ObjectId(parsed.data.offerId),
        accept: parsed.data.accept,
        turn: await getCurrentTurn(tx),
        now: new Date(),
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
