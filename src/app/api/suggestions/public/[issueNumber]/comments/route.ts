import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { suggestionCommentSchema } from "@/lib/api/schemas/suggestion";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { containsSlur } from "@/lib/moderation";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { SuggestionComment } from "@/lib/db/types/suggestionComment";
import { getSuggestionCommentsCollection } from "@/lib/db/collections/suggestionComments";
import { getSuggestionsCollection } from "@/lib/db/collections/suggestions";
import { fetchBordersByUserIds } from "@/lib/db/patreonBorders";
import { createNotification } from "@/lib/notifications";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

// GET /api/suggestions/public/[issueNumber]/comments — List comments (newest first, or ?order=asc
// for oldest first; paginated).
// Auth: public
// Errors: 400, 404
export async function GET(
  request: Request,
  { params }: { params: Promise<{ issueNumber: string }> }
) {
  try {
    const { issueNumber: raw } = await params;
    const issueNum = parseInt(raw, 10);
    if (isNaN(issueNum) || issueNum < 1) {
      return errorResponse(400, "Invalid suggestion id");
    }

    const db = await getDb();
    const suggestions = getSuggestionsCollection(db);
    const s = await suggestions.findOne({ issueNumber: issueNum });
    if (!s) {
      return errorResponse(404, "Suggestion not found");
    }

    const { searchParams } = new URL(request.url);
    const limit = Math.max(1, Math.min(50, parseInt(searchParams.get("limit") ?? "20", 10)));
    const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
    const skip = (page - 1) * limit;
    const order = searchParams.get("order") === "asc" ? 1 : -1;

    const coll = getSuggestionCommentsCollection(db);
    const [comments, total] = await Promise.all([
      coll
        .find({ suggestionId: s._id })
        .sort({ createdAt: order })
        .skip(skip)
        .limit(limit)
        .toArray(),
      coll.countDocuments({ suggestionId: s._id }),
    ]);

    const userIds = [...new Set(comments.map((c) => c.userId))];
    const borderMap =
      userIds.length > 0 ? await fetchBordersByUserIds(db, userIds) : new Map<string, unknown>();

    // Batch-load character + party data for comment authors
    const characters = await charactersCollection(db)
      .find({ userId: { $in: userIds } })
      .project({
        userId: 1,
        homeState: 1,
        countryId: 1,
        party: 1,
        avatarUrl: 1,
      })
      .toArray();
    const charByUser = new Map(characters.map((c) => [c.userId.toString(), c]));

    const partySeqIds = new Set<string>();
    for (const c of characters) {
      if (c.party && c.party !== "independent") partySeqIds.add(c.party);
    }
    const partyMap = new Map<string, PoliticalParty>();
    if (partySeqIds.size > 0) {
      const parties = await politicalPartiesCollection(db)
        .find(
          { sequentialId: { $in: [...partySeqIds].map(Number) } },
          { projection: { countryId: 1, sequentialId: 1, abbreviation: 1, name: 1 } }
        )
        .toArray();
      for (const p of parties) partyMap.set(`${p.countryId}:${p.sequentialId}`, p);
    }

    const serialized = comments.map((c) => {
      const border = borderMap.get(c.userId.toString()) as
        { borderKey?: string | null; tintColor?: string | null } | undefined;
      const char = charByUser.get(c.userId.toString());
      let authorPartyAbbrev: string | null = null;
      let authorStateCode: string | null = null;
      let authorCountryId: string | null = null;
      if (char) {
        authorStateCode = char.homeState?.toUpperCase() ?? null;
        authorCountryId = char.countryId ?? null;
        if (char.party && char.party !== "independent") {
          const party = partyMap.get(`${char.countryId}:${char.party}`);
          authorPartyAbbrev =
            party?.abbreviation?.trim() || party?.name.slice(0, 3).toUpperCase() || null;
        } else if (char.party === "independent") {
          authorPartyAbbrev = "IND";
        }
      }
      return {
        _id: c._id.toString(),
        /** Character name as stored on the comment (who posted). */
        authorName: c.authorName,
        authorAvatarUrl: c.authorAvatarUrl ?? char?.avatarUrl ?? null,
        authorParty: c.authorParty ?? null,
        authorPartyAbbrev,
        authorStateCode,
        authorCountryId,
        authorBorderKey: border?.borderKey ?? null,
        authorTintColor: border?.tintColor ?? null,
        body: c.body,
        createdAt: c.createdAt.toISOString(),
        userId: c.userId.toString(),
        authorCharacterId: char?._id.toString() ?? null,
      };
    });

    const hasMore = skip + comments.length < total;

    return NextResponse.json({ comments: serialized, total, page, limit, hasMore });
  } catch (err) {
    return handleRouteError(err);
  }
}

