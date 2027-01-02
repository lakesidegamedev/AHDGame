import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import type { Corporation } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statesCollection } from "@/lib/db/repositories/states";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import {
  resolveCapexBuildCostMult,
  resolveForeignBuildCapexMult,
} from "@/lib/turn/corporation/lawLeverLookups";
import { CAPEX_BOM_COMMODITIES } from "@/lib/corporations/rules/capexBom";
import {
  loadCapexLiveBomContext,
  type CapexLiveBomConfig,
  type CapexLivePriceDoc,
} from "@/lib/corporations/capexLiveBom";
import { loadFundedBuildDemand } from "@/lib/corporations/loadFundedBuildDemand";
import { loadOperatingReserve } from "@/lib/corporations/operatingReserveGuard";
import { loadPlantBuildPriceScale } from "@/lib/corporations/plantBuildPriceScale";
import { resolvePlantBuildPriceScale } from "@/lib/corporations/rules/capacityEconomy";
import { OPERATING_RESERVE_TURNS } from "@/lib/corporations/rules/operatingReserve";
import { loadStrengthUpkeepStage } from "@/lib/corporations/strengthUpkeep";
import { loadLegacyTechContext } from "@/lib/corporations/techTree/legacyTechContext";
import { loadWholePlantsOn } from "@/lib/corporations/wholePlants/stage";
import { wholePlantsOn as resolveWholePlantsOn } from "@/lib/corporations/wholePlants/rules";
import { getCorpFxRate } from "@/lib/currency/corporationCapital";
import {
  recordCapacityDecisionBestEffort,
  recordCapacityDecisionBulkBestEffort,
} from "@/lib/corporations/capacityDecisionTelemetry/persistence";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { resolveLegacyTechContext, resolveLegacyTechMode } from "@/lib/techTree/rules/legacyTech";

type FundedBuildDemand = Awaited<ReturnType<typeof loadFundedBuildDemand>>;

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
  stateById: Map<string, Promise<{ countryId?: CountryId } | null>>;
  fundedBook?: Promise<FundedBuildDemand>;
  ceoAcumen?: Promise<number>;
  hostMetricsByState: Map<
    string,
    Promise<{ economic?: { costOfLiving?: { value?: number } } } | null>
  >;
  federalLawLeversByCountry: Map<string, Promise<Partial<LawLevers> | null>>;
  stateLawLeversByState: Map<string, Promise<Partial<LawLevers> | null>>;
  capexCommodityPrices?: Promise<CapexLivePriceDoc[]>;
  corpFxRate?: Promise<number>;
  operatingReserve?: Promise<Awaited<ReturnType<typeof loadOperatingReserve>>>;
  decisionTurn: number | null;
  decisionObservations: CapacityDecisionObservation[];
}

export function createCapacityBuildBatchContext(): CapacityBuildBatchContext {
  return {
    stateById: new Map(),
    hostMetricsByState: new Map(),
    federalLawLeversByCountry: new Map(),
    stateLawLeversByState: new Map(),
    decisionTurn: null,
    decisionObservations: [],
  };
}

/** Combined federal x state capexBuildCostMult for a build/expansion site, cached per batch. */
export async function loadBuildCapexMultiplier(
  db: Db,
  countryId: CountryId | string,
  stateId: string,
  batchContext?: CapacityBuildBatchContext,
  isForeignInvestor?: boolean
): Promise<number> {
  const readFederal = () =>
    federalBudgetCollection(db)
      .findOne({ countryId: countryId as CountryId }, { projection: { lawLevers: 1 } })
      .then((doc) => doc?.lawLevers ?? null);
  const readState = () =>
    stateBudgetsCollection(db)
      .findOne({ _id: stateId }, { projection: { lawLevers: 1 } })
      .then((doc) => doc?.lawLevers ?? null);
  const fedPromise = batchContext
    ? (batchContext.federalLawLeversByCountry.get(String(countryId)) ??
      (() => {
        const p = readFederal();
        batchContext.federalLawLeversByCountry.set(String(countryId), p);
        return p;
      })())
    : readFederal();
  const statePromise = batchContext
    ? (batchContext.stateLawLeversByState.get(stateId) ??
      (() => {
        const p = readState();
        batchContext.stateLawLeversByState.set(stateId, p);
        return p;
      })())
    : readState();
  const [fedLevers, stateLevers] = await Promise.all([fedPromise, statePromise]);
  const base = resolveCapexBuildCostMult(fedLevers, stateLevers);
  if (!isForeignInvestor) return base;
  return base * resolveForeignBuildCapexMult(fedLevers, true);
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

export function loadBuildGameState(
  db: Db,
  batchContext?: CapacityBuildBatchContext
): Promise<GameState | null> {
  if (!batchContext) return gameStateCollection(db).findOne({ _id: "current" });
  return (batchContext.gameState ??= gameStateCollection(db).findOne({ _id: "current" }));
}

export function loadBuildStateCountry(
  db: Db,
  stateId: string,
  batchContext?: CapacityBuildBatchContext
): Promise<{ countryId?: CountryId } | null> {
  if (!batchContext) {
    return statesCollection(db).findOne({ _id: stateId }, { projection: { countryId: 1 } });
  }
  let pending = batchContext.stateById.get(stateId);
  if (!pending) {
    pending = statesCollection(db).findOne({ _id: stateId }, { projection: { countryId: 1 } });
    batchContext.stateById.set(stateId, pending);
  }
  return pending;
}

export function loadBuildRetailTransition(
  db: Db,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined
) {
  if (batchContext) return Promise.resolve(batchConfig ?? null);
  return gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { retailDemandTransitionStartTurn: 1, retailDemandTransitionTurns: 1 } }
  );
}

