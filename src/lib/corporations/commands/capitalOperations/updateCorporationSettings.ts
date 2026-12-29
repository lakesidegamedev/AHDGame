import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { validateOperatingBudgets } from "@/lib/corporations/validateOperatingBudgets";
import { writeParentBranding } from "@/lib/corporations/subsidiaries/parentBrandingWrite";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { updateCorporationSettingsSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import {
  resolveCorporation,
  requireCeo,
  requireCeoOrDirectingParent,
} from "@/lib/api/corporations/resolveQuery";
import { getGameStateCore } from "@/lib/gameState";
import {
  TYPE_SWITCH_COOLDOWN_TURNS,
  TYPE_SWITCH_PENALTY_TURNS,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { migrateUnlockedTechOnPrimaryTypeSwitch } from "@/lib/corporations/techTree/migrateUnlocksOnTypeSwitch";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/settings
 * Update corporation settings (marketing budget, description). CEO only.
 */
export async function updateCorporationSettings(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/capitalOperations/updateCorporationSettings:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, updateCorporationSettingsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const save = async (db: Db, corporation: Corporation, directingParentId: ObjectId | null) => {
      const {
        marketingBudget,
        logisticsBudget,
        rdBudget,
        ceoSalary,
        shareBuybackMode,
        escrowFundingPerTurn,
        description,
        brandColor,
        headerImageUrl,
        secondaryType,
        primaryType,
      } = parsed.data;
      if (ceoSalary !== undefined) {
        return errorResponse(403, "Only the board of directors can set CEO compensation.");
      }

      const updates: Record<string, unknown> = { updatedAt: new Date() };

      const budgetError = await validateOperatingBudgets(db, corporation, {
        marketingBudget,
        logisticsBudget,
        rdBudget,
        ceoSalary,
      });
      if (budgetError) return budgetError;

      if (marketingBudget !== undefined) {
        updates.marketingBudget = marketingBudget;
      }
      if (logisticsBudget !== undefined) {
        updates.logisticsBudget = logisticsBudget;
      }
      if (rdBudget !== undefined) {
        updates.rdBudget = rdBudget;
      }
      if (shareBuybackMode !== undefined) {
        updates.shareBuybackMode = shareBuybackMode;
      }
      if (escrowFundingPerTurn !== undefined) {
        updates.escrowFundingPerTurn = escrowFundingPerTurn;
      }
      if (description !== undefined) {
        updates.description = description;
      }
      if (brandColor !== undefined) {
        updates.brandColor = brandColor;
      }
      if (headerImageUrl !== undefined) {
        updates.headerImageUrl = headerImageUrl;
      }

      let techUnset: Record<string, ""> | undefined;
      let techInc: Record<string, number> | undefined;
      // Type switching (primary or secondary) — enforce cooldown and apply penalty.
      const currentLane = corporation.type;
      const applyPrimaryLane = (lane: OperatingSectorType) => {
        updates.type = lane;
      };
      const isTypeChange =
        (primaryType !== undefined && primaryType !== currentLane) ||
        (secondaryType !== undefined && secondaryType !== (corporation.secondaryType ?? null));

      if (isTypeChange) {
        const gameState = await getGameStateCore();
        const currentTurn = gameState?.currentTurn ?? 0;

        // Enforce cooldown
        const cooldownUntil = corporation.typeSwitchCooldownUntilTurn ?? 0;
        if (currentTurn < cooldownUntil) {
          const remaining = cooldownUntil - currentTurn;
          return errorResponse(400, `Type switch on cooldown. ${remaining} turns remaining.`);
        }

        if (primaryType !== undefined) {
          // Use the incoming secondaryType if provided (including null = removing it),
          // otherwise fall back to the existing value. Don't use ?? here — null is intentional.
          const effectiveSecondary =
            secondaryType !== undefined ? secondaryType : (corporation.secondaryType ?? null);
          if (effectiveSecondary !== null && primaryType === effectiveSecondary) {
            return errorResponse(400, "Primary type cannot be the same as secondary type");
          }
          applyPrimaryLane(primaryType);

          // Sector research is lane-specific: drop it on switch (no remap,
          // no refund). Corporate-lane unlocks + new-type past-decade baseline keep
          if (primaryType !== currentLane) {
            const startingYear = gameState?.startingYear ?? STARTING_YEAR;
            const currentYear =
              gameState?.currentYear ??
              startingYear + Math.floor((currentTurn - 1) / TURNS_PER_YEAR);
            const migration = migrateUnlockedTechOnPrimaryTypeSwitch(
              corporation.unlockedTechNodeIds,
              currentLane,
              primaryType,
              currentYear,
              corporation.techDecadeLane
            );
            updates.unlockedTechNodeIds = migration.unlockedTechNodeIds;
            if (migration.clearDecadeLaneIds.length > 0) {
              techUnset = { ...(techUnset ?? {}) };
              for (const decadeId of migration.clearDecadeLaneIds) {
                techUnset[`techDecadeLane.${decadeId}`] = "";
                techUnset[`techDecadeChosenTurn.${decadeId}`] = "";
              }
            }
            const mkt = Math.min(
              migration.strengthGrantReversal.marketingStrength,
              corporation.marketingStrength ?? 0
            );
            const logi = Math.min(
              migration.strengthGrantReversal.logisticsStrength,
              corporation.logisticsStrength ?? 0
            );
            if (mkt > 0 || logi > 0) {
              techInc = {};
              if (mkt > 0) techInc.marketingStrength = -mkt;
              if (logi > 0) techInc.logisticsStrength = -logi;
            }
          }
        }

        if (secondaryType !== undefined) {
          const effectivePrimary = primaryType ?? currentLane;
          if (secondaryType === effectivePrimary) {
            return errorResponse(400, "Secondary type cannot be the same as primary type");
          }
          updates.secondaryType = secondaryType;
        }

        // Set penalty start turn and cooldown
        updates.typeSwitchTurn = currentTurn;
        updates.typeSwitchCooldownUntilTurn =
          currentTurn + TYPE_SWITCH_PENALTY_TURNS + TYPE_SWITCH_COOLDOWN_TURNS;
      } else {
        // No actual type change — still allow setting same values without triggering penalty
        if (secondaryType !== undefined) {
          updates.secondaryType = secondaryType;
        }
        if (primaryType !== undefined) {
          applyPrimaryLane(primaryType);
        }
      }

      const updateDoc: Record<string, unknown> = { $set: updates };
      if (techUnset && Object.keys(techUnset).length > 0) updateDoc.$unset = techUnset;
      if (techInc && Object.keys(techInc).length > 0) updateDoc.$inc = techInc;

      if (directingParentId) {
        const saved = await writeParentBranding(
          db,
          auth.user,
          corporation._id,
          directingParentId,
          { headerImageUrl: corporation.headerImageUrl ?? null },
          { $set: updates }
        );
        if (!saved)
          return errorResponse(409, "The subsidiary or parent CEO changed. Refresh and try again.");
      } else {
        await corporationsCollection(db).updateOne({ _id: corporation._id }, updateDoc);
      }

      return NextResponse.json({ success: true });
    };

    const financeSettings = new Set([
      "marketingBudget",
      "logisticsBudget",
      "rdBudget",
      "escrowFundingPerTurn",
    ]);
    const changedSettings = Object.keys(parsed.data);
    if (changedSettings.length > 0 && changedSettings.every((key) => financeSettings.has(key))) {
      return await withCorporateOfficerOrCeo(
        db,
        corporation,
        auth.user,
        "finance",
        (db, corporation) => save(db, corporation, null)
      );
    }

    // Parent direction is limited to the banner; other settings remain CEO-only.
    const ceoCheck = requireCeo(corporation, auth.user);
    let directingParentId = null;
    if (ceoCheck) {
      if (
        Object.keys(parsed.data).some((key) => key !== "headerImageUrl") ||
        parsed.data.headerImageUrl === undefined
      )
        return ceoCheck;
      const authorization = await requireCeoOrDirectingParent(db, corporation, auth.user);
      if (!authorization.ok) return authorization.response;
      directingParentId = authorization.directingParentId;
    }

    return await save(db, corporation, directingParentId);
  } catch (error) {
    return handleRouteError(error);
  }
}
