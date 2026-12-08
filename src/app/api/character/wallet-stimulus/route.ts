import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { requireBasicAuth, requireHumanSession } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse, SAVINGS_WALLET_LIMITS } from "@/lib/api/rateLimit";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import {
  claimWalletStimulus,
  configuredWalletStimulusStart,
  readWalletStimulus,
} from "@/lib/walletStimulus/claims";

const headers = { "Cache-Control": "no-store" };
const claimSchema = z.strictObject({
  characterId: schemas.objectId,
  stage: z.literal([1, 2, 3]),
});

export async function GET() {
  const startsAt = configuredWalletStimulusStart();
  if (startsAt === null) return NextResponse.json({ stimulus: null }, { headers });
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const stimulus = await readWalletStimulus(await getDb(), auth.user.userId, startsAt);
    return NextResponse.json({ stimulus }, { headers });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  const startsAt = configuredWalletStimulusStart();
  if (startsAt === null) return errorResponse(404, "Wallet stimulus is unavailable.", { headers });
  try {
    const auth = await requireHumanSession(request);
    if (!auth.ok) return auth.response;
    const limit = checkRateLimit(
      `wallet-stimulus:${auth.user.userId}`,
      SAVINGS_WALLET_LIMITS.maxRequests,
      SAVINGS_WALLET_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, claimSchema, { maxBytes: 1024 });
    if (!parsed.success) return errorResponse(parsed.status, parsed.error, { headers });
    const claim = await claimWalletStimulus(
      await getDb(),
      auth.user.userId,
      parsed.data.characterId,
      parsed.data.stage,
      startsAt,
      Date.now()
    );
    switch (claim.result) {
      case "claimed":
        return NextResponse.json({ stimulus: claim.state }, { headers });
      case "unavailable":
        return errorResponse(409, "That claim window is closed.", { headers });
      case "wallet_changed":
        return errorResponse(409, "Your active character changed. Refresh your Wallet.", {
          headers,
        });
      case "rate_unavailable":
        return errorResponse(503, "Your currency is temporarily unavailable. Try again shortly.", {
          headers,
        });
    }
  } catch (error) {
    return handleRouteError(error);
  }
}
