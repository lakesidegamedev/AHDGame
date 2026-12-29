import { logger } from "@/lib/observability/logger";
/**
 * GET  /api/congress/leaders  — list all Congress leadership roles and current holders
 * POST /api/congress/leaders  — admin: assign or clear a role (body: { role, characterId? })
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getPartyMap } from "@/lib/db/partyMap";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getAuthUser } from "@/lib/auth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { leadersAssignSchema } from "@/lib/api/schemas/congress";
import { getHouseComposition } from "@/lib/congress/houseComposition";
import { getSenateComposition } from "@/lib/congress/senateComposition";
import { LEADERSHIP_ROLES } from "@/lib/congress/leadershipRoles";
import {
  loadCongressLeaders,
  type CongressLeadersResponse,
  type LeaderDisplay,
} from "@/lib/congress/queries/loadCongressLeaders";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";

export type { CongressLeadersResponse, LeaderDisplay };

// GET /api/congress/leaders — Returns all Congress leadership roles and their current holders.
// Auth: public
// Errors: 400
export async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser().catch(() => null);
    const isAdmin = authUser?.isAdmin === true;
    return NextResponse.json(await loadCongressLeaders(db, isAdmin));
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/congress/leaders — Admin-only: assigns or clears a Congress leadership role.
// Auth: requireBasicAuth
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    const rateLimit = checkRateLimit(`api/congress/leaders:${authUser.userId}`, 30, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    if (!authUser.isAdmin) return errorResponse(403, "Admin only");

    const parsed = await parseJsonBody(request, leadersAssignSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { role, characterId } = parsed.data;
    const roleKey = role;
    const roleConfig = LEADERSHIP_ROLES.find((entry) => entry.role === roleKey);

    const db = await getDb();
    const now = new Date();

    if (!characterId || characterId.trim() === "") {
      await congressLeadersCollection(db).updateOne(
        { role: roleKey },
        {
          $set: {
            characterId: null,
            characterName: "Vacant",
            party: undefined,
            updatedAt: now,
          },
        },
        { upsert: true }
      );
      return NextResponse.json({ message: `Role ${role} cleared.` });
    }

    if (!ObjectId.isValid(characterId)) {
      return errorResponse(400, "Invalid character ID");
    }
    const char = await charactersCollection(db).findOne(
      { _id: new ObjectId(characterId) },
      { projection: { name: 1, party: 1 } }
    );
    if (!char) return errorResponse(404, "Character not found");
    if (!roleConfig) {
      return errorResponse(400, "Unknown leadership role");
    }

    const holdsChamberSeat = await electedOfficialsCollection<Document>(db).findOne({
      characterId: char._id,
      officeType: roleConfig.chamber,
    });
    if (!holdsChamberSeat) {
      return errorResponse(
        403,
        `Only current ${roleConfig.chamber === "house" ? "House members" : "Senators"} may hold this role.`
      );
    }

    if (roleKey === "majority_leader_house" || roleKey === "majority_leader_senate") {
      const partyMap = await getPartyMap(db, "US");
      const majorityParty =
        roleKey === "majority_leader_house"
          ? (await getHouseComposition(db, partyMap)).majorityParty
          : (await getSenateComposition(db, partyMap)).majorityParty;
      if (!majorityParty || char.party !== majorityParty) {
        return errorResponse(403, "Only the chamber's current majority party may hold this role.");
      }
    }

    await congressLeadersCollection(db).updateOne(
      { role: roleKey },
      {
        $set: {
          role: roleKey,
          characterId: char._id,
          characterName: char.name,
          party: char.party ?? undefined,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const { markCongressLeadershipHeld } = await import("@/lib/wiki/markCongressLeadership");
    markCongressLeadershipHeld(db, characterId, now).catch((err) =>
      logger.error("congress/leaders", "Failed to mark congress leadership", err)
    );

    return NextResponse.json({ message: `${char.name} assigned to ${role}.` });
  } catch (error) {
    return handleRouteError(error);
  }
}
