import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuth, requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { conflict, handleRouteError, errorResponse, unauthorized } from "@/lib/api/errors";
import { getAuthAdmin } from "@/lib/auth";
import { parseJsonBody } from "@/lib/api/validate";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getGameState } from "@/lib/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { canManageOffice, resolveOfficeAccess } from "@/lib/governorOffice/access";
import {
  applyDistrictRedraw,
  districtMapLimits,
  readDistrictMap,
} from "@/lib/redistricting/legislativeRedraw";
import { validateRedistrictMap } from "@/lib/redistricting/legality";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveStaffRole } from "@/lib/staff/rules";
import { STATE_BILL_VOTING_TURNS } from "@/lib/legislature/billVotingWindow";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { isRpMode } from "@/lib/world/rp/rpModeManifest";

const BodySchema = z.object({
  districts: z
    .array(
      z.object({
        left: z.number().int().min(0).max(16),
        right: z.number().int().min(0).max(16),
        grey: z.number().int().min(0).max(16),
      })
    )
    .min(1),
});

export async function POST(
  req: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    const stateId = id.toUpperCase();
    if (!(countryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Unknown country");
    }

    const auth = await requireHumanSessionWithCharacter(req);
    if (!auth.ok) return auth.response;
    const character = auth.user.character;
    const parsed = await parseJsonBody(req, BodySchema);
    if (!parsed.success)
      return errorResponse(parsed.status, parsed.status === 400 ? "Invalid map" : parsed.error);
    const proposed = parsed.data.districts;
    const db = await getDb();
    const now = new Date();
    const submissionId = new ObjectId();
    // A retry must validate the same map and census as the first attempt.
    let expectedMapState: string | undefined;

    return await withSessionDb(db, async (tx) => {
      const actor = await usersCollection(tx).findOne(
        { _id: new ObjectId(auth.user.userId) },
        { projection: { isAdmin: 1, role: 1, isBanned: 1 } }
      );
      if (!actor || actor.isBanned === true) throw unauthorized();
      const isAdmin = resolveStaffRole(actor) === "admin";
      const gs = await getGameState(tx);
      if (isRpMode(gs?.regionMode)) {
        return errorResponse(409, "Redistricting is disabled in RP mode.");
      }
      const currentYear = gs?.currentYear;
      let governorParty = "";
      if (!isAdmin) {
        const access = await resolveOfficeAccess(tx, countryId, stateId, character._id);
        if (!access.canManage) {
          return errorResponse(403, "Only the governor may submit a map");
        }
        governorParty = access.officeParty ?? "";

        if (typeof gs?.lastCensusYear !== "number" || gs.lastCensusYear !== currentYear) {
          if (expectedMapState !== undefined)
            throw conflict("The census window changed. Refresh and try again.");
          return errorResponse(403, "Redistricting is only allowed in a census year");
        }
      }

      const scope = { countryId, stateId };
      const docs = await readDistrictMap(tx, scope);
      const mapState = JSON.stringify([gs?.preset, gs?.lastCensusYear, currentYear, docs]);
      if (expectedMapState !== undefined && expectedMapState !== mapState)
        throw conflict("The district map changed. Refresh and try again.");
      expectedMapState = mapState;
      if (docs.length === 0) {
        return errorResponse(404, "No districts to redraw");
      }
      if (!isAdmin && docs.some((d) => d.lastRedrawnCensus === currentYear)) {
        throw conflict("This map has already been redrawn this census");
      }

      if (currentYear === undefined) throw conflict("The game year is unavailable");
      if (proposed.length !== docs.length) {
        return errorResponse(400, `Expected ${docs.length} districts, got ${proposed.length}`);
      }

      const { budget, caps } = await districtMapLimits(tx, scope, docs);
      const { legal, violations } = validateRedistrictMap(proposed, budget, caps);
      if (!legal) {
        return errorResponse(400, "Illegal map", { extra: { violations } });
      }

      if (isAdmin) {
        await applyDistrictRedraw(tx, scope, docs, submissionId, {
          censusYear: currentYear,
          actorCharacterId: character._id,
          actorParty: "admin",
          after: proposed,
          lawSnapshot: caps,
          createdAt: now,
        });
        return NextResponse.json({ ok: true, message: "Map redrawn" });
      }

      if (countryId !== COUNTRY_CONFIGS.US.id || gs?.currentTurn === undefined)
        throw conflict("No congressional redistricting vote is available.");
      const firstDistrictId = docs[0]._id;
      const claim = await congressionalDistrictsCollection(tx).updateOne(
        { ...scope, _id: firstDistrictId, pendingRedistrictBillId: { $exists: false } },
        { $set: { pendingRedistrictBillId: submissionId } }
      );
      if (claim.matchedCount !== 1) throw conflict("A map is already before the legislature.");

      await stateBillsCollection(tx).insertOne({
        ...scope,
        _id: submissionId,
        title: `${currentYear} congressional district map`,
        summary:
          "Adopt the governor’s proposed congressional district map for the next House election.",
        sponsorId: character._id,
        sponsorName: character.name,
        sponsorParty: governorParty,
        status: "active",
        redistricting: {
          censusYear: currentYear,
          firstDistrictId,
          before: docs.map((d) => d.squares),
          proposed,
          caps,
        },
        votesFor: 0,
        votesAgainst: 0,
        votesAbstain: 0,
        votes: {},
        proposedAt: now,
        votingStartedAt: now,
        votingEndsAt: new Date(now.getTime() + STATE_BILL_VOTING_TURNS * MS_PER_TURN),
        votingEndsOnTurn: gs.currentTurn + STATE_BILL_VOTING_TURNS,
        createdAt: now,
        updatedAt: now,
      });

      return NextResponse.json({ ok: true, billId: submissionId.toHexString() }, { status: 201 });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase();
    const stateId = id.toUpperCase();
    if (!(countryId in COUNTRY_CONFIGS)) {
      return errorResponse(400, "Unknown country");
    }

    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const character = auth.user.character ?? null;
    const admin = await getAuthAdmin();
    const isAdmin = !!admin;

    const db = await getDb();
    const gs = await gameStateCollection<{
      _id: string;
      currentYear?: number;
      lastCensusYear?: number;
    }>(db).findOne(
      { _id: "current" },
      { projection: { _id: 1, currentYear: 1, lastCensusYear: 1 } }
    );

    const scope = { countryId: countryId as CountryId, stateId };
    const docs = await readDistrictMap(db, scope);
    const { budget, caps } = await districtMapLimits(db, scope, docs);
    const districts = docs.map((d) => ({ index: d.index, squares: d.squares }));
    const pendingBillId = docs[0]?.pendingRedistrictBillId?.toHexString() ?? null;

    // Eligibility, with a human-readable reason for the first failing gate.
    let reason: string | null = null;
    const currentYear = gs?.currentYear;
    if (docs.length === 0) reason = "This state has no districts.";
    else if (isAdmin) {
      if (!character) reason = "You need an active character to submit a redraw.";
    } else if (!character) reason = "You need an active character.";
    else if (!(await canManageOffice(db, countryId as CountryId, stateId, character._id)))
      reason = "Only the governor may submit a map.";
    else if (typeof gs?.lastCensusYear !== "number" || gs.lastCensusYear !== currentYear)
      reason = "Redistricting is only allowed in a census year.";
    else if (docs.some((d) => d.lastRedrawnCensus === currentYear))
      reason = "This map has already been redrawn this census.";
    else if (pendingBillId) reason = "A map is already before the legislature.";
    else if (!caps.canDraw)
      reason =
        "An independent or bipartisan commission draws this map; the legislature cannot redraw it.";

    return NextResponse.json({
      canRedraw: reason === null,
      reason,
      districts,
      budget,
      caps,
      pendingBillId,
      isAdminOverride: isAdmin && reason === null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
