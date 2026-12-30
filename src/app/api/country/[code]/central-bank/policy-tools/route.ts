import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getBankId, getMonetaryPolicyScope } from "@/lib/centralBank/helpers";
import { getInflationTarget } from "@/lib/budget/inflation";
import { validateOvernightRepoSettings } from "@/lib/centralBank/rules/overnightFacility";
import { validateStandingFacilityUpdate } from "@/lib/banking/rules/standingFacilities";
import {
  INFLATION_TARGET_COOLDOWN_TURNS,
  resolveEffectiveInflationTarget,
  targetChangeScrutinyPenalty,
  validateInflationTarget,
} from "@/lib/centralBank/rules/policyTarget";
import { syncActiveEuroMonetaryPolicy } from "@/lib/currency/euro/service";
import { PRIME_RATE_CEILING, type CentralBank } from "@/lib/db/types/centralBank";
import type { Filter } from "mongodb";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";

const corridorSchema = z.object({
  minOffset: z.number().finite(),
  maxOffset: z.number().finite(),
});

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("set_overnight_repo"),
    overnightRepoRate: z.number().min(0).max(PRIME_RATE_CEILING).nullable(),
    overnightRepoTargetDrain: z.number().min(0).optional(),
  }),
  z.object({
    action: z.literal("set_standing_facilities"),
    iorbRate: z.number().min(0).max(PRIME_RATE_CEILING).nullable().optional(),
    discountWindowSpreadPp: z.number().min(0.5).max(8).nullable().optional(),
    regQDepositCorridor: corridorSchema.nullable().optional(),
    regQLendingCorridor: corridorSchema.nullable().optional(),
  }),
  z.object({
    action: z.literal("set_inflation_target"),
    targetInflation: z.number().min(0.5).max(8).nullable(),
    reason: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("set_forward_guidance"),
    stance: z.enum(["hawkish", "neutral", "dovish"]),
    note: z.string().trim().max(240).optional(),
  }),
]);

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const countryId = (await context.params).code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(404, "Country not found");

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const [scope, gameState] = await Promise.all([
      getMonetaryPolicyScope(db, countryId),
      getGameStateCore(db),
    ]);
    const authorityId = scope.bankId;
    const bank = await centralBanksCollection(db).findOne({ _id: authorityId });
    if (!bank) return errorResponse(404, "Monetary authority unavailable");

    const isAdmin = auth.user.isAdmin === true;
    const isChair =
      auth.user.character?._id != null &&
      bank.chairCharacterId?.toString() === auth.user.character._id.toString();
    if (!isAdmin && (!isChair || bank.chairControlsLocked)) {
      return errorResponse(
        403,
        "Only the sitting central bank chair or an admin may adjust policy tools"
      );
    }

    const turn = gameState?.currentTurn ?? 0;
    const now = new Date();
    const cmd = parsed.data;

    if (cmd.action === "set_overnight_repo") {
      const checked = validateOvernightRepoSettings({
        ratePercent: cmd.overnightRepoRate,
        targetDrain: cmd.overnightRepoTargetDrain,
        primeRate: bank.primeRate,
      });
      if (!checked.ok) return errorResponse(400, checked.error);

      await centralBanksCollection(db).updateOne(
        { _id: authorityId },
        {
          $set: {
            overnightRepoRate: checked.ratePercent,
            overnightRepoTargetDrain: checked.targetDrain,
            updatedAt: now,
          },
        }
      );
      return NextResponse.json({
        success: true,
        overnightRepoRate: checked.ratePercent,
        overnightRepoTargetDrain: checked.targetDrain,
      });
    }

    if (cmd.action === "set_standing_facilities") {
      const checked = validateStandingFacilityUpdate({
        primeRate: bank.primeRate,
        iorbRate: cmd.iorbRate,
        discountWindowSpreadPp: cmd.discountWindowSpreadPp,
        regQDepositCorridor: cmd.regQDepositCorridor,
        regQLendingCorridor: cmd.regQLendingCorridor,
      });
      if (!checked.ok) return errorResponse(400, checked.error);

      const $set: Record<string, unknown> = { updatedAt: now };
      if (cmd.iorbRate !== undefined) $set.iorbRate = cmd.iorbRate;
      if (cmd.discountWindowSpreadPp !== undefined) {
        $set.discountWindowSpreadPp = cmd.discountWindowSpreadPp;
      }
      if (cmd.regQDepositCorridor !== undefined) {
        $set.regQDepositCorridor = cmd.regQDepositCorridor;
      }
      if (cmd.regQLendingCorridor !== undefined) {
        $set.regQLendingCorridor = cmd.regQLendingCorridor;
      }

      await centralBanksCollection(db).updateOne({ _id: authorityId }, { $set });
      await syncActiveEuroMonetaryPolicy(db, authorityId);

      return NextResponse.json({ success: true, updated: $set });
    }

    if (cmd.action === "set_inflation_target") {
      const checked = validateInflationTarget(cmd.targetInflation);
      if (!checked.ok) return errorResponse(400, checked.error);

      if (
        !isAdmin &&
        bank.lastTargetChangeTurn != null &&
        turn - bank.lastTargetChangeTurn < INFLATION_TARGET_COOLDOWN_TURNS
      ) {
        const remaining = INFLATION_TARGET_COOLDOWN_TURNS - (turn - bank.lastTargetChangeTurn);
        return errorResponse(
          409,
          `Inflation target can be revised again in ${remaining} turn${remaining === 1 ? "" : "s"}`
        );
      }

      const eraBaseline = getInflationTarget(countryId, gameState?.currentYear);
      const previousTarget = resolveEffectiveInflationTarget(
        eraBaseline,
        bank.targetInflationOverride
      );
      const nextTarget = resolveEffectiveInflationTarget(eraBaseline, checked.value);
      const scrutinyCost = targetChangeScrutinyPenalty(previousTarget, nextTarget, eraBaseline);
      const nextInfamy = Math.min(
        100,
        Math.round(((bank.chairInfamy ?? 0) + scrutinyCost) * 10) / 10
      );

      // The cooldown and the chair are re-checked in the write itself, so two requests
      // sent together cannot both change the target.
      const changed = await centralBanksCollection(db).updateOne(
        {
          _id: authorityId,
          lastTargetChangeTurn: bank.lastTargetChangeTurn ?? null,
          chairCharacterId: bank.chairCharacterId ?? null,
        } as Filter<CentralBank>,
        {
          $set: {
            targetInflationOverride: checked.value,
            lastTargetChangeTurn: turn,
            ...(scrutinyCost > 0 ? { chairInfamy: nextInfamy } : {}),
            updatedAt: now,
          },
        }
      );

      if (changed.matchedCount !== 1) {
        return errorResponse(409, "The inflation target just changed. Refresh and try again.");
      }

      // Keep national mirror doc in sync when bankId != authorityId.
      const nationalBankId = getBankId(countryId);
      if (nationalBankId !== authorityId) {
        await centralBanksCollection(db).updateOne(
          { _id: nationalBankId },
          { $set: { targetInflationOverride: checked.value, updatedAt: now } }
        );
      }

      return NextResponse.json({
        success: true,
        targetInflation: nextTarget,
        targetInflationOverride: checked.value,
        scrutinyCost,
      });
    }

    // set_forward_guidance
    await centralBanksCollection(db).updateOne(
      { _id: authorityId },
      {
        $set: {
          forwardGuidance: cmd.stance,
          forwardGuidanceNote: cmd.note?.trim() || undefined,
          forwardGuidanceTurn: turn,
          updatedAt: now,
        },
      }
    );

    return NextResponse.json({
      success: true,
      forwardGuidance: cmd.stance,
      forwardGuidanceNote: cmd.note?.trim() || null,
      forwardGuidanceTurn: turn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
