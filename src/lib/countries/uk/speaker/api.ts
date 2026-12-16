import { ObjectId } from "mongodb";
import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, CONGRESS_LIMITS, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import {
  actOnCommonsSpeakerElection,
  loadCommonsSpeakerElection,
} from "@/lib/countries/uk/speaker/election";
import {
  commonsSpeakerNominations,
  countCommonsSpeakerElection,
} from "@/lib/countries/uk/speaker/rules";
import { getDb } from "@/lib/mongodb";
import { getGameTime } from "@/lib/time/gameTime";

type RouteContext = { params: Promise<{ code: string }> };

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("nominate") }),
  z.object({
    action: z.literal("vote"),
    candidateId: z.string().refine((value) => ObjectId.isValid(value), "Invalid candidate."),
  }),
]);

export async function getCommonsSpeakerElection({ params }: RouteContext) {
  try {
    if ((await params).code.toUpperCase() !== COUNTRY_CONFIGS.UK.id)
      return errorResponse(404, "Commons Speaker election not found.");
    const db = await getDb();
    const [{ state, parliament, members, executives }, auth, { currentTurn }] = await Promise.all([
      loadCommonsSpeakerElection(db),
      getAuthUserWithCharacter(),
      getGameTime(),
    ]);
    const byId = new Map(members.map((member) => [member.id, member]));
    const viewerId = auth?.character?._id.toString();
    const viewer = viewerId ? byId.get(viewerId) : undefined;
    const isMp = viewer != null && !viewer.isNpp;
    const active = state?.parliament === parliament ? state : undefined;
    const holder = active?.holder;
    const speaker = holder && !executives.has(holder.memberId) ? byId.get(holder.memberId) : null;
    const election = active?.election;
    const phase =
      !election || currentTurn >= election.votingEndsOnTurn
        ? "closed"
        : currentTurn < election.nominationEndsOnTurn
          ? "nominations"
          : "voting";
    const nominees =
      phase === "voting" && election
        ? commonsSpeakerNominations(
            members,
            executives,
            election.nominations,
            election.nominationEndsOnTurn
          )
        : [];
    const rows = election
      ? countCommonsSpeakerElection(members, executives, nominees, election.ballots).ranked
      : [];
    const nominated = election?.nominations.some((entry) => entry.memberId === viewerId) ?? false;

    return NextResponse.json({
      speaker: speaker ?? null,
      phase,
      canNominate:
        isMp &&
        phase === "nominations" &&
        viewerId != null &&
        !executives.has(viewerId) &&
        !nominated,
      nominated,
      canVote: isMp && phase === "voting",
      myVote: viewerId ? (election?.ballots[viewerId] ?? null) : null,
      candidates: rows.map((row) => ({ ...row, name: byId.get(row.memberId)?.name })),
      lastResult: (active?.lastResult ?? []).map((row) => ({
        ...row,
        name: byId.get(row.memberId)?.name,
      })),
      ...(election && {
        nominationEndsOnTurn: election.nominationEndsOnTurn,
        votingEndsOnTurn: election.votingEndsOnTurn,
      }),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function postCommonsSpeakerElection(request: Request, { params }: RouteContext) {
  try {
    if ((await params).code.toUpperCase() !== COUNTRY_CONFIGS.UK.id)
      return errorResponse(404, "Commons Speaker election not found.");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(
      `commons-speaker:${auth.user.userId}`,
      CONGRESS_LIMITS.maxRequests,
      CONGRESS_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);
    const parsed = await parseJsonBody(request, actionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const { currentTurn } = await getGameTime();
    const result = await actOnCommonsSpeakerElection(
      db,
      auth.user.character._id,
      parsed.data,
      currentTurn
    );
    if (result.error) return errorResponse(result.status, result.error);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
