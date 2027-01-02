import { runNonFinancialPhaseWave, runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";
import { runtimeConfig } from "@/lib/config/runtime";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { getSettlementCrisesCollection } from "@/lib/db/collections/settlementCrises";
import { processRegionalDebt } from "@/lib/budget/regionalDebtTurn";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { shouldPauseFoundingCrisisOpenings } from "@/lib/crises/rules/foundingCrisisPause";
import type { CountryId } from "@/lib/constants/countries";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { processStatePolicyEffects } from "@/lib/policyEffects";
import { processAllStateDemographics } from "@/lib/demographicEffects";
import { processEraCheckpointsTurn } from "@/lib/turn/eraCheckpointTurn";
import { processBucketApprovalDecay } from "@/lib/turn/bucketApprovalDecay";
import { processMetricDecay } from "@/lib/turn/metricDecay";
import { processSubsidyBudget } from "@/lib/turn/subsidyBudgetTurn";
import { withAnnualSubsidyCostMapsCache } from "@/lib/subsidies/subsidyBudgetCosts";
import { processRegionalBudgets } from "@/lib/turn/regionalBudget";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { processJPRegionalBudgets } from "@/lib/countries/jp/regionalBudget";
import {
  LAENDER_MODEL_COUNTRIES,
  processLaenderRegionalBudgets,
} from "@/lib/turn/deRegionalBudget";
import { processAllOnePartyRegionalBudgets } from "@/lib/countries/cn/cnRegionalBudget";
import { processRURegionalBudgets } from "@/lib/countries/ru/ruRegionalBudget";
import { processPoliticalMetricsDynamics } from "@/lib/turn/politicalMetricsDynamics";
import { syncAllPartyChairHeadsOfState } from "@/lib/turn/partyChairHeadOfState";
import { processCrisisTurn } from "@/lib/turn/crisisTurn";
import { notifyCrisisChanges } from "@/lib/crises/inboxAlerts";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { processCrisisV2Turn } from "@/lib/turn/crisisV2Turn";
import { processFrontierRaces } from "@/lib/frontierRaces/service";
import {
  prepareMinisterialDefence,
  processMinisterialOrders,
} from "@/lib/turn/ministerialOrderProcessing";
import { processNavairTurn } from "@/lib/navair/turn";
import { processIntelligenceTurn } from "@/lib/turn/intelligenceTurn";
import { processInvestorConfidenceDecay } from "@/lib/turn/investorConfidenceDecay";
import { processStateOwnershipConcentration } from "@/lib/turn/stateOwnershipConcentration";
import { runMetricEngine } from "@/lib/metricEngine/phase";
import {
  loadMacroSharedInputs,
  type MacroSharedInputs,
} from "@/lib/metricEngine/macroSharedInputs";
import { hasPendingDemographicFlows, runDemographicFlows } from "@/lib/demographics/phase";
import {
  buildLawLeversByCountry,
  buildLawLeversByState,
} from "@/lib/turn/corporation/lawLeverLookups";
import { runCensus } from "@/lib/turn/census";
import { runStatehoodAdmission } from "@/lib/turn/statehood";
import { runEraCrossing, runMetricActivation } from "@/lib/turn/eraCrossing";
import { runCabinetYearCrossing } from "@/lib/turn/cabinetYearCrossing";
import { runMilitaryBranchYearCrossing } from "@/lib/turn/militaryBranchYearCrossing";
import { computeNationalMetrics } from "@/lib/nationalMetrics";
import { processFiscalBaseGrowth } from "@/lib/turn/fiscalBaseGrowth";
import { processEconomicModelTurn } from "@/lib/turn/economicModelTurn";
import { mirrorTradeGrowth } from "@/lib/turn/tradeGrowthMirror";
import { recalculateInflationPerTurn } from "@/lib/turn/inflationRecalc";
import { processBrettonWoodsTurn } from "@/lib/turn/brettonWoodsTurn";
import { processCommandEconomyTurn } from "@/lib/turn/commandEconomyTurn";
import { processForexTurn } from "@/lib/turn/forexTurn";
import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { writePreForexBalanceCheckpoint } from "@/lib/ledger/balanceSnapshot";
import { processCentralBankChairTurn } from "@/lib/turn/centralBankChairTurn";
import { processFomcMeetings } from "@/lib/turn/fomcMeetingTurn";
import { processNppMonetaryOperations } from "@/lib/moneySupply/nppPolicy";
import { processCentralBankChairExecutiveRemoval } from "@/lib/turn/centralBankChairExecutiveRemoval";
import { processCentralBankChairSelection } from "@/lib/turn/centralBankChairSelection";
import { processIndependenceDesireDrift } from "@/lib/turn/independenceDesireDrift";
import { processReferendumLifecycle } from "@/lib/referendum/processReferendumLifecycle";
import { resolveLongHorizonContext } from "@/lib/telemetry/longHorizon/telemetry";
import { processNppStanceDrift } from "@/lib/turn/nppStanceDrift";
import { resetVicePresidentActions } from "@/lib/turn/vicePresidentActionReset";
import { resetRunningMateSurrogateActions } from "@/lib/turn/runningMateSurrogateActionReset";
import { resetJusticeActions } from "@/lib/turn/justiceActionReset";
import type {
  TurnExecutionContext,
  TurnPhaseAdapter,
  TurnPhaseRuntime,
} from "@/simulation/engine/types";
import { regionalBudgetPhaseDue, resolveRegionalBudgetCadence } from "./regionalBudgetCadence";
import type { LegislationType } from "@/lib/db/types/legislation";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

function resolveDriftCadence(configured: string | undefined, simSandbox: boolean): number {
  if (simSandbox) return 1;
  const parsed = Number(configured);
  return Number.isFinite(parsed) && parsed !== 0 ? Math.max(1, Math.floor(parsed)) : 4;
}

async function runEraCheckpointsTurnSafe(
  db: Parameters<typeof processEraCheckpointsTurn>[0],
  turn: number,
  legTypes?: Parameters<typeof processEraCheckpointsTurn>[3]
): Promise<void> {
  try {
    await (legTypes === undefined
      ? processEraCheckpointsTurn(db, turn, "US")
      : processEraCheckpointsTurn(db, turn, "US", legTypes));
  } catch (err) {
    console.error("[eraCheckpoints] turn processing failed:", err);
  }
}

async function settleStateEffects<const T extends readonly unknown[]>(
  phases: T
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  try {
    return await Promise.all(phases);
  } catch (error) {
    await Promise.allSettled(phases);
    throw error;
  }
}

export function startExecutiveActionResets(
  context: TurnExecutionContext,
  runtime: TurnPhaseRuntime
) {
  const { db, newTurn } = context;
  return runNonFinancialPhaseWave(
    runtime,
    ["vicePresidentActionReset", () => resetVicePresidentActions(db, newTurn)],
    ["runningMateSurrogateActionReset", () => resetRunningMateSurrogateActions(db)]
  );
}

export function startIndependentStateEffects(
  context: TurnExecutionContext,
  runtime: TurnPhaseRuntime,
  beforeDiplomaticSettlement = false,
  departmentReady?: Promise<void>
) {
  // These budgets can start before international settlement. Budgets held
  // for territorial changes start later under the post-settlement cache.
  return withAnnualSubsidyCostMapsCache(context.db, () =>
    startEarlyStateWork(context, runtime, beforeDiplomaticSettlement, departmentReady)
  );
}

function startEarlyStateWork(
  context: TurnExecutionContext,
  runtime: TurnPhaseRuntime,
  beforeDiplomaticSettlement: boolean,
  departmentReady?: Promise<void>
) {
  const afterDept = <T>(start: () => Promise<T>) =>
    departmentReady ? departmentReady.then(start) : start();
  const { db, newTurn, gameState, gameNow } = context;
  const regionalBudgetCadence = resolveRegionalBudgetCadence();
  const runBudget = <T>(name: string, run: () => Promise<T>) =>
    regionalBudgetPhaseDue(name, newTurn, regionalBudgetCadence)
      ? runtime.runPhase(name, run)
      : runtime
          .markPhaseSkipped(
            name,
            "conditional",
            `skipped: regional budgets run every ${regionalBudgetCadence} turns`
          )
          .then(() => null);
  // Both policy processors need the complete immutable legislation catalog
  // and run concurrently below. Share one decode rather than pulling the same
  // ~2.4 MB / 1,030-document collection into JS twice in the same turn.
  let legislationTypesPromise: Promise<LegislationType[]> | undefined;
  const getLegislationTypes = () => {
    legislationTypesPromise ??= legislationTypesCollection(db)
      // full-read(legislationTypes): both policy processors evaluate every authored effect
      .find({})
      .toArray();
    return legislationTypesPromise;
  };
  let tiers: ReturnType<typeof loadCountryTiers> | undefined;
  const countryTiers = () => (tiers ??= loadCountryTiers(db));
  const uk = afterDept(() =>
    runBudget("regionalBudgetProcessing", async () => {
      const [tiers, registeredCountryIds] = await Promise.all([
        countryTiers(),
        getRegisteredCountryIds(db),
      ]);
      const countries = registeredCountryIds.filter(
        (id): id is "UK" | "SCO" | "WAL" =>
          (countryHasFeature("ukTurn", id) ||
            countryHasFeature("scoTurn", id) ||
            countryHasFeature("walTurn", id)) &&
          tiers.tierOf(id) !== "background"
      );
      const results = await Promise.all(
        countries.map((country) =>
          processRegionalBudgets(
            db,
            newTurn,
            regionalBudgetCadence,
            true,
            resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).legislation === "v2",
            typeof gameState.resetWorldId === "string" ? gameState.resetWorldId : undefined,
            country
          )
        )
      );
      return { regionsProcessed: results.reduce((sum, r) => sum + r.regionsProcessed, 0) };
    })
  );
  const runLaenderBudgets = () =>
    afterDept(() =>
      runBudget("deRegionalBudgetProcessing", async () => {
        const tiers = await countryTiers();
        const results = await Promise.all(
          LAENDER_MODEL_COUNTRIES.filter((id) => tiers.tierOf(id) !== "background").map((id) =>
            processLaenderRegionalBudgets(db, id, newTurn, gameState.preset)
          )
        );
        return { regionsProcessed: results.reduce((sum, r) => sum + r.regionsProcessed, 0) };
      })
    );
  const requiresTerritorialSettlement = beforeDiplomaticSettlement
    ? (async () => {
        const pending = await (
          await getSettlementCrisesCollection(db)
        ).findOne(
          {
            $or: [
              { status: { $in: ["open", "frozen"] } },
              { status: "resolved", actuationCompletedTurn: null },
            ],
          },
          { projection: { _id: 1 } }
        );
        return pending != null;
      })()
    : undefined;
  // Territorial settlement can replace jurisdictions and their officials.
  const startTerritorialWork = <T>(start: () => Promise<T>) =>
    requiresTerritorialSettlement
      ? requiresTerritorialSettlement.then((pending) => (pending ? undefined : start()))
      : start();
  const startTerritorialBudget = <T>(name: string, start: () => Promise<T>) =>
    regionalBudgetPhaseDue(name, newTurn, regionalBudgetCadence)
      ? startTerritorialWork(start)
      : start();
  const de = startTerritorialBudget("deRegionalBudgetProcessing", runLaenderBudgets);
  // A single-country regional phase: skipped like a cadence miss when that
  // country is background, so it neither runs nor counts round trips.
  const runCountryRegionalBudgetPhase = <T>(
    name: string,
    countryId: CountryId,
    fn: () => Promise<T>
  ): Promise<T | null> =>
    regionalBudgetPhaseDue(name, newTurn, regionalBudgetCadence)
      ? countryTiers().then((tiers) =>
          tiers.tierOf(countryId) === "background"
            ? runtime
                .markPhaseSkipped(
                  name,
                  "conditional",
                  `skipped: ${countryId} is a background country`
                )
                .then(() => null)
            : runtime.runPhase(name, fn)
        )
      : runBudget(name, fn);
  const jp = afterDept(() =>
    runBudget("jpRegionalBudgetProcessing", () =>
      processJPRegionalBudgets(
        db,
        newTurn,
        true,
        regionalBudgetCadence,
        resetSystemVersionsForCountry(gameState, RESET_V2_READY, "JP").legislation === "v2",
        typeof gameState.resetWorldId === "string" ? gameState.resetWorldId : undefined
      )
    )
  );
  const runOnePartyBudgets = () =>
    afterDept(() =>
      runBudget("cnRegionalBudgetProcessing", () =>
        processAllOnePartyRegionalBudgets(db, newTurn, gameState.preset)
      )
    );
  const cn = startTerritorialBudget("cnRegionalBudgetProcessing", runOnePartyBudgets);
  const ru = afterDept(() =>
    runCountryRegionalBudgetPhase("ruRegionalBudgetProcessing", "RU", () =>
      processRURegionalBudgets(db, newTurn)
    )
  );
  const regional = { uk, de, jp, cn, ru, runLaenderBudgets, runOnePartyBudgets };
  const metricDecay = runtime.runPhase("metricDecay", () => processMetricDecay());
  const runChairSync = () =>
    runtime.runPhase("cnPresidentSync", () =>
      syncAllPartyChairHeadsOfState(db, gameNow, gameState.preset)
    );
  const cnPresidentSync = startTerritorialWork(runChairSync);
  const cadence = (configured: string | undefined) =>
    resolveDriftCadence(configured, context.config?.simSandbox === true);
  const runDemographicEffects = async () => {
    const effectsCadence = cadence(
      runtimeConfig.demographicEffectsEveryTurns() ?? runtimeConfig.demographicEveryTurns()
    );
    const due =
      newTurn % effectsCadence === 2 % effectsCadence ||
      context.calendarTurn % TURNS_PER_YEAR === 1;
    if (!due) {
      await runtime.markPhaseSkipped("demographicEffects", "conditional", "cadence");
      await runEraCheckpointsTurnSafe(db, newTurn);
      return null;
    }
    const yearProgress = (context.calendarTurn - 1) % TURNS_PER_YEAR;
    const elapsed = Math.max(1, Math.min(effectsCadence, yearProgress));
    return runtime.runPhase("demographicEffects", async () => {
      const legTypes = await getLegislationTypes();
      const result = await processAllStateDemographics(
        db,
        legTypes,
        newTurn,
        elapsed,
        context.lawLeversByCountry
      );
      await runEraCheckpointsTurnSafe(db, newTurn, legTypes);
      return result;
    });
  };
  const demographicEffects = startTerritorialWork(runDemographicEffects);
  const approvalCadence = context.config?.simSandbox || gameState.fastMode ? 1 : 4;
  const stanceDrift =
    newTurn % approvalCadence !== 3 % approvalCadence
      ? runtime.runPhase("nppStanceDrift", () => processNppStanceDrift(db, newTurn))
      : undefined;
  const unrelated = runNonFinancialPhaseWave(
    runtime,
    ["frontierRaces", () => processFrontierRaces(db, newTurn)],
    ["justiceActionReset", () => resetJusticeActions(db, newTurn)]
  );
  // These procurement inputs are stable across the crisis and navair writers.
  // Read live military units in ministerialOrders after navair publishes.
  const ministerialDefence =
    runtime.isPhaseEligible?.("ministerialOrders") === true
      ? startTerritorialWork(() => prepareMinisterialDefence(db))
      : undefined;
  const work: Array<Promise<unknown> | undefined> = [
    ministerialDefence,
    uk,
    de,
    jp,
    cn,
    ru,
    unrelated,
    stanceDrift,
    metricDecay,
    cnPresidentSync,
    demographicEffects,
  ];
  for (const pending of work) void pending?.catch(() => undefined);
  return {
    regional,
    unrelated,
    work,
    getLegislationTypes,
    metricDecay,
    cnPresidentSync,
    runChairSync,
    demographicEffects,
    runDemographicEffects,
    stanceDrift,
    ministerialDefence,
    crisisWork: undefined as ReturnType<typeof startCrisisAndNavair> | undefined,
    executiveActionResets: undefined as ReturnType<typeof startExecutiveActionResets> | undefined,
    intelligenceWork: undefined as Promise<unknown> | undefined,
    subsidyBudgetWork: undefined as Promise<unknown> | undefined,
  };
}