// POST /api/suggestions/public/[issueNumber]/comments — Add comment (requires character).
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(
  request: Request,
  { params }: { params: Promise<{ issueNumber: string }> }
) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const user = auth.user;

    const rateLimit = checkRateLimit(`suggestion-comment:${user.userId}`, 40, 60_000);
    if (!rateLimit.ok)
      return rateLimitResponse(
        rateLimit.retryAfter,
        `You've posted several comments in a short time. Please wait about ${Math.max(1, rateLimit.retryAfter ?? 60)} seconds before trying again.`
      );

    const { issueNumber: raw } = await params;
    const issueNum = parseInt(raw, 10);
    if (isNaN(issueNum) || issueNum < 1) {
      return errorResponse(400, "Invalid suggestion id");
    }

    const parsed = await parseJsonBody(request, suggestionCommentSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { body } = parsed.data;

    if (containsSlur(body)) {
      return errorResponse(
        400,
        "Your comment contains prohibited language and cannot be submitted."
      );
    }

    const db = await getDb();
    const suggestions = getSuggestionsCollection(db);
    const s = await suggestions.findOne({ issueNumber: issueNum });
    if (!s) {
      return errorResponse(404, "Suggestion not found");
    }

    const character = await charactersCollection(db).findOne(
      { userId: new ObjectId(user.userId) },
      { projection: { _id: 1, name: 1, avatarUrl: 1, party: 1, countryId: 1, homeState: 1 } }
    );

    if (!character) {
      return errorResponse(403, "Character required to comment");
    }

    const now = new Date();
    const commentDoc: Omit<SuggestionComment, "_id"> = {
      suggestionId: s._id,
      userId: new ObjectId(user.userId),
      characterId: character._id,
      authorName: character.name,
      authorAvatarUrl: character.avatarUrl,
      authorParty: character.party,
      body,
      createdAt: now,
    };

    const ins = await getSuggestionCommentsCollection(db).insertOne(
      commentDoc as SuggestionComment
    );
    await suggestions.updateOne(
      { _id: s._id },
      { $inc: { commentCount: 1 }, $set: { updatedAt: now } }
    );

    const borderMap = await fetchBordersByUserIds(db, [new ObjectId(user.userId)]);
    const border = borderMap.get(user.userId);

    // Notify the suggestion reporter (if it's not the commenter)
    if (s.userId && !s.userId.equals(new ObjectId(user.userId))) {
      await createNotification({
        userId: s.userId,
        type: "player_suggestion_new_comment",
        title: `New comment on S#${s.issueNumber}`,
        message: `${character.name} commented on your suggestion "${s.title}"`,
        metadata: {
          suggestionIssueNumber: s.issueNumber,
          suggestionId: s._id.toString(),
        },
      });
    }

    let authorPartyAbbrev: string | null = null;
    if (character.party && character.party !== "independent") {
      const party = await politicalPartiesCollection(db).findOne(
        {
          sequentialId: parseInt(character.party),
          countryId: character.countryId,
        },
        { projection: { abbreviation: 1, name: 1 } }
      );
      authorPartyAbbrev =
        party?.abbreviation?.trim() || party?.name.slice(0, 3).toUpperCase() || null;
    } else if (character.party === "independent") {
      authorPartyAbbrev = "IND";
    }

    return NextResponse.json(
      {
        comment: {
          _id: ins.insertedId.toString(),
          authorName: commentDoc.authorName,
          authorAvatarUrl: commentDoc.authorAvatarUrl ?? null,
          authorParty: commentDoc.authorParty ?? null,
          authorPartyAbbrev,
          authorStateCode: character.homeState?.toUpperCase() ?? null,
          authorCountryId: character.countryId ?? null,
          authorBorderKey: border?.borderKey ?? null,
          authorTintColor: border?.tintColor ?? null,
          body: commentDoc.body,
          createdAt: now.toISOString(),
          userId: user.userId,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
