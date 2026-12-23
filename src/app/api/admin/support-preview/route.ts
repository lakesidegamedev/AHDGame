import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { getSessionCookieOptions } from "@/lib/auth/sessionCookie";
import { hasAccountDeletion } from "@/lib/auth/userDocCache";
import {
  mintSupportPreviewToken,
  requireSupportPreviewServiceAuth,
  SUPPORT_PREVIEW_MAX_TTL_SECONDS,
  SUPPORT_PREVIEW_MIN_TTL_SECONDS,
} from "@/lib/auth/supportPreview";
import { ticketsCollection } from "@/lib/db/repositories/tickets";
import { usersCollection } from "@/lib/db/repositories/users";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";

const requestSchema = z.object({
  ticketNumber: z.number().int().positive(),
  actor: z.string().trim().min(1).max(64),
  ttlSeconds: z
    .number()
    .int()
    .min(SUPPORT_PREVIEW_MIN_TTL_SECONDS)
    .max(SUPPORT_PREVIEW_MAX_TTL_SECONDS)
    .optional(),
});

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export async function POST(request: Request) {
  try {
    const denied = requireSupportPreviewServiceAuth(request);
    if (denied) return denied;

    const parsed = await parseJsonBody(request, requestSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error, {
        headers: NO_STORE_HEADERS,
      });
    }

    const { ticketNumber, actor, ttlSeconds } = parsed.data;
    const db = await getDb();
    const ticket = await ticketsCollection(db).findOne({ ticketNumber });
    if (!ticket) {
      return errorResponse(404, "Ticket not found.", { headers: NO_STORE_HEADERS });
    }
    if (!ticket.userId) {
      return errorResponse(404, "Ticket has no linked account.", { headers: NO_STORE_HEADERS });
    }

    const user = await usersCollection(db).findOne({ _id: ticket.userId });
    if (!user || hasAccountDeletion(user)) {
      return errorResponse(404, "Linked account not found or deleted.", {
        headers: NO_STORE_HEADERS,
      });
    }
    if (user.isBanned === true) {
      return errorResponse(409, "Cannot preview a banned account.", {
        headers: NO_STORE_HEADERS,
      });
    }

    const minted = await mintSupportPreviewToken({
      user,
      actor,
      ticketNumber: ticket.ticketNumber,
      ttlSeconds,
    });

    await adminLogsCollection(db).insertOne({
      _id: new ObjectId(),
      category: "account",
      action: "support_preview_minted",
      username: user.username,
      adminUsername: actor,
      details: `ticket=#${ticket.ticketNumber} targetUserId=${user._id.toString()} expiresAt=${minted.expiresAt}`,
      createdAt: new Date(),
    });

    const cookieOptions = await getSessionCookieOptions({ maxAge: minted.ttlSeconds });
    return NextResponse.json(
      {
        ok: true,
        cookieName: AUTH_COOKIE_NAME,
        cookieValue: minted.token,
        ...(cookieOptions.domain ? { cookieDomain: cookieOptions.domain } : {}),
        expiresAt: minted.expiresAt,
        ttlSeconds: minted.ttlSeconds,
        ticketNumber: ticket.ticketNumber,
        targetUserId: user._id.toString(),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