export function startCrisisAndNavair(
  context: TurnExecutionContext,
  runtime: TurnPhaseRuntime,
  financialTail?: Promise<void>
) {
  const { db, newTurn, currentYear, gameState } = context;
  const pauseCrisisOpenings = shouldPauseFoundingCrisisOpenings(gameState.preIteration, newTurn);
  const runCrisis = () =>
    runtime.runPhase("crisisTurn", async () => {
      const processed = await processCrisisTurn(db, newTurn, currentYear, {
        pauseOpenings: pauseCrisisOpenings,
        deferSideEffect: deferAfterTurn,
      });
      deferAfterTurn("crisisTurn.inboxAlerts", async () => {
        await notifyCrisisChanges(db, newTurn);
      });
      return processed;
    });
  const crisisTurnDone = financialTail ? financialTail.then(runCrisis) : runCrisis();
  const crisisV2Done = crisisTurnDone.then(() =>
    runtime.runPhase("crisisV2Turn", () =>
      processCrisisV2Turn(db, newTurn, { pauseOpenings: pauseCrisisOpenings })
    )
  );
  const navairDone = crisisV2Done.then(() =>
    runtime.runPhase("navairOperations", () => processNavairTurn(db, newTurn))
  );
  return { crisisTurnDone, crisisV2Done, navairDone };
}

