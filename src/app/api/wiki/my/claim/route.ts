import { logger } from "@/lib/observability/logger";
/**
 * POST /api/wiki/my/claim
 *
 * Create a stub wiki page for the current player or their corporation, using
 * a deterministic slug derived from the target entity's ObjectId. Idempotent:
 * if a page with that slug exists, returns the existing slug.
 *
 * Body: { target: "player" | "corporation" | "party", corporationSequentialId?: number }
 * Returns: { slug, created }
 *
 * The "corporation" target requires the caller to be the CEO.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { checkWikiDisabled } from "@/lib/api/wikiGuard";
import { checkWikiCreateCooldown, formatCooldownMessage } from "@/lib/wiki/createCooldown";
import { notifyModeratorsOfWikiSubmission } from "@/lib/wiki/reviewNotifications";
import { getGameStamp } from "@/lib/wiki/gameConfig";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { WikiPage } from "@/lib/db/types/wikiPage";
import {
  corporationWikiSlug,
  corporationWikiStarter,
  partyWikiSlug,
  partyWikiStarter,
  playerWikiSlug,
  playerWikiStarter,
} from "@/lib/wiki/playerPages";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { wikiPagesCollection } from "@/lib/db/repositories/wikiPages";

const claimSchema = z.object({
  target: z.enum(["player", "corporation", "party"]),
  corporationSequentialId: z.number().int().positive().optional(),
});

export async function POST(request: Request) {
  try {
    const blocked = await checkWikiDisabled();
    if (blocked) return blocked;

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const { user } = auth;

    const rateLimit = checkRateLimit(`api/wiki/my/claim:${user.userId}`, 10, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, claimSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const wikiPages = wikiPagesCollection(db);
    const userObjectId = new ObjectId(user.userId);
    const now = new Date();

    let slug: string;
    let title: string;
    let description: string;
    let content: string;
    let tags: string[];
    let category: "characters" | "corporations" | "player-parties";

    if (parsed.data.target === "player") {
      const character = user.character;
      if (typeof character.sequentialId !== "number") {
        return errorResponse(409, "Your character is missing a public ID; contact an admin.");
      }
      slug = playerWikiSlug(character.sequentialId);
      title = `${character.name} (Politician)`;
      description = `Player-maintained biography page for ${character.name}.`;
      content = playerWikiStarter(character.name);
      tags = ["player", "biography"];
      category = "characters";
    } else if (parsed.data.target === "corporation") {
      // Corporation: caller must be the active CEO of the requested corp.
      // The optional public ID keeps older callers working while allowing a
      // CEO of several corporations to claim the page they are viewing.
      const corp = await corporationsCollection(db).findOne(
        {
          ceoId: user.character._id,
          userId: userObjectId,
          ...(parsed.data.corporationSequentialId != null
            ? { sequentialId: parsed.data.corporationSequentialId }
            : {}),
        },
        { projection: { sequentialId: 1, name: 1 } }
      );
      if (!corp) {
        return errorResponse(403, "You are not the CEO of any corporation");
      }
      if (typeof corp.sequentialId !== "number") {
        return errorResponse(409, "Your corporation is missing a public ID; contact an admin.");
      }
      slug = corporationWikiSlug(corp.sequentialId);
      title = `${corp.name} (Corporation)`;
      description = `Company page for ${corp.name}.`;
      content = corporationWikiStarter(corp.name);
      tags = ["corporation", "company"];
      category = "corporations";
    } else {
      // Party: caller must currently be chair/vice-chair/treasurer of a party.
      const party = await politicalPartiesCollection(db).findOne(
        {
          $or: [
            { chairId: user.character._id },
            { viceChairId: user.character._id },
            { treasurerId: user.character._id },
          ],
        },
        { projection: { countryId: 1, sequentialId: 1, name: 1 } }
      );
      if (!party) {
        return errorResponse(
          403,
          "Only a party's chair, vice-chair, or treasurer can claim its page."
        );
      }
      slug = partyWikiSlug(party.countryId, party.sequentialId);
      title = `${party.name} (Party)`;
      description = `Party-maintained page for ${party.name}.`;
      content = partyWikiStarter(party.name);
      tags = ["party", "politics"];
      category = "player-parties";
    }

    const existing = await wikiPages.findOne({ slug });
    if (existing) {
      return NextResponse.json({ slug, created: false });
    }

    // Respect the 12 h cooldown on brand-new pages (mods bypass).
    const isMod = user.isAdmin === true || user.role === "moderator";
    const cooldown = await checkWikiCreateCooldown(db, userObjectId, { bypass: isMod });
    if (!cooldown.ok) {
      return errorResponse(429, formatCooldownMessage(cooldown), {
        extra: { retryAfterMs: cooldown.remainingMs },
      });
    }

    const stub: WikiPage = {
      _id: new ObjectId(),
      slug,
      title,
      description,
      content,
      category,
      status: "pending_review",
      submittedBy: userObjectId,
      tags,
      isAutoGenerated: false,
      ...getGameStamp(),
      createdAt: now,
      updatedAt: now,
      editHistory: [{ userId: userObjectId, timestamp: now, action: "created" }],
    };
    await wikiPages.insertOne(stub);

    notifyModeratorsOfWikiSubmission({
      slug,
      title,
      submitterName: user.character.name,
    }).catch((err) => logger.error("wiki/claim", "Claim notify failed", err));

    return NextResponse.json({ slug, created: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
