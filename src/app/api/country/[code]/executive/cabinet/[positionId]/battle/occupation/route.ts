// POST /api/country/[code]/executive/cabinet/[positionId]/battle/occupation
// Manage active occupation posture, partisan resistance funding, defensive tactics,
// 1-5 state theater fronts, and front general orders for a live conflict.
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { authorizeBattleAction, canActAtTheater } from "@/lib/api/battleAuthz";
import { getConflict, getConflictsCollection } from "@/lib/db/collections/conflicts";
import { getMilitaryFormations } from "@/lib/db/collections/militaryFormations";
import { debitAppropriation } from "@/lib/db/collections/defenseAppropriation";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import { loadConflictFrontRegions } from "@/lib/military/queries/conflictFrontRegions";
import { isAssignedTo } from "@/lib/military/assignments";
import { loadMilitaryBlocs } from "@/lib/military/blocLookup";
import { hostSideOf, sideOf } from "@/lib/military/occupation";
import { summarizeSignedFront, toSignedControl } from "@/lib/military/rules/signedOccupation";
import {
  RESISTANCE_FUNDING_DURATION_TURNS,
  RESISTANCE_FUNDING_TIERS,
  canFundResistance,
  isOccupierPosture,
  type ResistanceBudgetLevel,
} from "@/lib/military/rules/occupationResistance";
import { COMMANDER_TACTICS, isCommanderTactic } from "@/lib/military/rules/commanderTactics";
import {
  MAX_REGIONS_PER_FRONT,
  MAX_THEATER_FRONTS,
  assignGeneralToFront,
  isFrontGeneralOrder,
  validateTheaterFronts,
} from "@/lib/military/rules/theaterFronts";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_posture"),
    theaterId: z.string().min(1),
    posture: z.string().refine(isOccupierPosture, "Invalid occupier posture"),
  }),
  z.object({
    action: z.literal("fund_resistance"),
    theaterId: z.string().min(1),
    budgetLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  }),
  z.object({
    action: z.literal("set_tactic"),
    theaterId: z.string().min(1),
    frontId: z.string().min(1).max(64).optional(),
    tactic: z.enum(COMMANDER_TACTICS as [string, ...string[]]).refine(isCommanderTactic),
    reconLevel: z.number().int().min(0).max(2).optional(),
  }),
  z.object({
    action: z.literal("configure_fronts"),
    theaterId: z.string().min(1),
    fronts: z
      .array(
        z.object({
          id: z.string().min(1).max(64),
          name: z.string().min(1).max(80),
          regionIds: z.array(z.string().min(1).max(32)).min(1).max(MAX_REGIONS_PER_FRONT),
        })
      )
      .min(1)
      .max(MAX_THEATER_FRONTS),
  }),
  z.object({
    action: z.literal("assign_front_general"),
    theaterId: z.string().min(1),
    frontId: z.string().min(1).max(64),
    generalId: z.string().min(1).max(64),
    order: z.string().refine(isFrontGeneralOrder, "Invalid front order"),
  }),
]);

