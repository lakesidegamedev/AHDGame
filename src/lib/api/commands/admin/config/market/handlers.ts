import type { Db } from "mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createAdminLog } from "@/lib/adminLog";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { getCurrentTurn } from "@/lib/currentTurn";
import {
  economicInterventionPlanSchema,
  validateInterventionActivation,
  type EconomicInterventionPlan,
} from "@/lib/economy/interventionGovernance";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { withSessionDb } from "@/lib/db/sessionDb";

// The economy runs at the plants tier only; a request naming any other tier is
// refused rather than ignored, so a stale client cannot believe it changed it.
export const marketSettingsSchema = z.object({
  mode: z.literal("plants").optional(),
  // Launch-safety governor (optional): bound + fade-in for the clearing/throughput
  // legs. Tunable live so the flip can be tightened/loosened without a deploy.
  governorCap: z.number().min(0).max(1).optional(),
  governorRampTurns: z.number().int().min(1).max(10_000).optional(),
  // Scarcity price drift (optional): persistent-imbalance price integrator.
  // Flippable live; off resets all multipliers to 1 within one turn.
  scarcityDriftEnabled: z.boolean().optional(),
  stockCoverCapEnabled: z.boolean().optional(),
  // Brand loyalty (Package A). `brandLoyaltyEnabled` turns on per-turn accrual
  // (shadow-safe on its own); `brandLoyaltySliceEnabled` additionally applies
  // the loyal-slice pre-pass in clearing — the A1→A2 gate.
  brandLoyaltyEnabled: z.boolean().optional(),
  brandLoyaltySliceEnabled: z.boolean().optional(),
  // Output quality (four pillars). Computes per-sector quality + corp
  // averageQuality + per-commodity quality propagation. Display-safe.
  sectorQualityEnabled: z.boolean().optional(),
  // Package B: quality → premium pricing coupling (requires sectorQualityEnabled).
  qualityPremiumPricingEnabled: z.boolean().optional(),
  productLinesV2Enabled: z.boolean().optional(),
  retailV2Enabled: z.boolean().optional(),
  mediaOperatingModelsEnabled: z.boolean().optional(),
  mediaProductSlatesEnabled: z.boolean().optional(),
  supplyAgreementsEnabled: z.boolean().optional(),
  shortageResponsiveSourcingEnabled: z.boolean().optional(),
  intervention: economicInterventionPlanSchema.optional(),
  indexFundBondLiquidityEnabled: z.boolean().optional(),
  bondLiquidityIntervention: economicInterventionPlanSchema.optional(),
  // #1001 dark gates: validation-known so invalid values 400, but sandbox-only
  // (see PATCH: true is rejected, only explicit false persists).
  sovereignIssuanceConsolidationEnabled: z.boolean().optional(),
  domesticSovereignBondCoverageEnabled: z.boolean().optional(),
  equityLiquidityFacilityEnabled: z.boolean().optional(),
  equityLiquidityIntervention: economicInterventionPlanSchema.optional(),
  nppMarketCoverageEnabled: z.boolean().optional(),
  marketCoverageIntervention: economicInterventionPlanSchema.optional(),
  nppFragileMarketSupplyEnabled: z.boolean().optional(),
  fragileMarketSupplyIntervention: economicInterventionPlanSchema.optional(),
  demographicsDemandEnabled: z.boolean().optional(),
  nppCorpsAttackable: z.boolean().optional(),
  // Structural extraction-shortage stabilizer (audit t873): lifts per-resource
  // extraction supply via EXTRACTION_OUTPUT_SCALE to neutralize the chronic
  // extractable shortage (manufacturing revenue structurally out-masses
  // extraction revenue in the S/D ratio). Calibration stabilizer, not the
  // durable fix — see src/lib/constants/commodities.ts.
  extractionOutputScaleEnabled: z.boolean().optional(),
  // Opt-in 24-turn extraction intensity rebalance, headroom uplift, and geology-scaled prospecting.
  extractionRebalanceEnabled: z.boolean().optional(),
  // Opt-in 24-turn live BOM build pricing ramp.
  capexLiveBomEnabled: z.boolean().optional(),
  // Opt-in material-gated capex (frozen physical BOM, escrow buffer, cleared delivery).
  materialCapexEnabled: z.boolean().optional(),
  // Command-economy regime (P0 / command-lite). Default off; stamps audit
  // fields when toggled. Tolerance lever is 0 (full repression) → 1 (tolerated).
  commandEconomyEnabled: z.boolean().optional(),
  /** US FOMC committee meetings. Off lets the Federal Chair set the rate directly. */
  fomcEnabled: z.boolean().optional(),
  /** Media regulation defaults off; mirrored into gameState for zero-read law gates. */
  mediaRegulationEnabled: z.boolean().optional(),
  /** Conserved bond market pool scaling from same-currency external deposits. */
  bondPoolDepositAllocationEnabled: z.boolean().optional(),
  commandEconomySecondEconomyTolerance: z.number().min(0).max(1).optional(),
});

