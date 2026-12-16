import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import { getSectorStrategies } from "@/lib/constants/sectorStrategies";
import { getMediaOperatingModel } from "@/lib/mediaOperatingModels/catalog";
import { getStrategyAvailability } from "@/lib/constants/techTree/strategyAvailability";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import {
  loadPrerequisiteLaneResearch,
  loadSectorFrontierResearch,
} from "@/lib/corporations/techTree/frontierResearch";
import { loadStrategyDiffusionWorld } from "@/lib/corporations/techTree/diffusion";
import { isExtractionStrategyZeroYield } from "@/lib/corporations/extractionStrategyAvailability";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";

export async function loadFoundingStrategies(
  db: Db,
  input: {
    corporation: Corporation;
    gameState: GameState | null;
    sectorType: OperatingSectorType;
    countryId: CountryId;
    stateId: string;
    currentYear: number;
  }
) {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { mediaOperatingModelsEnabled: 1 } }
  );
  const strategies = getSectorStrategies(
    input.sectorType,
    config?.mediaOperatingModelsEnabled === true,
    resolvePresetIdFromGameState(input.gameState)
  );
  const [sectorResearch, laneResearch, diffusion, deposits] = await Promise.all([
    strategies.some((strategy) => strategy.researchThreshold != null)
      ? loadSectorFrontierResearch(db, input.sectorType)
      : undefined,
    loadPrerequisiteLaneResearch(db, strategies, true),
    loadStrategyDiffusionWorld(db, {
      preset: input.gameState?.preset,
      techTreesEnabled: true,
      countryId: input.countryId,
      adopter: input.corporation.ceoType === "npp" ? "npp" : "player",
    }),
    input.sectorType === "extraction"
      ? stateResourceCapacityCollection(db).findOne(
          { stateId: input.stateId },
          { projection: { resources: 1 } }
        )
      : undefined,
  ]);
  return strategies.map((strategy) => {
    const availability = getStrategyAvailability(
      input.corporation,
      strategy,
      input.currentYear,
      true,
      { sectorResearch, laneResearch, diffusion }
    );
    const operatingModel = getMediaOperatingModel(strategy.id);
    const modelTooEarly =
      operatingModel != null && input.currentYear < operatingModel.availableFromYear;
    const noDeposit =
      input.sectorType === "extraction" &&
      isExtractionStrategyZeroYield(strategy, deposits?.resources);
    return {
      id: strategy.id,
      name: strategy.name,
      description: strategy.description,
      locked: availability.locked || noDeposit || modelTooEarly,
      reason: modelTooEarly
        ? `This business model becomes available in ${operatingModel!.availableFromYear}.`
        : noDeposit
          ? "This state has no deposits for that strategy."
          : availability.locked
            ? availability.opensYear
              ? `Available in ${availability.opensYear}.`
              : "Research required or strategy unavailable."
            : null,
    };
  });
}