interface RouteParams {
  params: Promise<{ code: string; positionId: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const ctx = await authorizeBattleAction(params);
    if (ctx.error) return ctx.error;
    const { db, countryId, currentTurn, characterId, isHolder, isAdmin } = ctx;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const input = parsed.data;
    const conflict = await getConflict(db, input.theaterId);
    if (!conflict) {
      return errorResponse(404, "Conflict not found");
    }
    if (conflict.status === "resolved" || conflict.status === "terms_pending") {
      return errorResponse(409, "Conflict is no longer active");
    }
    const denied = await canActAtTheater(db, countryId, input.theaterId, {
      characterId,
      isHolder,
      isAdmin,
    });
    if (denied) return denied;

    const blocs = await loadMilitaryBlocs(db);
    const ownSide = sideOf(conflict, countryId, blocs);
    if (!ownSide) {
      return errorResponse(403, "Your nation has no side in this conflict");
    }
    const hostSide = hostSideOf(conflict.hostCountry, conflict.sideA, conflict.sideB);
    const signed = toSignedControl({
      occupationScale: conflict.occupationScale,
      signedControl: conflict.signedControl,
      control: conflict.control,
      hostSide,
    });
    const summary = summarizeSignedFront(signed);
    const conflicts = await getConflictsCollection(db);

    if (input.action === "set_posture") {
      if (summary.invadingSide !== ownSide) {
        return errorResponse(403, "Only the occupying side can set occupation posture");
      }
      await conflicts.updateOne(
        { _id: conflict._id },
        {
          $set: {
            "occupationState.occupierPosture": input.posture,
            ...(conflict.occupationState == null
              ? {
                  "occupationState.resistanceLevel": 0,
                  "occupationState.fundedResistanceBySide": {},
                  "occupationState.civilianLossIndex": 0,
                }
              : {}),
          },
        }
      );
      return NextResponse.json({
        ok: true,
        occupationState: {
          resistanceLevel: conflict.occupationState?.resistanceLevel ?? 0,
          occupierPosture: input.posture,
          fundedResistanceBySide: conflict.occupationState?.fundedResistanceBySide ?? {},
          civilianLossIndex: conflict.occupationState?.civilianLossIndex ?? 0,
          lastStepTurn: conflict.occupationState?.lastStepTurn,
        },
      });
    }

    if (input.action === "fund_resistance") {
      if (summary.occupiedSide !== ownSide || !canFundResistance(summary.depthPct)) {
        return errorResponse(
          400,
          "Resistance funding requires at least 15% of your side's territory occupied"
        );
      }
      const level: ResistanceBudgetLevel = input.budgetLevel;
      const tier = RESISTANCE_FUNDING_TIERS[level];
      if (
        (conflict.occupationState?.fundedResistanceBySide?.[ownSide]?.expiresTurn ?? 0) >
        currentTurn
      ) {
        return errorResponse(409, "Resistance cells are already funded. Wait for that to run out.");
      }
      const budget = await federalBudgetCollection(db).findOne({ countryId });
      const cost = budget ? Math.round(resolveDefenseLineFrom(budget) * tier.treasuryShare) : 0;
      if (!(cost > 0) || !(await debitAppropriation(db, countryId, cost))) {
        return errorResponse(409, "The defense budget cannot cover this resistance funding.");
      }
      const fundedEntry = {
        fundedTurn: currentTurn,
        expiresTurn: currentTurn + RESISTANCE_FUNDING_DURATION_TURNS,
        budgetLevel: level,
        fundedByCountry: countryId,
      };
      await conflicts.updateOne(
        { _id: conflict._id },
        {
          $set: {
            [`occupationState.fundedResistanceBySide.${ownSide}`]: fundedEntry,
            ...(conflict.occupationState == null
              ? {
                  "occupationState.resistanceLevel": 0,
                  "occupationState.occupierPosture": "garrison",
                  "occupationState.civilianLossIndex": 0,
                }
              : {}),
          },
        }
      );
      return NextResponse.json({
        ok: true,
        tier: tier.label,
        cost,
        occupationState: {
          resistanceLevel: conflict.occupationState?.resistanceLevel ?? 0,
          occupierPosture: conflict.occupationState?.occupierPosture ?? "garrison",
          fundedResistanceBySide: {
            ...(conflict.occupationState?.fundedResistanceBySide ?? {}),
            [ownSide]: fundedEntry,
          },
          civilianLossIndex: conflict.occupationState?.civilianLossIndex ?? 0,
          lastStepTurn: conflict.occupationState?.lastStepTurn,
        },
      });
    }

    if (input.action === "set_tactic") {
      const frontKey = input.frontId ?? "_main";
      if (
        input.frontId &&
        conflict.fronts?.length &&
        !conflict.fronts.some((f) => f.id === input.frontId)
      ) {
        return errorResponse(400, "Unknown front id");
      }
      const entry = {
        tactic: input.tactic,
        reconLevel: (input.reconLevel ?? 0) as 0 | 1 | 2,
        setByCharacterId: characterId ?? "system",
        setTurn: currentTurn,
      };
      await conflicts.updateOne(
        { _id: conflict._id },
        { $set: { [`pendingDefensiveTactics.${ownSide}.${frontKey}`]: entry } }
      );
      return NextResponse.json({ ok: true, frontKey, defensiveTactic: entry });
    }

    if (input.action === "configure_fronts") {
      // The front plan is shared by both sides, so it is drawn once. Redrawing
      // would let one belligerent erase the other's orders or reweight the war.
      if (conflict.fronts?.length) {
        return errorResponse(409, "The fronts in this war have already been drawn.");
      }
      const allowed = await loadConflictFrontRegions(db, conflict);
      if (allowed.length === 0) {
        return errorResponse(409, "This war has no mapped regions to divide into fronts.");
      }
      const initialControlVal =
        conflict.occupationScale === "signed_100" ? signed : conflict.control;
      const check = validateTheaterFronts(
        input.fronts.map((f) => ({
          ...f,
          terrain: conflict.terrain,
          weight: f.regionIds.length,
          control: initialControlVal,
        })),
        new Set(allowed.map((region) => region.id.toUpperCase()))
      );
      if (!check.ok) {
        return errorResponse(400, check.error);
      }
      // Every region belongs to a front, up to the most five fronts can hold.
      const required = Math.min(allowed.length, MAX_THEATER_FRONTS * MAX_REGIONS_PER_FRONT);
      if (check.normalized.flatMap((f) => f.regionIds).length < required) {
        return errorResponse(400, "Assign every region to a front.");
      }
      const drawn = await conflicts.updateOne(
        {
          _id: conflict._id,
          $or: [{ fronts: { $exists: false } }, { fronts: { $size: 0 } }],
        },
        { $set: { fronts: check.normalized } }
      );
      if (drawn.modifiedCount === 0) {
        return errorResponse(409, "The fronts in this war have already been drawn.");
      }
      return NextResponse.json({ ok: true, fronts: check.normalized });
    }

    const fronts = conflict.fronts ?? [];
    const idx = fronts.findIndex((f) => f.id === input.frontId);
    if (idx < 0) {
      return errorResponse(404, "Front not found on this conflict");
    }
    const { conflictAssignments } = await getMilitaryFormations(db, countryId);
    if (!isAssignedTo(conflictAssignments, input.generalId, input.theaterId)) {
      return errorResponse(400, "That general is not posted to this war.");
    }
    const nextFronts = assignGeneralToFront(fronts, {
      side: ownSide,
      frontId: input.frontId,
      generalId: input.generalId,
      order: input.order,
    });
    await conflicts.updateOne(
      { _id: conflict._id },
      {
        $set: Object.fromEntries(
          nextFronts.flatMap((f, i) => [
            [`fronts.${i}.assignedGeneralIds.${ownSide}`, f.assignedGeneralIds?.[ownSide] ?? []],
            [`fronts.${i}.frontOrders.${ownSide}`, f.frontOrders?.[ownSide] ?? {}],
          ])
        ),
      }
    );
    return NextResponse.json({ ok: true, front: nextFronts[idx] });
  } catch (error) {
    return handleRouteError(error);
  }
}