// GET /api/admin/config/market — Market feature flags
// Auth: requireAdmin
// Errors: 403
export async function readMarketSettings() {
  const db = await getDb();
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        commodityScarcityDriftEnabled: 1,
        stockCoverCapEnabled: 1,
        brandLoyaltyEnabled: 1,
        brandLoyaltySliceEnabled: 1,
        sectorQualityEnabled: 1,
        qualityPremiumPricingEnabled: 1,
        productLinesV2Enabled: 1,
        retailV2Enabled: 1,
        mediaOperatingModelsEnabled: 1,
        mediaProductSlatesEnabled: 1,
        supplyAgreementsEnabled: 1,
        shortageResponsiveSourcingEnabled: 1,
        sovereignIssuanceConsolidationEnabled: 1,
        domesticSovereignBondCoverageEnabled: 1,
        indexFundBondLiquidityEnabled: 1,
        equityLiquidityFacilityEnabled: 1,
        nppMarketCoverageEnabled: 1,
        nppFragileMarketSupplyEnabled: 1,
        extractionOutputScaleEnabled: 1,
        producerExtractionRebalanceStage: 1,
        producerExtractionRebalanceStartTurn: 1,
        capexLiveBomStage: 1,
        capexLiveBomStartTurn: 1,
        materialCapexStage: 1,
        materialCapexStartTurn: 1,
        commandEconomyEnabled: 1,
        fomcEnabled: 1,
        mediaRegulationEnabled: 1,
        bondPoolDepositAllocationEnabled: 1,
        commandEconomySecondEconomyTolerance: 1,
      },
    }
  );

  return NextResponse.json({
    scarcityDriftEnabled: config?.commodityScarcityDriftEnabled === true,
    stockCoverCapEnabled: config?.stockCoverCapEnabled === true,
    brandLoyaltyEnabled: config?.brandLoyaltyEnabled === true,
    brandLoyaltySliceEnabled: config?.brandLoyaltySliceEnabled === true,
    sectorQualityEnabled: config?.sectorQualityEnabled === true,
    qualityPremiumPricingEnabled: config?.qualityPremiumPricingEnabled === true,
    productLinesV2Enabled: config?.productLinesV2Enabled === true,
    retailV2Enabled: config?.retailV2Enabled === true,
    mediaOperatingModelsEnabled: config?.mediaOperatingModelsEnabled === true,
    mediaProductSlatesEnabled: config?.mediaProductSlatesEnabled === true,
    supplyAgreementsEnabled: config?.supplyAgreementsEnabled === true,
    shortageResponsiveSourcingEnabled: config?.shortageResponsiveSourcingEnabled === true,
    sovereignIssuanceConsolidationEnabled: config?.sovereignIssuanceConsolidationEnabled === true,
    domesticSovereignBondCoverageEnabled: config?.domesticSovereignBondCoverageEnabled === true,
    indexFundBondLiquidityEnabled: config?.indexFundBondLiquidityEnabled === true,
    equityLiquidityFacilityEnabled: config?.equityLiquidityFacilityEnabled === true,
    nppMarketCoverageEnabled: config?.nppMarketCoverageEnabled === true,
    nppFragileMarketSupplyEnabled: config?.nppFragileMarketSupplyEnabled === true,
    extractionOutputScaleEnabled: config?.extractionOutputScaleEnabled === true,
    extractionRebalanceEnabled: (config?.producerExtractionRebalanceStage ?? 0) >= 1,
    extractionRebalanceStartTurn:
      typeof config?.producerExtractionRebalanceStartTurn === "number"
        ? config.producerExtractionRebalanceStartTurn
        : null,
    capexLiveBomEnabled: (config?.capexLiveBomStage ?? 0) >= 1,
    capexLiveBomStartTurn:
      typeof config?.capexLiveBomStartTurn === "number" ? config.capexLiveBomStartTurn : null,
    materialCapexEnabled: (config?.materialCapexStage ?? 0) >= 1,
    materialCapexStartTurn:
      typeof config?.materialCapexStartTurn === "number" ? config.materialCapexStartTurn : null,
    commandEconomyEnabled: config?.commandEconomyEnabled === true,
    fomcEnabled: config?.fomcEnabled !== false,
    mediaRegulationEnabled: config?.mediaRegulationEnabled === true,
    bondPoolDepositAllocationEnabled: config?.bondPoolDepositAllocationEnabled === true,
    commandEconomySecondEconomyTolerance:
      typeof config?.commandEconomySecondEconomyTolerance === "number"
        ? config.commandEconomySecondEconomyTolerance
        : 0.3,
  });
}

