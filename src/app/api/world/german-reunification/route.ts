import { NextResponse } from "next/server";
import { z } from "zod";
import type { Document } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  consentGermanReferendum,
  type GermanPeacefulReferendum,
} from "@/lib/settlement/germanReferendumConsent";
import { campaignPeacefulGermanReferendum } from "@/lib/settlement/germanReferendumCampaign";
import { aggregateYesShare, leanFromUnits } from "@/lib/referendum/cohortEngine";

interface StoredDocument extends Document {
  _id: string;
}
const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("consent"),
    countryId: z.enum(["DE", "DD"]),
    proposalId: z
      .string()
      .regex(/^[a-f0-9]{24}$/)
      .optional(),
  }),
  z.object({
    action: z.literal("campaign"),
    countryId: z.enum(["DE", "DD"]),
    proposalId: z.string().regex(/^[a-f0-9]{24}$/),
    side: z.enum(["yes", "no"]),
    presetId: z.string().min(1).max(64),
    requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  }),
]);

export async function GET() {
  try {
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const rows = db.collection<StoredDocument>("germanPeacefulReferendums");
    const lock = await rows.findOne<{ _id: string; proposalId: string }>({
      _id: "active",
      kind: "lock",
    });
    const proposal = lock
      ? await rows.findOne<GermanPeacefulReferendum>({ _id: lock.proposalId, kind: "proposal" })
      : await rows
          .find<GermanPeacefulReferendum>({ kind: "proposal" })
          .sort({ createdTurn: -1, _id: -1 })
          .limit(1)
          .next();
    const share = (ballot: NonNullable<GermanPeacefulReferendum["window"]>["west"]) =>
      aggregateYesShare(
        ballot.cohorts,
        ballot.modifiers ?? [],
        leanFromUnits(ballot.campaignSpendUnits?.yes ?? 0, ballot.campaignSpendUnits?.no ?? 0)
      );
    return NextResponse.json(
      {
        countryId: auth.user.character.countryId,
        proposal: proposal
          ? {
              id: proposal._id,
              status: proposal.status,
              approvals: { DE: !!proposal.approvals.DE, DD: !!proposal.approvals.DD },
              window: proposal.window
                ? {
                    opensTurn: proposal.window.opensTurn,
                    closesTurn: proposal.window.closesTurn,
                    westYes: share(proposal.window.west),
                    eastYes: share(proposal.window.east),
                  }
                : null,
              result: proposal.result ?? null,
            }
          : null,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;
    const limited = checkRateLimit(
      `api/world/german-reunification:${auth.user.userId}`,
      20,
      60_000
    );
    if (!limited.ok) return rateLimitResponse(limited.retryAfter);
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const db = await getDb();
    const data = parsed.data;
    const result =
      data.action === "consent"
        ? await consentGermanReferendum(db, {
            countryId: data.countryId,
            actorId: auth.user.character._id,
            proposalId: data.proposalId,
          })
        : await campaignPeacefulGermanReferendum(db, {
            countryId: data.countryId,
            actorId: auth.user.character._id,
            proposalId: data.proposalId,
            side: data.side,
            presetId: data.presetId,
            target: "whole",
            requestId: data.requestId,
          });
    if (!result.ok) return errorResponse(409, result.error);
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