export async function executeStateEffectsAndNationalAggregation(
  context: TurnExecutionContext,
  runtime: TurnPhaseRuntime,
  afterForex?: () => Promise<void>,
  early = startIndependentStateEffects(context, runtime)
): Promise<void> {
  const { db, newTurn, currentYear, phaseResults, gameState, gameNow, warnings } = context;
  const { getLegislationTypes } = early;
  const expectedWorldId = gameState?.worldEpochId;
  const { crisisTurnDone, crisisV2Done, navairDone } =
    early.crisisWork ?? startCrisisAndNavair(context, runtime);
  const ministerialOrdersDone = navairDone.then(() =>
    runtime.runPhase("ministerialOrders", async () => {
      const prep = await early.ministerialDefence;
      return prep
        ? processMinisterialOrders(newTurn, gameNow, prep)
        : processMinisterialOrders(newTurn, gameNow);
    })
  );
  let macroSharedInputs: Promise<MacroSharedInputs> | undefined;
  const [
    { crisisResult, crisisV2Result, navairResult, ministerialOrdersResult, policyResult },
    ,
    demoEffectResult,
    bucketDecayResult,
    ,
    ,
    regionalBudgetResult,
    jpRegionalBudgetResult,
    deRegionalBudgetResult,
    cnRegionalBudgetResult,
    ruRegionalBudgetResult,
    politicalMetricsDynamicsResult,
    cnPresidentSyncResult,
    ,
    regionalDebtResult,
  ] = await withAnnualSubsidyCostMapsCache(db, () => {
    const ukRegionalBudgetPromise = early.regional.uk;
    const jpRegionalBudgetPromise = early.regional.jp;
    const budgetPrerequisites = Promise.all([
      ministerialOrdersDone,
      ukRegionalBudgetPromise,
      jpRegionalBudgetPromise,
    ]);
    const policyPrerequisites = Promise.all([
      Promise.all([crisisTurnDone, crisisV2Done, navairDone]),
      budgetPrerequisites,
    ]);
    const policyEffectsPromise = policyPrerequisites.then(
      async ([[crisisResult, crisisV2Result, navairResult], [ministerialOrdersResult]]) => {
        const policyResult = await runtime.runPhase("policyEffects", () =>
          getLegislationTypes().then((legislationTypes) =>
            processStatePolicyEffects(db, legislationTypes, newTurn)
          )
        );
        return {
          crisisResult,
          crisisV2Result,
          navairResult,
          ministerialOrdersResult,
          policyResult,
        };
      }
    );
    // Queue the parallel post-ministerial tail on the same barrier after policyEffects so
    // policyEffects starts first and still overlaps these independent writers cleanly.
    const intelligenceDone =
      early.intelligenceWork ??
      policyPrerequisites.then(() =>
        runtime.runPhase("intelligenceTurn", () =>
          processIntelligenceTurn(db, newTurn, expectedWorldId)
        )
      );
    const confidenceDone = policyPrerequisites.then(() =>
      runtime.runPhase("investorConfidenceDecay", () => processInvestorConfidenceDecay(newTurn))
    );
    const ownershipDone = policyPrerequisites.then(async () => {
      const cadence = Math.max(1, Number(runtimeConfig.sociEveryTurns()) || 4);
      if (newTurn % cadence !== 3 % cadence && context.calendarTurn % TURNS_PER_YEAR !== 1) {
        await runtime.markPhaseSkipped(
          "stateOwnershipConcentration",
          "conditional",
          `Skipped until the next ${cadence}-turn state ownership refresh.`
        );
        return null;
      }
      return runtime.runPhase("stateOwnershipConcentration", () =>
        processStateOwnershipConcentration(newTurn)
      );
    });
    const subsidyBudgetDone =
      early.subsidyBudgetWork ??
      policyPrerequisites.then(() =>
        runtime.runPhase("subsidyBudget", () => processSubsidyBudget(db))
      );
    const cadence = (configured: string | undefined) =>
      resolveDriftCadence(configured, context.config?.simSandbox === true);
    const deRegionalBudget = early.regional.de.then((result) =>
      result === undefined ? early.regional.runLaenderBudgets() : result
    );
    const cnRegionalBudget = early.regional.cn.then((result) =>
      result === undefined ? early.regional.runOnePartyBudgets() : result
    );
    const politicalMetricsDynamics = (async () => {
      // Regional delivery factors are outcomes inputs. Wait outside runPhase
      // so politicalMetricsDynamics timing reflects its own work.
      await Promise.all([
        ukRegionalBudgetPromise,
        jpRegionalBudgetPromise,
        crisisV2Done,
        ministerialOrdersDone,
        subsidyBudgetDone,
        ownershipDone,
      ]);
      const politicalCadence = cadence(runtimeConfig.politicalMetricsEveryTurns());
      if (newTurn % politicalCadence !== 3 % politicalCadence) {
        await runtime.markPhaseSkipped("politicalMetricsDynamics", "conditional", "cadence");
        return null;
      }
      return runtime.runPhase("politicalMetricsDynamics", () => {
        macroSharedInputs = loadMacroSharedInputs(db, true, newTurn);
        return processPoliticalMetricsDynamics(db, newTurn, politicalCadence, {
          expectedWorldId,
          deferHistory: deferAfterTurn,
          macroSharedInputs,
        });
      });
    })();
    // Debt settlement rewrites the program delivery basis read by policy and political effects.
    const regionalDebtPrerequisites = Promise.all([
      policyEffectsPromise,
      politicalMetricsDynamics,
      ukRegionalBudgetPromise,
      jpRegionalBudgetPromise,
      deRegionalBudget,
      cnRegionalBudget,
      early.regional.ru,
    ]);
    const regionalDebt = regionalDebtPrerequisites.then(() =>
      runtime.runPhase("regionalDebtService", async () => {
        try {
          return await processRegionalDebt(
            db,
            newTurn,
            (context.config?.producerPublicTransitStage ?? 0) >= 1
              ? gameState.worldEpochId
              : undefined
          );
        } catch (error) {
          throw new TurnMustStopError("regionalDebtService", error);
        }
      })
    );
    return settleStateEffects([
      policyEffectsPromise,
      early.unrelated,
      early.demographicEffects.then((result) =>
        result === undefined ? early.runDemographicEffects() : result
      ),
      // Decay shares characters with the crisis phase and NPPs with stance drift.
      (async () => {
        const approvalCadence = context.config?.simSandbox || gameState.fastMode ? 1 : 4;
        const decay =
          newTurn % approvalCadence === 3 % approvalCadence
            ? await crisisTurnDone.then(() =>
                runtime.runPhase("bucketApprovalDecay", () =>
                  processBucketApprovalDecay(newTurn, approvalCadence, expectedWorldId)
                )
              )
            : await runtime
                .markPhaseSkipped("bucketApprovalDecay", "conditional", "cadence")
                .then(() => null);
        await (early.stanceDrift ??
          runtime.runPhase("nppStanceDrift", () => processNppStanceDrift(db, newTurn)));
        return decay;
      })(),
      early.metricDecay,
      settleStateEffects([intelligenceDone, confidenceDone, ownershipDone, subsidyBudgetDone]),
      ukRegionalBudgetPromise,
      jpRegionalBudgetPromise,
      deRegionalBudget,
      cnRegionalBudget,
      early.regional.ru,
      politicalMetricsDynamics,
      early.cnPresidentSync.then((result) =>
        result === undefined ? early.runChairSync() : result
      ),
      early.executiveActionResets ?? startExecutiveActionResets(context, runtime),
      regionalDebt,
      Promise.allSettled([early.ministerialDefence]),
    ]);
  });
  phaseResults.regionalDebtService = regionalDebtResult;
  phaseResults.policyEffects = { statesProcessed: policyResult ?? 0 };
  phaseResults.demographicEffects = { statesProcessed: demoEffectResult ?? 0 };
  phaseResults.regionalBudgetProcessing = regionalBudgetResult
    ? { regionsProcessed: regionalBudgetResult.regionsProcessed }
    : null;
  phaseResults.jpRegionalBudgetProcessing = jpRegionalBudgetResult
    ? { regionsProcessed: jpRegionalBudgetResult.regionsProcessed }
    : null;
  phaseResults.deRegionalBudgetProcessing = deRegionalBudgetResult
    ? { regionsProcessed: deRegionalBudgetResult.regionsProcessed }
    : null;
  phaseResults.cnRegionalBudgetProcessing = cnRegionalBudgetResult
    ? { regionsProcessed: cnRegionalBudgetResult.regionsProcessed }
    : null;
  phaseResults.ruRegionalBudgetProcessing = ruRegionalBudgetResult
    ? { regionsProcessed: ruRegionalBudgetResult.regionsProcessed }
    : null;
  phaseResults.politicalMetricsDynamics = politicalMetricsDynamicsResult
    ? {
        countriesProcessed: politicalMetricsDynamicsResult.countriesProcessed,
        regionsDrifted: politicalMetricsDynamicsResult.regionsDrifted,
      }
    : null;
  // The phase now reconciles every chair-synced country, not just CN. Reported as
  // the count that actually moved - a per-country action list would be mostly
  // "noop" and the diagnostics only need to know whether anything changed.
  phaseResults.cnPresidentSync = cnPresidentSyncResult
    ? {
        action: cnPresidentSyncResult.find((r) => r.action !== "noop")?.action ?? "noop",
        changed: cnPresidentSyncResult.filter((r) => r.action !== "noop").length,
      }
    : null;
  phaseResults.crisisTurn = { crisisesProcessed: crisisResult ?? 0 };
  phaseResults.crisisV2Turn = crisisV2Result ?? null;
  phaseResults.ministerialOrders = ministerialOrdersResult ?? null;
  (phaseResults as Record<string, unknown>).navairOperations = navairResult ?? null;

  if (bucketDecayResult) {
    phaseResults.bucketApprovalDecay = {
      charactersProcessed: bucketDecayResult.charactersProcessed,
      nppsProcessed: bucketDecayResult.nppsProcessed,
    };
    console.log(
      `[Turn] Bucket approval decay: ${bucketDecayResult.charactersProcessed} characters, ${bucketDecayResult.nppsProcessed} NPPs`
    );
  }

  const yearCrossings = runNonFinancialPhaseWave(
    runtime,
    ["eraCrossing", () => runEraCrossing(db, currentYear)],
    ["metricActivation", () => runMetricActivation(db, currentYear)],
    ["cabinetYearCrossing", () => runCabinetYearCrossing(db, currentYear)],
    ["militaryBranchYearCrossing", () => runMilitaryBranchYearCrossing(db, currentYear)]
  );
  void yearCrossings.catch(() => {});
  try {
    const demographicCadence = resolveDriftCadence(
      runtimeConfig.demographicFlowsEveryTurns(),
      context.config?.simSandbox === true
    );
    const worldEpochId = gameState.worldEpochId;
    const [metricEngineResult, allCountryDemographicDue] = await settleStateEffects([
      runtime.runPhase("metricEngine", () => runMetricEngine(db, newTurn, macroSharedInputs)),
      newTurn % demographicCadence === 1 % demographicCadence ||
      context.calendarTurn % TURNS_PER_YEAR === 1 ||
      !worldEpochId
        ? Promise.resolve(true)
        : hasPendingDemographicFlows(db, worldEpochId, newTurn),
    ]);
    phaseResults.metricEngine = { statesProcessed: metricEngineResult ?? 0 };

    const v2DemographicDue = RESET_V2_COUNTRIES.some(
      (country) =>
        resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).metrics === "v2"
    );
    let demographicFlowsResult: Awaited<ReturnType<typeof runDemographicFlows>> | null = null;
    if (allCountryDemographicDue || v2DemographicDue) {
      demographicFlowsResult = await runtime.runPhase("demographicFlows", async () => {
        const sharedMacro = macroSharedInputs ? await macroSharedInputs : undefined;
        const demographicLawLevers = sharedMacro
          ? {
              lawLeversByCountry: buildLawLeversByCountry(sharedMacro.federalBudgets),
              lawLeversByState: buildLawLeversByState(sharedMacro.stateBudgets),
            }
          : undefined;
        return demographicLawLevers
          ? runDemographicFlows(
              db,
              newTurn,
              gameState.worldEpochId,
              RESET_V2_READY,
              demographicCadence,
              allCountryDemographicDue ? "all" : "v2",
              demographicLawLevers
            )
          : runDemographicFlows(
              db,
              newTurn,
              gameState.worldEpochId,
              RESET_V2_READY,
              demographicCadence,
              allCountryDemographicDue ? "all" : "v2"
            );
      });
    } else {
      await runtime.markPhaseSkipped(
        "demographicFlows",
        "conditional",
        "Skipped by demographic flow cadence."
      );
    }
    phaseResults.demographicFlows = {
      regionsProcessed: demographicFlowsResult?.regionsProcessed ?? 0,
      circuitBreakerTrips: demographicFlowsResult?.circuitBreakerTrips ?? 0,
    };

    // Statehood admission: rolls each pending territory's era-windowed
    // admission pressure once per in-game year. Must run BEFORE the census so
    // that a territory admitted this year is already holding a seat when
    // reapportionment redistributes the 435, rather than waiting a full decade
    // to be counted. No-op for every preset whose apportionment map already
    // carries Alaska and Hawaii (1979 onward).
    const statehoodResult = await runtime.runPhase("statehood", () =>
      runStatehoodAdmission(db, newTurn, currentYear)
    );
    phaseResults.statehood = {
      ran: statehoodResult?.ran ?? false,
      ...(statehoodResult?.year !== undefined ? { year: statehoodResult.year } : {}),
      admitted: statehoodResult?.admitted?.map((a) => a.stateId) ?? [],
    };

    // Decennial census (P1d-2): fires Week 1 of years ending in 0 and
    // reapportions US House seats from the now-updated populations; no-op
    // otherwise. Runs after demographicFlows (reads state.population) and
    // before elections consume the new state.houseDistricts.
    const censusResult = await runtime.runPhase("census", () =>
      runCensus(db, newTurn, currentYear)
    );
    phaseResults.census = {
      ran: censusResult?.ran ?? false,
      ...(censusResult?.year !== undefined ? { year: censusResult.year } : {}),
      seatsChanged: censusResult?.deltas?.length ?? 0,
    };

    const [eraCrossingResult, metricActivationResult, cabinetYearResult, militaryBranchResult] =
      await yearCrossings;
    phaseResults.eraCrossing = {
      ran: eraCrossingResult?.ran ?? false,
      ...(eraCrossingResult?.eraId ? { eraId: eraCrossingResult.eraId } : {}),
      ...(eraCrossingResult?.healed ? { healed: true } : {}),
    };
    phaseResults.metricActivation = {
      posted: metricActivationResult?.posted.length ?? 0,
      ...(metricActivationResult?.healed ? { healed: true } : {}),
    };
    phaseResults.cabinetYearCrossing = {
      ran: cabinetYearResult?.ran ?? false,
      transferred: cabinetYearResult?.transferred.length ?? 0,
      posted: cabinetYearResult?.posted.length ?? 0,
      ...(cabinetYearResult?.healed ? { healed: true } : {}),
    };
    phaseResults.militaryBranchYearCrossing = {
      ran: militaryBranchResult?.ran ?? false,
      branchesRaised: militaryBranchResult?.raised.length ?? 0,
      posted: militaryBranchResult?.posted.length ?? 0,
      ...(militaryBranchResult?.healed ? { healed: true } : {}),
    };
  } finally {
    await Promise.allSettled([yearCrossings]);
  }

  const metricsResult = await runtime.runPhase("nationalMetrics", () =>
    computeNationalMetrics(db, newTurn)
  );
  phaseResults.nationalMetrics = { countriesProcessed: metricsResult ?? 0 };

  // Fiscal base growth applies a 1/TURNS_PER_YEAR slice of the
  // freshly-aggregated national wageGrowth/tradeGrowth/gdpGrowth to the tax
  // bases and recomputes federal revenue (the per-turn treasuryTurn accrues
  // it next turn). Runs AFTER nationalMetrics (fresh rates) and BEFORE
  // tradeGrowthMirror + inflationRecalc, which read the economicFactors
  // wageGrowth/tradeGrowth this phase writes.
  // Classification reads spending and tax rates. Fiscal growth writes tax
  // bases, computed revenue and growth rates.
  const scaledCadence = context.config?.simSandbox || gameState.fastMode ? 1 : 4;
  const scaledCalendarTurn = context.calendarTurn ?? newTurn;
  const scaledDue = newTurn % scaledCadence === 0 || scaledCalendarTurn % TURNS_PER_YEAR === 1;
  const sinceSlot = newTurn % scaledCadence || scaledCadence;
  const sinceYearStart = (scaledCalendarTurn - 1) % TURNS_PER_YEAR || TURNS_PER_YEAR;
  const elapsedScaledTurns = Math.max(1, Math.min(sinceSlot, sinceYearStart));
  const [fiscalBaseGrowthResult, economicModelResult] = scaledDue
    ? await runParallelPhases(
        runtime,
        ["fiscalBaseGrowth", () => processFiscalBaseGrowth(newTurn, elapsedScaledTurns)],
        [
          "economicModel",
          () => processEconomicModelTurn(newTurn, gameState.startingYear, elapsedScaledTurns),
        ]
      )
    : await Promise.all([
        runtime.markPhaseSkipped("fiscalBaseGrowth", "conditional", "Skipped by scaled cadence."),
        runtime.markPhaseSkipped("economicModel", "conditional", "Skipped by scaled cadence."),
      ]).then(() => [null, null] as const);
  phaseResults.fiscalBaseGrowth = {
    countriesProcessed: fiscalBaseGrowthResult?.countriesProcessed ?? 0,
    statesProcessed: fiscalBaseGrowthResult?.statesProcessed ?? 0,
  };
  phaseResults.economicModel = {
    countriesProcessed: economicModelResult?.countriesProcessed ?? 0,
    regionsProcessed: economicModelResult?.regionsProcessed ?? 0,
  };

  // Disjoint writes: tradeGrowthMirror writes centralBanks.tradeGrowth (from
  // federalBudget.economicFactors.tradeGrowth); inflationRecalc writes
  // federalBudget inflationRate/householdPriceIndex and never reads tradeGrowth.
  const [tradeGrowthResult] = await Promise.all([
    gameState.forexEnabled
      ? runtime.runPhase("tradeGrowthMirror", () => mirrorTradeGrowth(db, newTurn))
      : runtime
          .markPhaseSkipped(
            "tradeGrowthMirror",
            "featureDisabled",
            "Skipped because the forex system is disabled."
          )
          .then(() => null),
    runtime.runPhase("inflationRecalc", () => recalculateInflationPerTurn(db, newTurn)),
  ]);
  if (tradeGrowthResult) {
    phaseResults.tradeGrowthMirror = tradeGrowthResult;
  }

  // Command-economy macro state (monetary overhang, shortage, black-market
  // premium, second economy). Self-gates on commandEconomyEnabled; no-op for
  // market worlds. Runs after inflationRecalc so wage/gdp growth are fresh.
  const [, brettonWoodsResult] = await Promise.all([
    runtime.runPhase("commandEconomy", () => processCommandEconomyTurn(db, newTurn, currentYear)),
    runtime.runPhase("brettonWoodsTurn", () => processBrettonWoodsTurn(db, newTurn, currentYear)),
  ]);
  if (brettonWoodsResult) {
    phaseResults.brettonWoodsTurn = {
      enabled: brettonWoodsResult.enabled,
      goldCover: brettonWoodsResult.goldCover,
      suspended: [...brettonWoodsResult.suspended],
      floated: [...brettonWoodsResult.floated],
      currenciesProcessed: brettonWoodsResult.currenciesProcessed,
    };
  }

  if (isLedgerShadowEnabledFromConfig(context.config)) {
    await runtime.runPhase("ledgerPreForexSnapshot", () =>
      writePreForexBalanceCheckpoint(db, newTurn, {
        treasuryCashLedgerEnabled: context.config?.treasuryCashLedgerEnabled,
      })
    );
  } else {
    await runtime.markPhaseSkipped(
      "ledgerPreForexSnapshot",
      "featureDisabled",
      "Skipped because the shadow ledger is disabled."
    );
  }

  if (gameState.forexEnabled) {
    // Pass the world's reset preset so the macro-target anchor (baseRate)
    // stays the SEEDED era rate table for the world's life (1953/1979/1991
    // pegs, modern otherwise - re-anchoring on era crossings would snap
    // rates), and the CURRENT in-game year so the target's inflation/
    // prime-rate deviations are judged against the era monetary baselines
    // the world has graduated into (monetaryEra.ts).
    const forexResult = await runtime.runPhase("forexTurn", () =>
      processForexTurn(db, newTurn, gameState.preset, currentYear)
    );
    if (forexResult) {
      phaseResults.forexTurn = {
        countriesUpdated: forexResult.countriesUpdated,
        limitOrdersFilled: forexResult.limitOrdersFilled,
        limitOrdersExpired: forexResult.limitOrdersExpired,
        totalSpreadRevenue: forexResult.totalSpreadRevenue,
      };
    }
  } else {
    await runtime.markPhaseSkipped(
      "forexTurn",
      "featureDisabled",
      "Skipped because the forex system is disabled."
    );
  }

  // Forex and policy effects are complete. Fund NAV and rebalance work may
  // overlap the independent central-bank and referendum tail.
  const indexFundsPromise = afterForex?.().then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error })
  );

  await Promise.all([
    (async () => {
      const chairTurnResult = await runtime.runPhase("centralBankChairTurn", () =>
        processCentralBankChairTurn(db, newTurn)
      );
      if (chairTurnResult) {
        phaseResults.centralBankChairTurn = {
          banksProcessed: chairTurnResult.banksProcessed,
          chairsPenalized: chairTurnResult.chairsPenalized,
          bankWritesMatched: chairTurnResult.bankWritesMatched,
          bankWritesModified: chairTurnResult.bankWritesModified,
          highScrutinyDiagnostics: chairTurnResult.highScrutinyDiagnostics,
        };
      }
      const fomcResult = await runtime.runPhase("fomcMeetings", () =>
        processFomcMeetings(db, newTurn, currentYear, gameNow)
      );
      if (fomcResult) {
        phaseResults.fomcMeetings = {
          banksProcessed: fomcResult.banksProcessed,
          meetingsOpened: fomcResult.meetingsOpened,
          meetingsResolved: fomcResult.meetingsResolved,
          ratesChanged: fomcResult.ratesChanged,
          seatsReplaced: fomcResult.seatsReplaced,
        };
      }

      const nppMonetaryResult = await runtime.runPhase("nppMonetaryOperations", () =>
        processNppMonetaryOperations(db, newTurn, currentYear)
      );
      if (nppMonetaryResult) {
        phaseResults.nppMonetaryOperations = nppMonetaryResult;
      }

      const chairExecRemovalResult = await runtime.runPhase(
        "centralBankChairExecutiveRemoval",
        () => processCentralBankChairExecutiveRemoval(db, newTurn, gameNow)
      );
      if (chairExecRemovalResult) {
        phaseResults.centralBankChairExecutiveRemoval = {
          banksChecked: chairExecRemovalResult.banksChecked,
          chairsRemoved: chairExecRemovalResult.chairsRemoved,
          pendingCleared: chairExecRemovalResult.pendingCleared,
        };
      }

      const chairSelectionResult = await runtime.runPhase("centralBankChairSelection", () =>
        processCentralBankChairSelection(db, newTurn, gameNow)
      );
      if (chairSelectionResult) {
        phaseResults.centralBankChairSelection = {
          countriesChecked: chairSelectionResult.countriesChecked,
          selectionsTriggered: chairSelectionResult.selectionsTriggered,
          politicalPicks: chairSelectionResult.politicalPicks,
          economicPicks: chairSelectionResult.economicPicks,
          vacanciesRemaining: chairSelectionResult.vacanciesRemaining,
        };
      }
    })(),
    (async () => {
      // UK Independence/Reunification Desire drift. Runs after inflationRecalc
      // (so the inflation driver reads the just-updated value) and before
      // metricHistory (so the snapshot captures the new desire value).
      const desireCadence = resolveDriftCadence(
        runtimeConfig.independenceDesireEveryTurns(),
        context.config?.simSandbox === true
      );
      const independenceDesireResult =
        newTurn % desireCadence === 0
          ? await runtime.runPhase("independenceDesireDrift", () =>
              processIndependenceDesireDrift(db, newTurn, desireCadence)
            )
          : await runtime
              .markPhaseSkipped("independenceDesireDrift", "conditional", "cadence")
              .then(() => null);
      if (independenceDesireResult) {
        phaseResults.independenceDesireDrift = {
          regionsProcessed: independenceDesireResult.regionsProcessed,
        };
      }

      // Referendum lifecycle - advances any active UK independence/reunification
      // referendum's state machine. Runs after independenceDesireDrift so a
      // settled No-vote dampens the just-updated desire value.
      const referendumResult = await runtime.runPhase("referendumLifecycle", () =>
        processReferendumLifecycle(db, newTurn)
      );
      if (referendumResult) {
        phaseResults.referendumLifecycle = {
          processed: referendumResult.processed,
          ...(referendumResult.failures?.length ? { failures: referendumResult.failures } : {}),
        };
        for (const failure of referendumResult.failures ?? []) {
          warnings.push(
            `referendumLifecycle: ${failure.regionId} conversion remains pending: ${failure.error}`
          );
        }
      }
    })(),
  ]);

  // Durable long-horizon provenance, resolved once per turn and shared by
  // telemetry writers and history snapshots. Stays inside the lock because
  // game logic reads what it writes; pure reporting runs after lock release.
  await runtime.runPhase("longHorizonContext", () => resolveLongHorizonContext(db, newTurn));
  const indexFundsOutcome = await indexFundsPromise;
  if (indexFundsOutcome && !indexFundsOutcome.ok) throw indexFundsOutcome.error;
}

export const stateEffectsAndNationalAggregationPhase: TurnPhaseAdapter = {
  key: "stateEffectsAndNationalAggregation",
  execute: executeStateEffectsAndNationalAggregation,
};