export function loadBuildWholePlantsOn(
  db: Db,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined
): Promise<boolean> {
  return batchContext
    ? Promise.resolve(resolveWholePlantsOn(batchConfig?.wholePlantsStage))
    : loadWholePlantsOn(db);
}

export function loadBuildFundedBook(
  db: Db,
  gameState: GameState | null,
  batchContext?: CapacityBuildBatchContext
): Promise<FundedBuildDemand> {
  if (!batchContext) return loadFundedBuildDemand(db);
  return (batchContext.fundedBook ??= loadFundedBuildDemand(db, gameState));
}

export function loadBuildCeoAcumen(
  db: Db,
  ceoId: ObjectId | undefined,
  batchContext?: CapacityBuildBatchContext
): Promise<number> {
  if (!ceoId) return Promise.resolve(NEUTRAL_STAT);
  const read = () =>
    charactersCollection(db)
      .findOne({ _id: ceoId }, { projection: { "stats.businessAcumen": 1 } })
      .then((doc) => doc?.stats?.businessAcumen ?? NEUTRAL_STAT);
  if (!batchContext) return read();
  return (batchContext.ceoAcumen ??= read());
}

export function loadBuildHostMetrics(
  db: Db,
  stateId: string,
  batchContext?: CapacityBuildBatchContext
): Promise<{ economic?: { costOfLiving?: { value?: number } } } | null> {
  if (!batchContext) {
    return macroMetricsCollection(db).findOne(
      { _id: stateId },
      { projection: { "economic.costOfLiving": 1 } }
    );
  }
  let pending = batchContext.hostMetricsByState.get(stateId);
  if (!pending) {
    pending = macroMetricsCollection(db).findOne(
      { _id: stateId },
      { projection: { "economic.costOfLiving": 1 } }
    );
    batchContext.hostMetricsByState.set(stateId, pending);
  }
  return pending;
}

export function loadBuildLegacyTech(
  db: Db,
  gameState: GameState | null,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined
) {
  if (!batchContext) return loadLegacyTechContext(db);
  return Promise.resolve(
    resolveLegacyTechContext({
      startingYear: gameState?.startingYear ?? STARTING_YEAR,
      mode: resolveLegacyTechMode(batchConfig?.legacyTechMode),
    })
  );
}

export function loadBuildStrengthUpkeepStage(
  db: Db,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined
): Promise<number> {
  if (!batchContext) return loadStrengthUpkeepStage(db);
  const stage = batchConfig?.strengthUpkeepStage;
  return Promise.resolve(typeof stage === "number" && Number.isFinite(stage) ? stage : 0);
}

function loadBatchCapexCommodityPrices(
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

function toCapexLiveBomConfig(
  config: CapacityBuildBatchGameConfig | null | undefined
): CapexLiveBomConfig | null {
  if (!config) return null;
  return {
    capexLiveBomStage: config.capexLiveBomStage,
    capexLiveBomStartTurn: config.capexLiveBomStartTurn,
    materialCapexStage: config.materialCapexStage,
  };
}

export function loadBuildPricingContexts(
  db: Db,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined,
  params: { currentTurn: number; eraUnitScale: number; countryId: CountryId }
) {
  if (!batchContext) {
    return Promise.all([loadPlantBuildPriceScale(db), loadCapexLiveBomContext(db, params)]);
  }
  return Promise.all([
    Promise.resolve(resolvePlantBuildPriceScale(batchConfig?.plantBuildPriceScale)),
    loadBatchCapexCommodityPrices(db, batchContext).then((commodityPrices) =>
      loadCapexLiveBomContext(db, {
        ...params,
        gameConfig: toCapexLiveBomConfig(batchConfig),
        commodityPrices,
      })
    ),
  ]);
}

export function loadBuildCorpFxRate(
  db: Db,
  corporation: Corporation,
  batchContext?: CapacityBuildBatchContext
): Promise<number> {
  if (!batchContext) return getCorpFxRate(db, corporation);
  return (batchContext.corpFxRate ??= getCorpFxRate(db, corporation));
}

export function loadBuildOperatingReserve(
  db: Db,
  corporationId: ObjectId,
  currentTurn: number,
  batchContext: CapacityBuildBatchContext | undefined,
  batchConfig: CapacityBuildBatchGameConfig | null | undefined
) {
  if (!batchContext) return loadOperatingReserve(db, corporationId, currentTurn);
  const configured = batchConfig?.capacityBuildReserveTurns;
  const turns =
    typeof configured === "number" && Number.isFinite(configured) && configured >= 0
      ? configured
      : OPERATING_RESERVE_TURNS;
  return (batchContext.operatingReserve ??= loadOperatingReserve(
    db,
    corporationId,
    currentTurn,
    turns
  ));
}

export function observeCapacityDecision(
  db: Db,
  currentTurn: number,
  observation: CapacityDecisionObservation,
  batchContext?: CapacityBuildBatchContext
): Promise<void> {
  if (batchContext) {
    batchContext.decisionTurn = currentTurn;
    batchContext.decisionObservations.push(observation);
    return Promise.resolve();
  }
  return recordCapacityDecisionBestEffort(db, currentTurn, observation);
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
