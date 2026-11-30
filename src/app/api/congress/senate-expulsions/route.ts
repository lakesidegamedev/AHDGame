import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getGameTime } from "@/lib/time/gameTime";
import { senateExpulsionsCollection } from "@/lib/db/repositories/senateExpulsions";
import {
  castSenateExpulsionVote,
  fileSenateExpulsion,
  seatedSenators,
  tallySenateExpulsion,
  type SenateExpulsion,
} from "@/lib/congress/senateExpulsion/cases";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("file"),
    seatId: z.string().regex(/^[0-9a-f]{24}$/i),
    targetId: z.string().regex(/^[0-9a-f]{24}$/i),
    targetKind: z.enum(["character", "npp"]),
    electedAt: z.string().datetime(),
    reason: z.string().trim().min(10).max(500),
  }),
  z.object({
    action: z.literal("vote"),
    caseId: z.string().regex(/^[0-9a-f]{24}$/i),
    vote: z.enum(["aye", "nay", "abstain"]),
  }),
]);

export async function GET() {
  try {
    const db = await getDb();
    const time = await getGameTime();
    const col = senateExpulsionsCollection<SenateExpulsion>(db);
    const [officials, open, history, auth] = await Promise.all([
      seatedSenators(db),
      col.find({ status: "voting" }).sort({ openedTurn: -1 }).toArray(),
      col
        .find({ status: { $ne: "voting" } })
        .sort({ openedTurn: -1 })
        .limit(20)
        .toArray(),
      getAuthUserWithCharacter(),
    ]);
    const motions = [...open, ...history];
    const viewer = auth?.character?._id;
    return NextResponse.json({
      currentTurn: time.currentTurn,
      canAct:
        !!viewer && officials.some((o) => o.characterId?.equals(viewer) && (o.seatsHeld ?? 1) > 0),
      senators: officials
        .filter((o) => (o.characterId || o.nppId) && o.state && o.senateClass)
        .map((o) => ({
          seatId: o._id.toString(),
          targetId: (o.characterId ?? o.nppId)!.toString(),
          targetKind: o.characterId ? "character" : "npp",
          electedAt: o.electedAt?.toISOString() ?? null,
          name: o.characterName ?? "Senator",
          state: o.state,
          senateClass: o.senateClass,
          eligible: (o.seatsHeld ?? 1) === 1 && !!o.electedAt,
        })),
      motions: motions.map((m) => ({
        caseId: m._id.toString(),
        seatId: m.seatId.toString(),
        targetName: m.targetName,
        status: m.status,
        state: m.state,
        senateClass: m.senateClass,
        reason: m.reason,
        filedByName: m.filedByName,
        endsOnTurn: m.endsOnTurn,
        myVote: viewer ? (m.votes[viewer.toString()] ?? null) : null,
        tally: m.finalTally ?? tallySenateExpulsion(officials, m.votes),
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const time = await getGameTime();
    const db = await getDb();
    if (parsed.data.action === "file")
      await fileSenateExpulsion(
        db,
        auth.user.character._id,
        auth.user.character.name,
        new ObjectId(parsed.data.seatId),
        parsed.data.reason,
        time.currentTurn,
        {
          targetId: new ObjectId(parsed.data.targetId),
          targetKind: parsed.data.targetKind,
          electedAt: new Date(parsed.data.electedAt),
        }
      );
    else
      await castSenateExpulsionVote(
        db,
        new ObjectId(parsed.data.caseId),
        auth.user.character._id,
        parsed.data.vote,
        time.currentTurn
      );
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
