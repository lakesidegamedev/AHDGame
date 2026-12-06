import type { Db } from "mongodb";
import { loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { loadTxThresholds } from "@/lib/financialTxLog/emit";

export interface PartyGotvOptions {
  expectedWorldId?: string;
  resetWorldId?: string;
  preset?: string;
}

/** Load campaign configuration before entering the spending transaction. */
export async function preloadPartyGotv(db: Db, turn?: number, options?: PartyGotvOptions) {
  const hasWorldSnapshot =
    turn !== undefined &&
    options?.expectedWorldId !== undefined &&
    options.preset !== undefined &&
    "resetWorldId" in options;
  const [state, gameConfig, txThresholds, countryCampaignRates] = await Promise.all([
    hasWorldSnapshot
      ? null
      : gameStateCollection(db).findOne(
          { _id: "current" },
          { projection: { currentTurn: 1, preset: 1, worldEpochId: 1, resetWorldId: 1 } }
        ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          nppEconomyEnabled: 1,
          campaignEraPriceLevelEnabled: 1,
          campaignLiveGdpBasisEnabled: 1,
        },
      }
    ),
    loadTxThresholds(db),
    loadCampaignCurrencyRates(db),
  ]);
  if (
    state &&
    options?.expectedWorldId !== undefined &&
    state.worldEpochId !== options.expectedWorldId
  ) {
    throw new Error("World changed before party turnout spending");
  }
  const processingTurn = turn ?? state?.currentTurn;
  if (processingTurn === undefined)
    throw new Error("Party turnout spending requires a processing turn");

  return {
    processingTurn,
    expectedWorldId:
      options?.resetWorldId ??
      state?.resetWorldId ??
      options?.expectedWorldId ??
      state?.worldEpochId ??
      "legacy",
    preset: options?.preset ?? state?.preset ?? DEFAULT_SEED_PRESET,
    gameConfig,
    txThresholds,
    countryCampaignRates,
  };
}

export type PartyGotvPreload = Awaited<ReturnType<typeof preloadPartyGotv>>;

/** Guard the preloads inside the transaction that owns the existing spending receipt. */
export async function assertPartyGotvWorld(db: Db, expectedWorldId: string): Promise<void> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { resetWorldId: 1, worldEpochId: 1 } }
  );
  if ((state?.resetWorldId ?? state?.worldEpochId ?? "legacy") !== expectedWorldId) {
    throw new Error("World changed before party turnout spending");
  }
}
