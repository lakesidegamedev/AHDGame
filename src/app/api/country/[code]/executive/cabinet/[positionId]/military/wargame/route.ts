// POST /api/country/[code]/executive/cabinet/[positionId]/military/wargame
// Defense Minister peacetime joint exercise reusing live resolvePvpBattle math.
// Dry-run by default (zero DB writes); commit:true applies a bounded readiness
// and general XP pulse on a 24-turn cooldown.
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { authorizeBattleAction } from "@/lib/api/battleAuthz";
import { getMilitaryUnitsCollection } from "@/lib/db/collections/militaryUnits";
import { getMilitaryFormationsCollection } from "@/lib/db/collections/militaryFormations";
import { getCharacterGeneralsCollection } from "@/lib/db/collections/characterGenerals";
import { levelGeneral } from "@/lib/military/generals";
import { buildBattleSide } from "@/lib/military/battleSides";
import { COMMANDER_TACTICS, isCommanderTactic } from "@/lib/military/rules/commanderTactics";
import {
  WARGAME_COOLDOWN_TURNS,
  WARGAME_GENERAL_XP_PULSE,
  WARGAME_READINESS_PULSE,
  isWargameTemplateId,
  runWargameExercise,
} from "@/lib/military/wargame";

const wargameSchema = z.object({
  templateId: z.string().refine(isWargameTemplateId, "Invalid wargame template"),
  playerTactic: z
    .enum(COMMANDER_TACTICS as [string, ...string[]])
    .refine(isCommanderTactic)
    .optional(),
  reconLevel: z.number().int().min(0).max(2).optional(),
  commit: z.boolean().optional(),
});

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const ctx = await authorizeBattleAction(params);
    if (ctx.error) return ctx.error;
    const { db, countryId, currentTurn, isHolder, isAdmin } = ctx;
    if (!isHolder && !isAdmin) {
      return errorResponse(403, "Only the defense minister can run military wargames");
    }

    const parsed = await parseJsonBody(request, wargameSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { templateId, playerTactic, reconLevel, commit } = parsed.data;

    const unitsCol = getMilitaryUnitsCollection(db);
    const units = await unitsCol
      .find({ countryId })
      .project({
        _id: 1,
        countryId: 1,
        branchId: 1,
        domain: 1,
        name: 1,
        type: 1,
        icon: 1,
        basePower: 1,
        personnel: 1,
        upkeepBase: 1,
        posture: 1,
        techTier: 1,
        vet: 1,
        xp: 1,
        readiness: 1,
        equipment: 1,
        drill: 1,
        theaterId: 1,
        assignedGeneralId: 1,
        createdTurn: 1,
      })
      .toArray();
    if (units.length === 0) {
      return errorResponse(400, "No active military formations available for an exercise");
    }

    const attackerSide = await buildBattleSide(db, countryId, units as never, {});
    const exercise = runWargameExercise({
      countryId,
      currentTurn,
      templateId,
      attackerSide,
      playerTactic,
      reconLevel: (reconLevel ?? 1) as 0 | 1 | 2,
    });

    if (!commit) {
      return NextResponse.json({ ok: true, committed: false, exercise });
    }

    const formationsCol = getMilitaryFormationsCollection(db);
    const cooldownFilter = {
      countryId,
      $or: [
        { lastWargameTurn: { $exists: false } },
        { lastWargameTurn: { $lte: currentTurn - WARGAME_COOLDOWN_TURNS } },
      ],
    };
    const claimed = await formationsCol.updateOne(cooldownFilter, {
      $set: { lastWargameTurn: currentTurn },
    });
    if (claimed.matchedCount === 0) {
      const existing = await formationsCol.findOne(
        { countryId },
        { projection: { lastWargameTurn: 1 } }
      );
      if (existing == null) {
        try {
          const inserted = await formationsCol.updateOne(
            { countryId },
            { $setOnInsert: { countryId, lastWargameTurn: currentTurn } },
            { upsert: true }
          );
          if (inserted.upsertedCount === 0) {
            return errorResponse(409, "Joint exercise claim conflicted; please retry");
          }
        } catch {
          return errorResponse(409, "Joint exercise claim conflicted; please retry");
        }
      } else {
        const lastTurn =
          typeof existing.lastWargameTurn === "number" ? existing.lastWargameTurn : currentTurn;
        return errorResponse(
          409,
          `Joint exercise on cooldown until turn ${lastTurn + WARGAME_COOLDOWN_TURNS}`
        );
      }
    }

    const readinessOps = units
      .filter((u) => (u.readiness ?? 0) < 100)
      .map((u) => ({
        updateOne: {
          filter: { _id: u._id, countryId },
          update: {
            $set: { readiness: Math.min(100, (u.readiness ?? 0) + WARGAME_READINESS_PULSE) },
          },
        },
      }));
    if (readinessOps.length > 0) {
      await unitsCol.bulkWrite(readinessOps);
    }

    const genOps = Object.entries(attackerSide.generalsById).map(([cid, gen]) => ({
      updateOne: {
        filter: { characterId: cid },
        update: { $set: { general: levelGeneral(gen, WARGAME_GENERAL_XP_PULSE) } },
      },
    }));
    if (genOps.length > 0) {
      await getCharacterGeneralsCollection(db).bulkWrite(genOps);
    }

    return NextResponse.json({
      ok: true,
      committed: true,
      readinessPulse: WARGAME_READINESS_PULSE,
      generalXpPulse: WARGAME_GENERAL_XP_PULSE,
      cooldownUntilTurn: currentTurn + WARGAME_COOLDOWN_TURNS,
      exercise,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
