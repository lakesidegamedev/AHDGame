import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth"; // Optional auth — intentionally uses getAuthUser() in GET
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { createNewsPost } from "@/lib/news/commands/newsCommands";
import { getNewsFeed } from "@/lib/news/queries/newsQueries";
import { changeMediaWriter, listMediaBylines } from "@/lib/news/mediaBylines";
import { listPartyByline } from "@/lib/news/partyBylines";
import { isWireNewsCategory } from "@/lib/news/types";

const createPostSchema = z.object({
  publisherId: z.string().length(24).optional(),
  partyPublisherId: z.string().length(24).optional(),
  title: z.string().max(100).trim().optional(),
  content: z.string().min(1).max(1000).trim(),
  feedType: z.enum(["article", "advertisement"]).default("article"),
  imageUrl: z.string().max(2048).optional(),
});

// GET /api/news — List recent news posts (`feed=article|wire|advertisement|ticker`), optional category/author filter, pagination, reactions.
// Auth: public feed, requireBasicAuth for private bylines
// Errors: 401 for private bylines
async function handleGET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get("view") === "bylines") {
      const auth = await requireBasicAuth();
      if (!auth.ok) return auth.response;
      const db = await getDb();
      const [companies, party] = await Promise.all([
        listMediaBylines(db, auth.user.userId),
        listPartyByline(db, auth.user.userId),
      ]);
      return NextResponse.json({ companies, party });
    }
    const limitRaw = Number.parseInt(searchParams.get("limit") ?? "20", 10);
    const offsetRaw = Number.parseInt(searchParams.get("offset") ?? "0", 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 20;
    const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
    const authorId = searchParams.get("authorId");
    const feedParam = searchParams.get("feed") ?? "article";
    const categoryRaw = searchParams.get("category");
    const category = isWireNewsCategory(categoryRaw) ? categoryRaw : null;

    const db = await getDb();
    const user = await getAuthUser();

    return NextResponse.json(
      await getNewsFeed(db, {
        limit,
        offset,
        authorId,
        feed: feedParam,
        category,
        userId: user?.userId ?? null,
        sort: searchParams.get("sort") === "popular" ? "popular" : "newest",
      })
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

// POST /api/news — Create a player post: free `article` (6h cooldown) or paid `advertisement` (5 AP, $100k personal cash, 30m cooldown).
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/news:${auth.user.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, createPostSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    return NextResponse.json(
      await createNewsPost(db, {
        userId: auth.user.userId,
        ...parsed.data,
      })
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

const changeSchema = z.object({
  action: z.enum(["appoint", "remove"]),
  publisherId: z.string().length(24),
  characterId: z.string().length(24),
});

// PATCH /api/news changes a company's writer permissions.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rate = checkRateLimit(`news:bylines:${auth.user.userId}`, 30, 60000);
    if (!rate.ok) return rateLimitResponse(rate.retryAfter);
    const parsed = await parseJsonBody(request, changeSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    return NextResponse.json({
      companies: await changeMediaWriter(await getDb(), auth.user.userId, parsed.data),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
