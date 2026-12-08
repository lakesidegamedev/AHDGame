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
import { getGameState } from "@/lib/gameState";
import { evaluateCeoSalaryVote, openCeoSalaryVote } from "@/lib/corporations/ceoSalaryVote";
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
import { buildSectorCurrencyRestatement } from "@/lib/corporations/queries/corporationDetail/currencyRestatement";
import { computeRevenueRealizationRatio } from "@/lib/corporations/queries/corporationDetail/realizationRatio";
import { sectorDailyRevenueBasis } from "@/lib/corporations/dailyRevenueBasis";
import {
  TYPE_SWITCH_COOLDOWN_TURNS,
  TYPE_SWITCH_PENALTY_TURNS,
  CEO_SALARY_MAX_REVENUE_MULTIPLE,
  CORP_OVERHEAD_MAX_REVENUE_MULTIPLE,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { migrateUnlockedTechOnPrimaryTypeSwitch } from "@/lib/corporations/techTree/migrateUnlocksOnTypeSwitch";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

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

    if (
      corporation.imfBailoutActive &&
      parsed.data.ceoSalary !== undefined &&
      parsed.data.ceoSalary > 0
    ) {
      return errorResponse(400, "CEO salary is suspended while IMF restructuring is active.");
    }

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
    const updates: Record<string, unknown> = { updatedAt: new Date() };

    // Enforce 150% overhead cap: combined marketing + logistics + R&D + CEO salary ≤ 1.5× daily revenue.
    // Checked whenever at least one budget field is being set. The cap is $0 for a
    // corp with no gross revenue, so a zero-revenue shell cannot commit positive
    // overhead budgets. A save that does not raise total overhead above what is
    // already stored is still allowed, so a corp that lost revenue can lower or
    // clear its budgets.
    const hasBudgetUpdate =
      marketingBudget !== undefined ||
      logisticsBudget !== undefined ||
      rdBudget !== undefined ||
      ceoSalary !== undefined;
    if (hasBudgetUpdate) {
      const [sectors, fxByCurrency] = await Promise.all([
        corporateSectorsCollection(db)
          .find(
            { corporationId: corporation._id },
            {
              projection: {
                countryId: 1,
                revenue: 1,
                realizedRevenue: 1,
                freightBillingCredit: 1,
                productionPolicyLevel: 1,
              },
            }
          )
          .toArray(),
        loadValuationFxRates(db),
      ]);
      const restatement = buildSectorCurrencyRestatement(corporation, fxByCurrency);
      const revenueRealizationRatio = await computeRevenueRealizationRatio(
        db,
        corporation,
        sectors,
        restatement.toCorpCurrency
      );
      const totalDailyRevenue = sectors.reduce(
        (sum, sector) =>
          sum +
          sectorDailyRevenueBasis(sector, revenueRealizationRatio, restatement.toCorpCurrency)
            .financialRevenueLocal,
        0
      );
      // buildFinancials rounds the same summed basis before the CEO panel uses
      // it, so keep the server boundary identical at fractional currency values.
      const revenueForBudgetCap = Number.isFinite(totalDailyRevenue)
        ? Math.max(0, Math.round(totalDailyRevenue))
        : 0;
      // CEO salary cannot exceed 1.25x daily gross revenue, even at zero
      // revenue (blocks bond-mint to salary drain). Gross revenue excludes
      // bond proceeds and bond coupon income.
      if (ceoSalary !== undefined) {
        const maxCeoSalary = revenueForBudgetCap * CEO_SALARY_MAX_REVENUE_MULTIPLE;
        if (ceoSalary > maxCeoSalary) {
          return errorResponse(
            400,
            `CEO salary cannot exceed 1.25× daily gross revenue ($${Math.round(maxCeoSalary).toLocaleString()}/day). Increase revenue first.`
          );
        }
      }
      const effectiveMarketing = marketingBudget ?? corporation.marketingBudget ?? 0;
      const effectiveLogistics = logisticsBudget ?? corporation.logisticsBudget ?? 0;
      const effectiveRd = rdBudget ?? corporation.rdBudget ?? 0;
      const effectiveSalary = ceoSalary ?? corporation.ceoSalary ?? 0;
      const combined = effectiveMarketing + effectiveLogistics + effectiveRd + effectiveSalary;
      const storedCombined =
        (corporation.marketingBudget ?? 0) +
        (corporation.logisticsBudget ?? 0) +
        (corporation.rdBudget ?? 0) +
        (corporation.ceoSalary ?? 0);
      const overheadCeiling = revenueForBudgetCap * CORP_OVERHEAD_MAX_REVENUE_MULTIPLE;
      if (combined > overheadCeiling && combined > storedCombined) {
        return errorResponse(
          400,
          `Combined operating budgets cannot exceed 150% of daily gross revenue ` +
            `($${Math.round(overheadCeiling).toLocaleString()}/day).` +
            (revenueForBudgetCap <= 0
              ? ` A corporation with no gross revenue cannot set positive operating budgets.`
              : ``)
        );
      }
    }

    if (marketingBudget !== undefined) {
      updates.marketingBudget = marketingBudget;
    }
    if (logisticsBudget !== undefined) {
      updates.logisticsBudget = logisticsBudget;
    }
    if (rdBudget !== undefined) {
      updates.rdBudget = rdBudget;
    }
    // A player CEO raising their own pay past the net-income share needs the
    // shareholders (gameConfig.ceoSalaryVoteNetIncomeShare). Everything else in
    // this save still applies; the salary stays where it is until the vote passes.
    let ceoSalaryNotice: string | undefined;
    if (ceoSalary !== undefined) {
      const gate = await evaluateCeoSalaryVote(db, corporation, ceoSalary);
      if (!gate.required) {
        updates.ceoSalary = ceoSalary;
      } else {
        const gameState = await getGameState();
        const opened = await openCeoSalaryVote({
          db,
          corporation,
          newSalary: ceoSalary,
          currentTurn: gameState?.currentTurn ?? 0,
        });
        const why = gate.noPositiveNetIncome
          ? "The company has no positive net income, so any pay rise needs a shareholder vote."
          : `This raise is above ${Math.round(gate.freeCeilingLocal).toLocaleString("en-US")} a day, the share of net income a CEO can award themselves, so it needs a shareholder vote.`;
        ceoSalaryNotice = opened.ok
          ? `Other changes saved. ${why} The vote is open and your salary stays the same until it passes.`
          : `Other changes saved. ${why} The vote could not be opened: ${opened.error}`;
      }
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
      const gameState = await getGameState();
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
            gameState?.currentYear ?? startingYear + Math.floor((currentTurn - 1) / TURNS_PER_YEAR);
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

    return NextResponse.json({
      success: true,
      ...(ceoSalaryNotice ? { notice: ceoSalaryNotice } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
