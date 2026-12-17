import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireBasicAuth, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { getDb } from "@/lib/mongodb";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { appointJapanJustice, fileJapanCourtCase, voteJapanCourtCase } from "./commands";
import { JAPAN_CASE_TARGET_KINDS, JAPAN_JUDICIAL_VOTES, JAPAN_JUSTICE_SEATS } from "./rules";
import { getJapanCourtView } from "./view";

const objectId = z.string().refine(isHexObjectIdString);
const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("file"),
    kind: z.enum(JAPAN_CASE_TARGET_KINDS),
    targetId: objectId,
    grounds: z.string().trim().min(20).max(900),
  }),
  z.object({
    action: z.literal("vote"),
    caseId: z.string().max(31),
    vote: z.enum(JAPAN_JUDICIAL_VOTES),
  }),
  z.object({
    action: z.literal("appoint"),
    seat: z.number().int().min(1).max(JAPAN_JUSTICE_SEATS),
    characterId: objectId,
  }),
]);

export async function readJapanSupremeCourt() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    return NextResponse.json(
      await getJapanCourtView(await getDb(), auth.user.character ?? undefined),
      {
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function writeJapanSupremeCourt(request: Request) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(`japan-supreme-court:${auth.user.userId}`, 20, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const input = parsed.data;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const actor = auth.user.character;
      if (input.action === "file")
        return NextResponse.json(
          await fileJapanCourtCase(db, actor, {
            kind: input.kind,
            targetId: new ObjectId(input.targetId),
            grounds: input.grounds,
          }),
          { status: 201 }
        );
      if (input.action === "vote")
        return NextResponse.json(await voteJapanCourtCase(db, actor, input.caseId, input.vote));
      return NextResponse.json(
        await appointJapanJustice(db, actor, input.seat, new ObjectId(input.characterId))
      );
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