export const GET = withAdminRoute(async () => readMarketSettings());

// PATCH /api/admin/config/market — Set market feature flags
// Auth: requireAdmin
// Errors: 400, 403
export async function PATCH(request: Request) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    return await changeMarketSettings(request, auth.admin.username);
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/admin/config/market" });
  }
}

export async function changeMarketSettings(request: Request, operator: string) {
  try {
    const parsed = await parseJsonBody(request, marketSettingsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const {
      governorCap,
      governorRampTurns,
      scarcityDriftEnabled,
      stockCoverCapEnabled,
      brandLoyaltyEnabled,
      brandLoyaltySliceEnabled,
      sectorQualityEnabled,
      qualityPremiumPricingEnabled,
      productLinesV2Enabled,
      retailV2Enabled,
      mediaOperatingModelsEnabled,
      mediaProductSlatesEnabled,
      supplyAgreementsEnabled,
      shortageResponsiveSourcingEnabled,
      intervention,
      sovereignIssuanceConsolidationEnabled,
      domesticSovereignBondCoverageEnabled,
      indexFundBondLiquidityEnabled,
      bondLiquidityIntervention,
      equityLiquidityFacilityEnabled,
      equityLiquidityIntervention,
      nppMarketCoverageEnabled,
      marketCoverageIntervention,
      nppFragileMarketSupplyEnabled,
      fragileMarketSupplyIntervention,
      demographicsDemandEnabled,
      nppCorpsAttackable,
      extractionOutputScaleEnabled,
      extractionRebalanceEnabled,
      capexLiveBomEnabled,
      materialCapexEnabled,
      commandEconomyEnabled,
      fomcEnabled,
      commandEconomySecondEconomyTolerance,
      mediaRegulationEnabled,
      bondPoolDepositAllocationEnabled,
    } = parsed.data as {
      governorCap?: number;
      governorRampTurns?: number;
      scarcityDriftEnabled?: boolean;
      stockCoverCapEnabled?: boolean;
      brandLoyaltyEnabled?: boolean;
      brandLoyaltySliceEnabled?: boolean;
      sectorQualityEnabled?: boolean;
      qualityPremiumPricingEnabled?: boolean;
      productLinesV2Enabled?: boolean;
      retailV2Enabled?: boolean;
      mediaOperatingModelsEnabled?: boolean;
      mediaProductSlatesEnabled?: boolean;
      supplyAgreementsEnabled?: boolean;
      shortageResponsiveSourcingEnabled?: boolean;
      intervention?: EconomicInterventionPlan;
      sovereignIssuanceConsolidationEnabled?: boolean;
      domesticSovereignBondCoverageEnabled?: boolean;
      indexFundBondLiquidityEnabled?: boolean;
      bondLiquidityIntervention?: EconomicInterventionPlan;
      equityLiquidityFacilityEnabled?: boolean;
      equityLiquidityIntervention?: EconomicInterventionPlan;
      nppMarketCoverageEnabled?: boolean;
      marketCoverageIntervention?: EconomicInterventionPlan;
      nppFragileMarketSupplyEnabled?: boolean;
      fragileMarketSupplyIntervention?: EconomicInterventionPlan;
      demographicsDemandEnabled?: boolean;
      nppCorpsAttackable?: boolean;
      extractionOutputScaleEnabled?: boolean;
      extractionRebalanceEnabled?: boolean;
      capexLiveBomEnabled?: boolean;
      materialCapexEnabled?: boolean;
      commandEconomyEnabled?: boolean;
      fomcEnabled?: boolean;
      commandEconomySecondEconomyTolerance?: number;
      mediaRegulationEnabled?: boolean;
      bondPoolDepositAllocationEnabled?: boolean;
    };

    const db = await getDb();
    const gameConfig = gameConfigCollection(db);
    const existingConfig = await gameConfig.findOne(
      { _id: "default" },
      {
        projection: {
          mediaRegulationEnabled: 1,
          commandEconomyEnabled: 1,
          mediaOperatingModelsEnabled: 1,
          mediaProductSlatesEnabled: 1,
          brandLoyaltyEnabled: 1,
          brandLoyaltySliceEnabled: 1,
          qualityPremiumPricingEnabled: 1,
          producerExtractionRebalanceStage: 1,
          producerExtractionRebalanceStartTurn: 1,
          capexLiveBomStage: 1,
          capexLiveBomStartTurn: 1,
          materialCapexStage: 1,
          materialCapexStartTurn: 1,
        },
      }
    );
    const effectiveMediaModelsEnabled =
      mediaOperatingModelsEnabled ?? existingConfig?.mediaOperatingModelsEnabled === true;
    const effectiveMediaProductSlatesEnabled =
      mediaProductSlatesEnabled ?? existingConfig?.mediaProductSlatesEnabled === true;
    if (effectiveMediaProductSlatesEnabled && !effectiveMediaModelsEnabled) {
      return errorResponse(400, "Media product slates require media operating models.");
    }
    if (
      (effectiveMediaProductSlatesEnabled &&
        !(brandLoyaltyEnabled ?? existingConfig?.brandLoyaltyEnabled)) ||
      (effectiveMediaProductSlatesEnabled &&
        !(brandLoyaltySliceEnabled ?? existingConfig?.brandLoyaltySliceEnabled)) ||
      (effectiveMediaProductSlatesEnabled &&
        !(qualityPremiumPricingEnabled ?? existingConfig?.qualityPremiumPricingEnabled))
    ) {
      return errorResponse(
        400,
        "Media product slates require brand loyalty, loyalty clearing, and quality pricing."
      );
    }
    const effectiveMediaRegulationEnabled =
      mediaRegulationEnabled ?? existingConfig?.mediaRegulationEnabled === true;
    // Read before the write so activation plans are validated against the turn the
    // world was on when the operator acted.
    const currentTurn = await getCurrentTurn(db);
    if (shortageResponsiveSourcingEnabled === true) {
      if (!intervention) {
        return errorResponse(
          400,
          "An economic intervention plan is required to enable shortage sourcing."
        );
      }
      const activationError = validateInterventionActivation(intervention, currentTurn);
      if (activationError) {
        return errorResponse(400, activationError);
      }
    }
    // Sandbox-only until worldsim comparison and stress report land; enabling on the live world is refused here. Explicit false or absent persists normally.
    if (
      sovereignIssuanceConsolidationEnabled === true ||
      domesticSovereignBondCoverageEnabled === true
    ) {
      return errorResponse(
        400,
        "Sovereign issuance consolidation and domestic sovereign-bond coverage " +
          "are sandbox-only until #1001 worldsim evidence lands: queue a worldsim " +
          "comparison instead of enabling them on the live world."
      );
    }
    if (indexFundBondLiquidityEnabled === true) {
      if (!bondLiquidityIntervention) {
        return errorResponse(
          400,
          "An economic intervention plan is required to enable bond liquidity."
        );
      }
      const activationError = validateInterventionActivation(
        bondLiquidityIntervention,
        currentTurn
      );
      if (activationError) {
        return errorResponse(400, activationError);
      }
    }
    if (equityLiquidityFacilityEnabled === true) {
      if (!equityLiquidityIntervention) {
        return errorResponse(
          400,
          "An economic intervention plan is required to enable equity liquidity."
        );
      }
      const activationError = validateInterventionActivation(
        equityLiquidityIntervention,
        currentTurn
      );
      if (activationError) {
        return errorResponse(400, activationError);
      }
    }
    if (nppMarketCoverageEnabled === true) {
      if (!marketCoverageIntervention) {
        return errorResponse(
          400,
          "An economic intervention plan is required to enable market coverage."
        );
      }
      const activationError = validateInterventionActivation(
        marketCoverageIntervention,
        currentTurn
      );
      if (activationError) {
        return errorResponse(400, activationError);
      }
    }
    if (nppFragileMarketSupplyEnabled === true) {
      if (!fragileMarketSupplyIntervention) {
        return errorResponse(
          400,
          "An economic intervention plan is required to enable fragile-market supply."
        );
      }
      const activationError = validateInterventionActivation(
        fragileMarketSupplyIntervention,
        currentTurn
      );
      if (activationError) {
        return errorResponse(400, activationError);
      }
    }

    const governorSet: Partial<GameConfig> = {};
    const governorUnset: Record<string, ""> = {};
    if (typeof governorCap === "number") governorSet.marketGovernorCap = governorCap;
    if (typeof governorRampTurns === "number")
      governorSet.marketGovernorRampTurns = governorRampTurns;
    if (typeof scarcityDriftEnabled === "boolean")
      governorSet.commodityScarcityDriftEnabled = scarcityDriftEnabled;
    if (typeof stockCoverCapEnabled === "boolean")
      governorSet.stockCoverCapEnabled = stockCoverCapEnabled;
    if (typeof brandLoyaltyEnabled === "boolean")
      governorSet.brandLoyaltyEnabled = brandLoyaltyEnabled;
    if (typeof brandLoyaltySliceEnabled === "boolean")
      governorSet.brandLoyaltySliceEnabled = brandLoyaltySliceEnabled;
    if (typeof sectorQualityEnabled === "boolean")
      governorSet.sectorQualityEnabled = sectorQualityEnabled;
    if (typeof qualityPremiumPricingEnabled === "boolean")
      governorSet.qualityPremiumPricingEnabled = qualityPremiumPricingEnabled;
    if (typeof productLinesV2Enabled === "boolean")
      governorSet.productLinesV2Enabled = productLinesV2Enabled;
    if (typeof retailV2Enabled === "boolean") governorSet.retailV2Enabled = retailV2Enabled;
    if (typeof mediaOperatingModelsEnabled === "boolean")
      governorSet.mediaOperatingModelsEnabled = mediaOperatingModelsEnabled;
    if (typeof mediaProductSlatesEnabled === "boolean")
      governorSet.mediaProductSlatesEnabled = mediaProductSlatesEnabled;
    if (typeof supplyAgreementsEnabled === "boolean")
      governorSet.supplyAgreementsEnabled = supplyAgreementsEnabled;
    if (typeof shortageResponsiveSourcingEnabled === "boolean") {
      governorSet.shortageResponsiveSourcingEnabled = shortageResponsiveSourcingEnabled;
      if (shortageResponsiveSourcingEnabled && intervention) {
        governorSet.shortageResponsiveSourcingIntervention = intervention;
      }
    }
    if (typeof sovereignIssuanceConsolidationEnabled === "boolean")
      governorSet.sovereignIssuanceConsolidationEnabled = sovereignIssuanceConsolidationEnabled;
    if (typeof domesticSovereignBondCoverageEnabled === "boolean")
      governorSet.domesticSovereignBondCoverageEnabled = domesticSovereignBondCoverageEnabled;
    if (typeof indexFundBondLiquidityEnabled === "boolean") {
      governorSet.indexFundBondLiquidityEnabled = indexFundBondLiquidityEnabled;
      if (indexFundBondLiquidityEnabled && bondLiquidityIntervention) {
        governorSet.indexFundBondLiquidityIntervention = bondLiquidityIntervention;
      }
    }
    if (typeof equityLiquidityFacilityEnabled === "boolean") {
      governorSet.equityLiquidityFacilityEnabled = equityLiquidityFacilityEnabled;
      if (equityLiquidityFacilityEnabled && equityLiquidityIntervention) {
        governorSet.equityLiquidityFacilityIntervention = equityLiquidityIntervention;
      }
    }
    if (typeof nppMarketCoverageEnabled === "boolean") {
      governorSet.nppMarketCoverageEnabled = nppMarketCoverageEnabled;
      if (nppMarketCoverageEnabled && marketCoverageIntervention) {
        governorSet.nppMarketCoverageIntervention = marketCoverageIntervention;
      }
    }
    if (typeof nppFragileMarketSupplyEnabled === "boolean") {
      governorSet.nppFragileMarketSupplyEnabled = nppFragileMarketSupplyEnabled;
      if (nppFragileMarketSupplyEnabled && fragileMarketSupplyIntervention) {
        governorSet.nppFragileMarketSupplyIntervention = fragileMarketSupplyIntervention;
      }
    }
    if (typeof demographicsDemandEnabled === "boolean")
      governorSet.demographicsDemandEnabled = demographicsDemandEnabled;
    if (typeof nppCorpsAttackable === "boolean")
      governorSet.nppCorpsAttackable = nppCorpsAttackable;
    if (typeof extractionOutputScaleEnabled === "boolean")
      governorSet.extractionOutputScaleEnabled = extractionOutputScaleEnabled;
    if (typeof extractionRebalanceEnabled === "boolean") {
      if (extractionRebalanceEnabled) {
        governorSet.producerExtractionRebalanceStage = 1;
        if (
          !((existingConfig?.producerExtractionRebalanceStage ?? 0) >= 1) ||
          typeof existingConfig?.producerExtractionRebalanceStartTurn !== "number"
        ) {
          governorSet.producerExtractionRebalanceStartTurn = currentTurn + 1;
        }
      } else {
        governorSet.producerExtractionRebalanceStage = 0;
        governorUnset.producerExtractionRebalanceStartTurn = "";
      }
    }
    if (typeof capexLiveBomEnabled === "boolean") {
      if (capexLiveBomEnabled) {
        governorSet.capexLiveBomStage = 1;
        if (
          !((existingConfig?.capexLiveBomStage ?? 0) >= 1) ||
          typeof existingConfig?.capexLiveBomStartTurn !== "number"
        ) {
          governorSet.capexLiveBomStartTurn = currentTurn + 1;
        }
      } else {
        governorSet.capexLiveBomStage = 0;
        governorUnset.capexLiveBomStartTurn = "";
      }
    }
    if (typeof materialCapexEnabled === "boolean") {
      if (materialCapexEnabled) {
        governorSet.materialCapexStage = 1;
        if (
          !((existingConfig?.materialCapexStage ?? 0) >= 1) ||
          typeof existingConfig?.materialCapexStartTurn !== "number"
        ) {
          governorSet.materialCapexStartTurn = currentTurn + 1;
        }
      } else {
        governorSet.materialCapexStage = 0;
        governorUnset.materialCapexStartTurn = "";
      }
    }
    if (typeof fomcEnabled === "boolean") governorSet.fomcEnabled = fomcEnabled;
    if (typeof commandEconomyEnabled === "boolean") {
      governorSet.commandEconomyEnabled = commandEconomyEnabled;
      governorSet.commandEconomyEnabledBy = operator;
      governorSet.commandEconomyEnabledAt = new Date().toISOString();
    }
    if (typeof commandEconomySecondEconomyTolerance === "number")
      governorSet.commandEconomySecondEconomyTolerance = commandEconomySecondEconomyTolerance;
    if (typeof mediaRegulationEnabled === "boolean")
      governorSet.mediaRegulationEnabled = mediaRegulationEnabled;
    if (typeof bondPoolDepositAllocationEnabled === "boolean") {
      governorSet.bondPoolDepositAllocationEnabled = bondPoolDepositAllocationEnabled;
      governorSet.bondPoolDepositAllocationEnabledBy = operator;
      governorSet.bondPoolDepositAllocationEnabledAt = new Date().toISOString();
    }

    const gameState = gameStateCollection(db);
    const snapshot = (enabled: boolean) => ({
      enabled,
      marketSystemMode: "plants" as const,
      commandEconomyEnabled:
        commandEconomyEnabled ?? existingConfig?.commandEconomyEnabled === true,
    });
    const writeConfig = async (targetDb: Db) => {
      const guard: Record<string, unknown> = { _id: "default" };
      if (effectiveMediaProductSlatesEnabled) {
        if (mediaOperatingModelsEnabled !== true) guard.mediaOperatingModelsEnabled = true;
        if (brandLoyaltyEnabled !== true) guard.brandLoyaltyEnabled = true;
        if (brandLoyaltySliceEnabled !== true) guard.brandLoyaltySliceEnabled = true;
        if (qualityPremiumPricingEnabled !== true) guard.qualityPremiumPricingEnabled = true;
      }
      const updateDoc: Record<string, unknown> = {
        $set: {
          ...governorSet,
        },
      };
      if (Object.keys(governorUnset).length > 0) {
        updateDoc.$unset = governorUnset;
      }
      const result = await gameConfigCollection(targetDb).updateOne(guard, updateDoc, {
        upsert: !effectiveMediaProductSlatesEnabled,
      });
      if (
        fomcEnabled === false &&
        (!effectiveMediaProductSlatesEnabled || result.matchedCount === 1)
      ) {
        await centralBanksCollection(targetDb).updateOne(
          { _id: "US" },
          { $set: { activeFomcMeeting: null, updatedAt: new Date() } }
        );
      }
      return result;
    };
    const configUpdate = () =>
      fomcEnabled === false ? withSessionDb(db, writeConfig) : writeConfig(db);
    const snapshotUpdate = (enabled: boolean) =>
      gameState.updateOne(
        { _id: "current" },
        { $set: { mediaRegulationSnapshot: snapshot(enabled) } }
      );

    if (typeof mediaRegulationEnabled === "boolean") {
      try {
        // Keep public law gates fail-off while the authoritative turn config
        // and its zero-read route snapshot are synchronized.
        await snapshotUpdate(false);
        const configResult = await configUpdate();
        if (effectiveMediaProductSlatesEnabled && configResult.matchedCount !== 1) {
          await snapshotUpdate(false);
          return errorResponse(
            409,
            "Media product prerequisites changed. Refresh and enable the required gates first."
          );
        }
        await snapshotUpdate(effectiveMediaRegulationEnabled);
      } catch (error) {
        // A partial mirror must never leave regulation half-enabled. Require
        // a fresh synchronized admin activation after any write failure.
        await Promise.allSettled([
          gameConfig.updateOne(
            { _id: "default" },
            { $set: { mediaRegulationEnabled: false } },
            { upsert: true }
          ),
          snapshotUpdate(false),
        ]);
        throw error;
      }
    } else {
      const configResult = await configUpdate();
      if (effectiveMediaProductSlatesEnabled && configResult.matchedCount !== 1) {
        return errorResponse(
          409,
          "Media product prerequisites changed. Refresh and enable the required gates first."
        );
      }
      await snapshotUpdate(effectiveMediaRegulationEnabled);
    }

    await createAdminLog({
      category: "system",
      action: "market_system_set",
      username: operator,
      adminUsername: operator,
      details: `Market configuration updated at turn ${currentTurn}.`,
    });

    return NextResponse.json({
      success: true,
      mediaRegulationEnabled: effectiveMediaRegulationEnabled,
    });
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/admin/config/market" });
  }
}
