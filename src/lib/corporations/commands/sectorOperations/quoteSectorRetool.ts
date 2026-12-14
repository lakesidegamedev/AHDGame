import { retoolQuote } from "@/lib/corporations/rules/retoolQuote";
import {
  SECTOR_STRATEGIES,
  STRATEGY_RETOOL_COST_FRACTION,
  getMediaOperatingModelStrategies,
} from "@/lib/constants/sectorStrategies";
import {
  getMediaOperatingModel,
  type MediaOperatingModelSector,
} from "@/lib/mediaOperatingModels/catalog";
import {
  getCorpFxRate,
  getSectorHostFxRate,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { SECTOR_FX_SPREAD } from "@/lib/constants/currencies";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { isExtractionStrategyZeroYield } from "@/lib/corporations/extractionStrategyAvailability";
import { shortageRetoolDecision } from "@/lib/corporations/shortageRetool";
import type { CommodityType } from "@/lib/constants/commodities";
import { getStrategyAvailability } from "@/lib/constants/techTree/strategyAvailability";
import { sunsetRetoolCostMultiplier } from "@/lib/constants/techTree/sunset";
import {
  loadPrerequisiteLaneResearch,
  loadSectorFrontierResearch,
} from "@/lib/corporations/techTree/frontierResearch";
import { loadStrategyDiffusionWorld } from "@/lib/corporations/techTree/diffusion";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { freeTransitionConversion } from "@/lib/market/producerMarket/transitionRules";
import { methodAdoptionSurchargeFraction } from "@/lib/corporations/rules/methodAdoption";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";

const STRATEGY_LOCK_MESSAGE: Record<
  "era" | "tech" | "research" | "prerequisite" | "sunset" | "diffusion",
  string
> = {
  era: "This production method is not available in this era yet.",
  tech: "Unlock this production method in the Tech tree first.",
  research:
    "This production method needs more research across its sector before anyone can build it.",
  prerequisite:
    "This production method depends on research in other sectors that has not happened yet.",
  sunset: "This production method has been retired and is closed to new sites.",
  diffusion: "This production method has not reached this country yet.",
};

function refuse(status: number, error: string) {
  return { ok: false as const, status, error };
}

export async function quoteSectorRetool(
  db: Db,
  corporation: Corporation,
  sector: CorporateSector,
  strategyId: string
) {
  // Validate strategy exists for this sector type
  const sectorType = sector.sectorType;
  const strategies = SECTOR_STRATEGIES[sectorType];
  if (!strategies) {
    return refuse(400, "No strategies available for this sector type");
  }

  const operatingModel = getMediaOperatingModel(strategyId);
  let operatingModelsEnabled = false;
  if (operatingModel) {
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { mediaOperatingModelsEnabled: 1 } }
    );
    operatingModelsEnabled = config?.mediaOperatingModelsEnabled === true;
    if (!operatingModelsEnabled) {
      return refuse(404, "Media operating models are not available.");
    }
    if (!operatingModel.sectorTypes.includes(sectorType as MediaOperatingModelSector)) {
      return refuse(400, "Invalid model for this sector type.");
    }
  }

  const targetStrategy =
    strategies.find((s) => s.id === strategyId) ??
    (operatingModelsEnabled
      ? getMediaOperatingModelStrategies(sectorType).find((s) => s.id === strategyId)
      : undefined);
  if (!targetStrategy) {
    return refuse(400, "Invalid strategy for this sector type");
  }

  // Check not already on this strategy
  const currentStrategyId = sector.strategyId ?? "standard";
  if (currentStrategyId === strategyId && !sector.transitionFromStrategyId) {
    return refuse(400, "Already using this strategy");
  }

  // Check not currently transitioning
  if (sector.transitionFromStrategyId) {
    return refuse(400, "Already transitioning to a new strategy. Wait for completion.");
  }

  // Get current turn
  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;

  const funded =
    gameState?.producerOpening != null &&
    gameState.producerOpening.worldEpoch === gameState.worldEpochId;
  const freeConversion = freeTransitionConversion(
    sector,
    currentTurn + 1,
    funded ? gameState!.producerOpening!.turn + 1 : undefined
  );

  // Tech-tree production-method gate: modern methods are locked until the
  // world reaches their era and/or the corp unlocks them in the tech tree.
  const techTreesEnabled = true;
  const currentYear =
    gameState?.currentYear ??
    STARTING_YEAR + Math.floor((Math.max(1, currentTurn) - 1) / TURNS_PER_YEAR);
  if (operatingModel && currentYear < operatingModel.availableFromYear) {
    return refuse(400, "This business model is not available in this era yet.");
  }
  // Breakthrough methods also need the sector's world research total.
  const [sectorResearch, laneResearch, diffusion] = await Promise.all([
    techTreesEnabled && targetStrategy.researchThreshold != null
      ? loadSectorFrontierResearch(db, sectorType)
      : undefined,
    loadPrerequisiteLaneResearch(db, [targetStrategy], techTreesEnabled),
    // Some methods follow country diffusion. Player research unlocks are worldwide.
    loadStrategyDiffusionWorld(db, {
      preset: gameState?.preset,
      techTreesEnabled,
      countryId: sector.countryId,
      adopter: corporation.ceoType === "npp" ? "npp" : "player",
    }),
  ]);
  const availability = getStrategyAvailability(
    {
      type: corporation.type,
      unlockedTechNodeIds: corporation.unlockedTechNodeIds,
      techDecadeLane: corporation.techDecadeLane,
    },
    targetStrategy,
    currentYear,
    techTreesEnabled,
    { sectorResearch, laneResearch, diffusion }
  );
  if (availability.locked) {
    const message = STRATEGY_LOCK_MESSAGE[availability.reason ?? "tech"];
    return refuse(
      400,
      availability.reason === "diffusion" && availability.opensYear != null
        ? `${message} It opens here in ${availability.opensYear}.`
        : message
    );
  }
  // Retiring a sunset method for one of its named successors is discounted.
  const sunsetCostMultiplier = techTreesEnabled
    ? sunsetRetoolCostMultiplier(
        strategies.find((s) => s.id === currentStrategyId),
        strategyId,
        currentYear
      )
    : 1;

  // Check cooldown
  if (
    !freeConversion &&
    sector.transitionCooldownUntilTurn != null &&
    currentTurn < sector.transitionCooldownUntilTurn
  ) {
    const remaining = sector.transitionCooldownUntilTurn - currentTurn;
    return refuse(400, `Strategy change on cooldown. ${remaining} turns remaining.`);
  }

  if (sectorType === "extraction") {
    const capDoc = await stateResourceCapacityCollection(db).findOne(
      { stateId: sector.stateId },
      { projection: { resources: 1 } }
    );
    const stateResources = capDoc ? (capDoc.resources ?? null) : undefined;

    if (isExtractionStrategyZeroYield(targetStrategy, stateResources)) {
      return refuse(
        400,
        "Selected extraction strategy has no matching resource deposits in this state."
      );
    }
  }

  // Price the shortage discount against the last settled commodity balances.
  const priceBalanceDocs = await commodityPricesCollection(db)
    .find({}, { projection: { commodity: 1, globalSupply: 1, globalDemand: 1 } })
    .toArray();
  const globalBalances = new Map<CommodityType, { supply: number; demand: number }>(
    priceBalanceDocs.map((d) => [
      d.commodity,
      { supply: d.globalSupply ?? 0, demand: d.globalDemand ?? 0 },
    ])
  );
  const shortageDiscount = shortageRetoolDecision(targetStrategy, globalBalances);

  // Revenue is in host currency. The buyer pays in its own currency.
  const corpFxRate = await getCorpFxRate(db, corporation);
  const liquidCode = resolveCorpLiquidCurrencyCode(corporation);
  const sectorHostRate = await getSectorHostFxRate(db, sector, corporation);
  const sectorRevenueAnchor = readCorpEconomicAnchor(
    sector.revenue,
    resolveSectorHostCurrencyCode(sector, corporation),
    sectorHostRate
  );
  const corpCcy = liquidCode ?? null;
  const sectorCcy = resolveSectorHostCurrencyCode(sector, corporation) ?? null;
  const isForeignSector = !!corpCcy && !!sectorCcy && corpCcy !== sectorCcy;
  const quote = retoolQuote({
    revenueAnchor: sectorRevenueAnchor,
    baseFraction: STRATEGY_RETOOL_COST_FRACTION,
    multiplier: sunsetCostMultiplier,
    downsideFraction: methodAdoptionSurchargeFraction(targetStrategy),
    freeConversion,
    shortageDiscount: shortageDiscount.qualifies,
    foreignSpreadRate: isForeignSector ? SECTOR_FX_SPREAD : 0,
  });

  return {
    ok: true as const,
    quote,
    funded,
    currentTurn,
    currentStrategyId,
    targetStrategy,
    shortageDiscount,
    freeConversion,
    sunsetCostMultiplier,
    corpFxRate,
    liquidCode,
    corpCcy,
    sectorCcy,
  };
}
