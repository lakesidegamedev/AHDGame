import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { CAPEX_BOM_COMMODITIES } from "@/lib/corporations/rules/capexBom";
import type { CapexLiveBomConfig, CapexLivePriceDoc } from "@/lib/corporations/capexLiveBom";
import type { FundedBuildDemandResult } from "@/lib/corporations/loadFundedBuildDemand";
import { recordCapacityDecisionBulkBestEffort } from "@/lib/corporations/capacityDecisionTelemetry/persistence";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import { OPERATING_RESERVE_TURNS } from "@/lib/corporations/rules/operatingReserve";

export type CapacityBuildBatchGameConfig = Pick<
  GameConfig,
  | "retailDemandTransitionStartTurn"
  | "retailDemandTransitionTurns"
  | "wholePlantsStage"
  | "plantBuildPriceScale"
  | "strengthUpkeepStage"
  | "capexLiveBomStage"
  | "capexLiveBomStartTurn"
  | "materialCapexStage"
  | "capacityBuildReserveTurns"
> & {
  legacyTechMode?: unknown;
  _id: string;
};

const BATCH_GAME_CONFIG_PROJECTION = {
  retailDemandTransitionStartTurn: 1,
  retailDemandTransitionTurns: 1,
  wholePlantsStage: 1,
  plantBuildPriceScale: 1,
  strengthUpkeepStage: 1,
  capexLiveBomStage: 1,
  capexLiveBomStartTurn: 1,
  materialCapexStage: 1,
  capacityBuildReserveTurns: 1,
  legacyTechMode: 1,
} as const;

export interface CapacityBuildBatchContext {
  gameState?: Promise<GameState | null>;
  gameConfig?: Promise<CapacityBuildBatchGameConfig | null>;
  stateById: Map<string, Promise<{ countryId?: string } | null>>;
  fundedBook?: Promise<FundedBuildDemandResult | null>;
  ceoAcumen?: Promise<number>;
  hostMetricsByState: Map<
    string,
    Promise<{ economic?: { costOfLiving?: { value?: number } } } | null>
  >;
  capexCommodityPrices?: Promise<CapexLivePriceDoc[]>;
  corpFxRate?: Promise<number>;
  operatingReserve?: Promise<{
    turns: number;
    billsPerTurnAnchor: number;
    revenuePerTurnAnchor: number;
  }>;
  decisionTurn: number | null;
  decisionObservations: CapacityDecisionObservation[];
}

export function createCapacityBuildBatchContext(): CapacityBuildBatchContext {
  return {
    stateById: new Map(),
    hostMetricsByState: new Map(),
    decisionTurn: null,
    decisionObservations: [],
  };
}

export function loadBatchGameConfig(
  db: Db,
  ctx: CapacityBuildBatchContext
): Promise<CapacityBuildBatchGameConfig | null> {
  if (!ctx.gameConfig) {
    ctx.gameConfig = gameConfigCollection<CapacityBuildBatchGameConfig>(db).findOne(
      { _id: "default" },
      { projection: BATCH_GAME_CONFIG_PROJECTION }
    );
  }
  return ctx.gameConfig;
}

export function loadBatchCapexCommodityPrices(
  db: Db,
  ctx: CapacityBuildBatchContext
): Promise<CapexLivePriceDoc[]> {
  if (!ctx.capexCommodityPrices) {
    ctx.capexCommodityPrices = commodityPricesCollection(db)
      .find(
        { commodity: { $in: [...CAPEX_BOM_COMMODITIES] } },
        { projection: { commodity: 1, basePrice: 1, globalPrice: 1, nationalPrices: 1 } }
      )
      .toArray() as Promise<CapexLivePriceDoc[]>;
  }
  return ctx.capexCommodityPrices;
}

export function resolveBatchReserveTurns(
  config: Pick<CapacityBuildBatchGameConfig, "capacityBuildReserveTurns"> | null | undefined
): number {
  const configured = config?.capacityBuildReserveTurns;
  return typeof configured === "number" && Number.isFinite(configured) && configured >= 0
    ? configured
    : OPERATING_RESERVE_TURNS;
}

export function resolveBatchStrengthUpkeepStage(
  config: Pick<CapacityBuildBatchGameConfig, "strengthUpkeepStage"> | null | undefined
): number {
  const stage = config?.strengthUpkeepStage;
  return typeof stage === "number" && Number.isFinite(stage) ? stage : 0;
}

export function toCapexLiveBomConfig(
  config: CapacityBuildBatchGameConfig | null | undefined
): CapexLiveBomConfig | null {
  if (!config) return null;
  return {
    capexLiveBomStage: config.capexLiveBomStage,
    capexLiveBomStartTurn: config.capexLiveBomStartTurn,
    materialCapexStage: config.materialCapexStage,
  };
}

export async function flushCapacityBuildDecisions(
  db: Db,
  ctx: CapacityBuildBatchContext
): Promise<void> {
  if (ctx.decisionObservations.length === 0 || ctx.decisionTurn == null) return;
  const turn = ctx.decisionTurn;
  const observations = ctx.decisionObservations.splice(0, ctx.decisionObservations.length);
  await recordCapacityDecisionBulkBestEffort(db, turn, observations);
}
