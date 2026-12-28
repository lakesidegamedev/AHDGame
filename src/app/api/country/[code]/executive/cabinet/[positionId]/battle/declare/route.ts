// POST   /api/country/[code]/executive/cabinet/[positionId]/battle/declare
// DELETE /api/country/[code]/executive/cabinet/[positionId]/battle/declare?theaterId=<id>
// Declare (or withdraw) an offensive at a theater against a specific enemy nation.
// Resolves on the next turn tick. Auth: the theater commander where one is designated,
// otherwise the defense holder; admin always. Gated by the defense seat.
// Errors: 400, 401, 403, 404, 409.
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { authorizeBattleAction, canActAtTheater } from "@/lib/api/battleAuthz";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import {
  getBattleDeclarationsCollection,
  getPendingDeclaration,
} from "@/lib/db/collections/battleDeclarations";
import { belligerentSideOf } from "@/lib/military/conflictVisibility";
import { isFactionEntity } from "@/lib/military/factionEntity";
import { canEnterTheatre } from "@/lib/military/rosterGate";
import { sideOf } from "@/lib/military/occupation";
import { loadMilitaryBlocs } from "@/lib/military/blocLookup";
import { getConflict } from "@/lib/db/collections/conflicts";
import { COMMANDER_TACTICS } from "@/lib/military/rules/commanderTactics";
import { isStrategicMissionKind } from "@/lib/military/rules/theaterFronts";
import { isConflictConcluded } from "@/lib/military/conflictLifecycle";

const declareSchema = z.object({
  theaterId: z.string(),
  targetCountry: z.string(),
  frontId: z.string().min(1).max(64).optional(),
  tactic: z.enum(COMMANDER_TACTICS as [string, ...string[]]).optional(),
  reconLevel: z.number().int().min(0).max(2).optional(),
  targetMission: z
    .object({
      kind: z.string().refine(isStrategicMissionKind, "Invalid strategic mission"),
      targetStateId: z.string().min(1).max(32).optional(),
    })
    .optional(),
});

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const ctx = await authorizeBattleAction(params);
    if (ctx.error) return ctx.error;
    const { db, countryId, currentTurn, characterId, isHolder, isAdmin } = ctx;

    const parsed = await parseJsonBody(request, declareSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { theaterId, frontId, tactic, reconLevel, targetMission } = parsed.data;
    // A WorldEntityId, not a CountryId — see the faction note below.
    const targetCountry = parsed.data.targetCountry.toUpperCase();

    const conflict = await getConflict(db, theaterId);
    if (!conflict) {
      return errorResponse(400, "No such conflict");
    }
    if (isConflictConcluded(conflict.status)) {
      return errorResponse(409, "That conflict has already concluded.");
    }
    const denied = await canActAtTheater(db, countryId, theaterId, {
      characterId,
      isHolder,
      isAdmin,
    });
    if (denied) return denied;
    // In a proxy war the enemy is a FACTION — a world entity with no COUNTRY_CONFIGS
    // row — so the country-table check alone refused every declaration at one of
    // these conflicts before `belligerentSideOf` was ever consulted. That check is
    // now only the "is this a real thing at all" fallback; the roster check below is
    // the real gate, and it already refuses anything not in THIS war.
    if (!isFactionEntity(conflict, targetCountry) && !COUNTRY_CONFIGS[targetCountry as CountryId]) {
      return errorResponse(400, "Invalid target country");
    }

    // Opposition is THIS conflict's rosters, never a global bloc table. The table this
    // replaces held 9 of 27 countries and read every missing one as western, which is
    // what stopped an East German player declaring on NATO at all.
    //
    // The two ends resolve by DIFFERENT rules on purpose. The declarer may use
    // `sideOf`'s backer fallback, so a nation in neither roster can still enter an
    // ongoing war on the side its alliance backs. The target may not: you can only
    // attack somebody already in this war, or a belligerent could drag in a bystander.
    // A proxy war admits only countries already on a roster, which is reachable only
    // through a passed Join Conflict bill. `sideOf` below would otherwise place any
    // bloc member by backer — a second door into a war the design says is entered by
    // a bloc vote and a vote of your own legislature.
    if (!canEnterTheatre(countryId, conflict)) {
      return errorResponse(
        400,
        "Your nation is not a belligerent in that conflict. Entry is decided by a bloc resolution and a vote of your legislature."
      );
    }
    const ownSide = sideOf(conflict, countryId, await loadMilitaryBlocs(db));
    if (!ownSide) {
      return errorResponse(400, "Your nation has no side in this conflict");
    }
    const targetSide = belligerentSideOf(conflict, targetCountry);
    if (!targetSide) {
      return errorResponse(400, "Target is not a belligerent in this conflict");
    }
    if (targetSide === ownSide) {
      return errorResponse(400, "Target is on your own side");
    }

    const forceAtTheater = await getMilitaryUnitsCollection(db).countDocuments({
      countryId,
      theaterId,
    });
    if (forceAtTheater === 0) {
      return errorResponse(400, "No forces committed at this theater");
    }

    const existing = await getPendingDeclaration(db, countryId, theaterId);
    if (existing) {
      return errorResponse(409, "An offensive is already pending here");
    }

    if (frontId && conflict.fronts?.length && !conflict.fronts.some((f) => f.id === frontId)) {
      return errorResponse(400, "Unknown front for this conflict");
    }

    const doc = {
      declarerCountry: countryId,
      targetCountry,
      theaterId,
      declaredByCharacterId: characterId,
      declaredTurn: currentTurn,
      status: "pending" as const,
      ...(frontId ? { frontId } : {}),
      ...(tactic ? { tactic } : {}),
      ...(reconLevel !== undefined ? { reconLevel } : {}),
      ...(targetMission ? { targetMission } : {}),
    };
    await getBattleDeclarationsCollection(db).insertOne(doc as never);
    return NextResponse.json({ ok: true, declaration: doc });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: Request, { params }: RouteParams) {
  try {
    const ctx = await authorizeBattleAction(params);
    if (ctx.error) return ctx.error;
    const { db, countryId, characterId, isHolder, isAdmin } = ctx;

    const theaterId = new URL(request.url).searchParams.get("theaterId") ?? "";
    const denied = await canActAtTheater(db, countryId, theaterId, {
      characterId,
      isHolder,
      isAdmin,
    });
    if (denied) return denied;

    const res = await getBattleDeclarationsCollection(db).deleteOne({
      declarerCountry: countryId,
      theaterId,
      status: "pending",
    });
    if (res.deletedCount === 0) {
      return errorResponse(404, "No pending offensive");
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
