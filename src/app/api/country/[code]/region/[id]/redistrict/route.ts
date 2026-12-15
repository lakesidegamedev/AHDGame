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
import { canManageOffice } from "@/lib/governorOffice/access";
import { checkStateTrifecta } from "@/lib/redistricting/trifecta";
import { computeRedistrictCaps } from "@/lib/redistricting/caps";
import { effectiveRedistrictCaps } from "@/lib/redistricting/autoMap";
import { validateRedistrictMap } from "@/lib/redistricting/legality";
import type { CongressionalDistrict, DistrictSquares } from "@/lib/db/types/congressionalDistrict";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { redistrictLedgerCollection } from "@/lib/db/repositories/redistrictLedger";
import { usersCollection } from "@/lib/db/repositories/users";
import { resolveStaffRole } from "@/lib/staff/rules";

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
    const db = await getDb();
    const parsed = await parseJsonBody(req, BodySchema);
    if (!parsed.success)
      return errorResponse(parsed.status, parsed.status === 400 ? "Invalid map" : parsed.error);
    const proposed = parsed.data.districts;
    const now = new Date();
    const ledgerId = new ObjectId();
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
      const currentYear = gs?.currentYear;
      let trifectaPartyId = "";
      if (!isAdmin) {
        const canManage = await canManageOffice(tx, countryId, stateId, character._id);
        if (!canManage) {
          return errorResponse(403, "Only the governor may redraw the map");
        }

        if (typeof gs?.lastCensusYear !== "number" || gs.lastCensusYear !== currentYear) {
          if (expectedMapState !== undefined)
            throw conflict("The census window changed. Refresh and try again.");
          return errorResponse(403, "Redistricting is only allowed in a census year");
        }

        const trifecta = await checkStateTrifecta(tx, countryId, stateId);
        if (!trifecta.hasTrifecta) {
          return errorResponse(
            403,
            "A redraw requires controlling the governorship and the state legislature"
          );
        }
        trifectaPartyId = trifecta.partyId ?? "";
      }

      const districts = congressionalDistrictsCollection(tx);
      const docs = await districts
        .find(
          { countryId, stateId },
          {
            projection: { _id: 1, index: 1, squares: 1, lastRedrawnCensus: 1, updatedAt: 1 },
          }
        )
        .sort({ index: 1 })
        .toArray();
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

      const budget: DistrictSquares = docs.reduce(
        (acc, d) => ({
          left: acc.left + d.squares.left,
          right: acc.right + d.squares.right,
          grey: acc.grey + d.squares.grey,
        }),
        { left: 0, right: 0, grey: 0 }
      );

      const caps = effectiveRedistrictCaps(
        budget,
        await computeRedistrictCaps(tx, countryId, stateId, docs.length)
      );
      const { legal, violations } = validateRedistrictMap(proposed, budget, caps);
      if (!legal) {
        return errorResponse(400, "Illegal map", { extra: { violations } });
      }

      const before = docs.map((d) => d.squares);
      const claim = await districts.bulkWrite(
        docs.map((district, index) => {
          const sq = proposed[index];
          return {
            updateOne: {
              filter: {
                _id: district._id,
                countryId,
                stateId,
                index: district.index,
                "squares.left": district.squares.left,
                "squares.right": district.squares.right,
                "squares.grey": district.squares.grey,
                lastRedrawnCensus: district.lastRedrawnCensus ?? null,
                updatedAt: district.updatedAt ?? { $exists: false },
              },
              update: {
                $set: {
                  squares: sq,
                  netLean: sq.right - sq.left,
                  greyShare: sq.grey / 16,
                  source: "redraw",
                  lastRedrawnCensus: currentYear,
                  updatedAt: now,
                },
              },
            },
          };
        }),
        { ordered: true }
      );
      if (claim.matchedCount !== docs.length)
        throw conflict("The district map changed. Refresh and try again.");
      await redistrictLedgerCollection(tx).insertOne({
        _id: ledgerId,
        countryId,
        stateId,
        censusYear: currentYear,
        actorCharacterId: character._id,
        actorParty: isAdmin ? "admin" : trifectaPartyId,
        before,
        after: proposed,
        lawSnapshot: {
          canDraw: caps.canDraw,
          maxDistrictDeviation: caps.maxDistrictDeviation,
          maxPackedDistricts: caps.maxPackedDistricts,
          efficiencyGapCeiling: caps.efficiencyGapCeiling,
        },
        createdAt: now,
      });

      return NextResponse.json({ ok: true, message: "Map redrawn" });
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
    const gs = await getGameState();

    const docs = (await congressionalDistrictsCollection(db)
      .find({ countryId, stateId } as Partial<CongressionalDistrict>, {
        projection: { _id: 1, index: 1, squares: 1, lastRedrawnCensus: 1 },
      })
      .sort({ index: 1 })
      .toArray()) as CongressionalDistrict[];

    const budget: DistrictSquares = docs.reduce(
      (acc, d) => ({
        left: acc.left + d.squares.left,
        right: acc.right + d.squares.right,
        grey: acc.grey + d.squares.grey,
      }),
      { left: 0, right: 0, grey: 0 }
    );
    const caps = effectiveRedistrictCaps(
      budget,
      await computeRedistrictCaps(db, countryId, stateId, docs.length || 1)
    );
    const districts = docs.map((d) => ({ index: d.index, squares: d.squares }));

    // Eligibility, with a human-readable reason for the first failing gate.
    let reason: string | null = null;
    const currentYear = gs?.currentYear;
    if (docs.length === 0) reason = "This state has no districts.";
    else if (isAdmin) {
      // Admins bypass governor, trifecta, census-year, and commission gates.
      if (!character) reason = "You need an active character to submit a redraw.";
    } else if (!character) reason = "You need an active character.";
    else if (!(await canManageOffice(db, countryId as CountryId, stateId, character._id)))
      reason = "Only the governor may redraw the map.";
    else if (typeof gs?.lastCensusYear !== "number" || gs.lastCensusYear !== currentYear)
      reason = "Redistricting is only allowed in a census year.";
    else if (docs.some((d) => d.lastRedrawnCensus === currentYear))
      reason = "This map has already been redrawn this census.";
    else if (!(await checkStateTrifecta(db, countryId, stateId)).hasTrifecta)
      reason = "A redraw requires controlling the governorship and the state legislature.";
    else if (!caps.canDraw)
      reason =
        "An independent or bipartisan commission draws this map; the legislature cannot redraw it.";

    return NextResponse.json({
      canRedraw: reason === null,
      reason,
      districts,
      budget,
      caps,
      isAdminOverride: isAdmin && reason === null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
