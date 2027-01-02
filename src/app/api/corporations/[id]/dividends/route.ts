import { DIVIDEND_COOLDOWN_MS } from "@/lib/constants/corporationsClient";
import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { afterCommit } from "@/lib/db/sessionDb";
import { approveAutopilotDividend } from "@/lib/corporations/commands/approveAutopilotDividend";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { setDividendRateSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { hasOpenPrivatizationVote } from "@/lib/corporations/commands/privatization/openVoteGuard";
import { logWireEvent, wireHeadlineDividend } from "@/lib/wireEvent";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { recordAudit } from "@/lib/audit/recordAudit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/dividends
 * Set the dividend payout rate (0-100%). Available to the CEO or finance officer. Limited to once per 12 hours.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/dividends:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, setDividendRateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    return await withCorporateOfficerOrCeo(
      db,
      corporation,
      auth.user,
      "finance",
      async (db, corporation) => {
        if (await hasOpenPrivatizationVote(db, corporation._id)) {
          return errorResponse(
            400,
            "Cannot change dividend rate while a privatization vote is open"
          );
        }

        if (corporation.imfBailoutActive && parsed.data.dividendRate > 0) {
          return errorResponse(400, "Dividends are suspended while IMF restructuring is active.");
        }

        // Enforce 12-hour cooldown
        if (corporation.lastDividendChange) {
          const elapsed = Date.now() - new Date(corporation.lastDividendChange).getTime();
          if (elapsed < DIVIDEND_COOLDOWN_MS) {
            const remaining = Math.ceil((DIVIDEND_COOLDOWN_MS - elapsed) / 1000 / 60 / 60);
            return errorResponse(
              429,
              `Dividend rate can only be changed once per 12 hours. Try again in ${remaining}h.`
            );
          }
        }

        const now = new Date();
        const cooldownCutoff = new Date(now.getTime() - DIVIDEND_COOLDOWN_MS);
        const update = parsed.data.autopilotProposalId
          ? {
              matchedCount: (await approveAutopilotDividend(
                db,
                corporation,
                parsed.data.autopilotProposalId,
                parsed.data.dividendRate,
                now,
                DIVIDEND_COOLDOWN_MS
              ))
                ? 1
                : 0,
            }
          : await corporationsCollection(db).updateOne(
              {
                _id: corporation._id,
                $or: [
                  { lastDividendChange: { $exists: false } },
                  { lastDividendChange: { $lte: cooldownCutoff } },
                ],
              },
              {
                $set: {
                  dividendRate: parsed.data.dividendRate,
                  lastDividendChange: now,
                  updatedAt: now,
                },
              }
            );
        if (update.matchedCount === 0) {
          return errorResponse(
            parsed.data.autopilotProposalId ? 409 : 429,
            parsed.data.autopilotProposalId
              ? "The proposal or corporation changed. Refresh and review it again."
              : "Dividend rate was changed by another request. Try again after the cooldown."
          );
        }

        await afterCommit(db, () => {
          logWireEvent(
            "dividend_changed",
            wireHeadlineDividend(corporation.name, `${parsed.data.dividendRate}`),
            { href: `/corporation/${corporation.sequentialId ?? corporation._id}` }
          );

          recordAudit({
            source: "api",
            action: "corp.dividends",
            category: "corp",
            subject: { type: "corporation", id: corporation._id, name: corporation.name },
            refs: { corporationId: corporation._id },
            delta: [
              {
                field: "dividendRate",
                before: corporation.dividendRate,
                after: parsed.data.dividendRate,
              },
            ],
            outcome: "ok",
          });
        });
        return NextResponse.json({ success: true, dividendRate: parsed.data.dividendRate });
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
