import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { processRegionalDebt } from "@/lib/budget/regionalDebtTurn";
/**
 * The `stateEffectsAndNationalAggregation` turn-phase adapter, moved verbatim
 * out of turnPhaseRegistry.ts (pure code motion). getTurnPhaseRegistry splices
 * it back into the registry array at the exact same position, so phase
 * registration ORDER — which is behavior — is unchanged.
 */
import { shouldPauseFoundingCrisisOpenings } from "@/lib/crises/rules/foundingCrisisPause";
import type { CountryId } from "@/lib/constants/countries";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { substepMarker } from "@/lib/observability/phaseSubsteps";
import { processStatePolicyEffects } from "@/lib/policyEffects";
import { processAllStateDemographics } from "@/lib/demographicEffects";
import { processEraCheckpointsTurn } from "@/lib/turn/eraCheckpointTurn";
import { processBucketApprovalDecay } from "@/lib/turn/bucketApprovalDecay";
import { processMetricDecay } from "@/lib/turn/metricDecay";
import { processSubsidyBudget } from "@/lib/turn/subsidyBudgetTurn";
import { withAnnualSubsidyCostMapsCache } from "@/lib/subsidies/subsidyBudgetCosts";
import { processRegionalBudgets } from "@/lib/turn/regionalBudget";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { processJPRegionalBudgets } from "@/lib/turn/jpRegionalBudget";
import {
  LAENDER_MODEL_COUNTRIES,
  processLaenderRegionalBudgets,
} from "@/lib/turn/deRegionalBudget";
import { processAllOnePartyRegionalBudgets } from "@/lib/turn/cnRegionalBudget";
import { processRURegionalBudgets } from "@/lib/turn/ruRegionalBudget";
import { processPoliticalMetricsDynamics } from "@/lib/turn/politicalMetricsDynamics";
import { syncAllPartyChairHeadsOfState } from "@/lib/turn/partyChairHeadOfState";
import { processCrisisTurn } from "@/lib/turn/crisisTurn";
import { notifyCrisisChanges } from "@/lib/crises/inboxAlerts";
import { processCrisisV2Turn } from "@/lib/turn/crisisV2Turn";
import { processFrontierRaces } from "@/lib/frontierRaces/service";
import { processMinisterialOrders } from "@/lib/turn/ministerialOrderProcessing";
import { processNavairTurn } from "@/lib/navair/turn";
import { processIntelligenceTurn } from "@/lib/turn/intelligenceTurn";
import { processTopSectorsRecompute } from "@/lib/turn/state/topSectorsRecompute";
import { processInvestorConfidenceDecay } from "@/lib/turn/investorConfidenceDecay";
import { processStateOwnershipConcentration } from "@/lib/turn/stateOwnershipConcentration";
import { runMetricEngine } from "@/lib/metricEngine/phase";
import { runDemographicFlows } from "@/lib/demographics/phase";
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
import { reconcilePartyMemberCounts } from "@/lib/turn/partyOrg";
import { snapshotMetricHistory } from "@/lib/metricHistory";
import { snapshotApprovalsForTurn } from "@/lib/utils/approvalSnapshotRun";
import {
  appendMacroTelemetry,
  resolveLongHorizonContext,
} from "@/lib/telemetry/longHorizon/telemetry";
import { snapshotInterestRateHistory } from "@/lib/turn/interestRateSnapshot";
import {
  generateStockExchangeSnapshots,
  generateWealthListSnapshots,
} from "@/lib/turn/stockExchangeSnapshot";
import { processNppStanceDrift } from "@/lib/turn/nppStanceDrift";
import { resetVicePresidentActions } from "@/lib/turn/vicePresidentActionReset";
import { resetRunningMateSurrogateActions } from "@/lib/turn/runningMateSurrogateActionReset";
import { resetJusticeActions } from "@/lib/turn/justiceActionReset";
import type { TurnPhaseAdapter } from "@/simulation/engine/types";
import { regionalBudgetPhaseDue, resolveRegionalBudgetCadence } from "./regionalBudgetCadence";
import type { LegislationType } from "@/lib/db/types/legislation";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { RESET_V2_COUNTRIES, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

export const stateEffectsAndNationalAggregationPhase: TurnPhaseAdapter = {
  key: "stateEffectsAndNationalAggregation",
  async execute(context, runtime) {
    const { db, newTurn, currentYear, phaseResults, gameState, gameNow, warnings } = context;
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
    // These three write the same stateMetrics "<category>.<metric>.value" paths:
    // crisisTurn and ministerialOrders via $inc, policyEffects via read-modify-write
    // ending in $set. Concurrent, an $inc between policyEffects' read and $set is
    // silently overwritten (lost update). Serialize ONLY these writers.
    // Order: crisisTurn -> ministerialOrders -> policyEffects. The $inc writers are
    // commutative; policyEffects runs LAST so its read observes the shocked values
    // and bill effects apply on top, the intended semantics.
    const pauseCrisisOpenings = shouldPauseFoundingCrisisOpenings(gameState.preIteration, newTurn);
    const serializedStateMetricsPrerequisites = (async () => {
      // Pass the authoritative turn-context year: gameState.currentYear is only
      // stamped at turn end, so reading it here would gate year-boundary openings
      // one turn late.
      const crisisResult = await runtime.runPhase("crisisTurn", async () => {
        const processed = await processCrisisTurn(db, newTurn, currentYear, {
          pauseOpenings: pauseCrisisOpenings,
        });
        // A failed inbox alert must never fail the crisis phase.
        await notifyCrisisChanges(db, newTurn).catch((err) =>
          console.error("[crisisTurn] inbox alerts failed:", err)
        );
        return processed;
      });
      // Same stateMetrics writers as crisisTurn, so it stays inside this chain.
      const crisisV2Result = await runtime.runPhase("crisisV2Turn", () =>
        processCrisisV2Turn(db, newTurn, { pauseOpenings: pauseCrisisOpenings })
      );
      // Winners and licences write approval through the same state writers.
      await runtime.runPhase("frontierRaces", () => processFrontierRaces(db, newTurn));
      // Intelligence upkeep resolves before navair, so a later phase's sabotage
      // lands on the dispositions this turn actually fights on. Note the honest
      // limit: navair RECOMPUTES sea control and air superiority from live units
      // every pass, and front supply is derived from `supplyBaseA`/`supplyBaseB`,
      // so anything written straight to those readings is recomputed away in the
      // same pass. Readiness and the seeded supply bases are the durable targets.
      const intelligenceResult = await runtime.runPhase("intelligenceTurn", () =>
        processIntelligenceTurn(db, newTurn)
      );
      // Naval and air operations resolve BEFORE ministerial orders, because
      // `ministerialOrders` is what resolves battle declarations and a battle reads the
      // sea control, air superiority and supply this pass leaves behind. Run the other
      // way round and every battle fights on last turn's dispositions, which is
      // invisible in the result and wrong in the same direction every time.
      const navairResult = await runtime.runPhase("navairOperations", () =>
        processNavairTurn(db, newTurn)
      );
      const ministerialOrdersResult = await runtime.runPhase("ministerialOrders", () =>
        processMinisterialOrders(newTurn, gameNow)
      );
      return {
        intelligenceResult,
        crisisResult,
        crisisV2Result,
        navairResult,
        ministerialOrdersResult,
      };
    })();
    // Regional budgets alternate turns (see regionalBudgetCadence.ts). A phase
    // that is not due is marked skipped so turn logs and turndiag still list it.
    const regionalBudgetCadence = resolveRegionalBudgetCadence();
    // Background countries (#5702) have no regional government to fund. One
    // tier read serves every regional phase, taken only once one of them is due.
    let countryTiersPromise: ReturnType<typeof loadCountryTiers> | undefined;
    const countryTiers = () => (countryTiersPromise ??= loadCountryTiers(db));
    const runRegionalBudgetPhase = <T>(name: string, fn: () => Promise<T>): Promise<T | null> =>
      regionalBudgetPhaseDue(name, newTurn, regionalBudgetCadence)
        ? runtime.runPhase(name, fn)
        : runtime
            .markPhaseSkipped(
              name,
              "conditional",
              `skipped: regional budgets run every ${regionalBudgetCadence} turns`
            )
            .then(() => null);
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
        : runRegionalBudgetPhase(name, fn);
    const [
      { crisisResult, crisisV2Result, navairResult, ministerialOrdersResult, policyResult },
      [demoEffectResult, topSectorsResult],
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
    ] = await withAnnualSubsidyCostMapsCache(db, () => {
      const ukRegionalBudgetPromise = runRegionalBudgetPhase(
        "regionalBudgetProcessing",
        async () => {
          const tiers = await countryTiers();
          const countries = (await getRegisteredCountryIds(db)).filter(
            (id): id is "UK" | "SCO" | "WAL" =>
              (countryHasFeature("ukTurn", id) ||
                countryHasFeature("scoTurn", id) ||
                countryHasFeature("walTurn", id)) &&
              tiers.tierOf(id) !== "background"
          );
          let regionsProcessed = 0;
          for (const country of countries) {
            const result = await processRegionalBudgets(
              db,
              newTurn,
              regionalBudgetCadence,
              true,
              resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).legislation ===
                "v2",
              typeof gameState.resetWorldId === "string" ? gameState.resetWorldId : undefined,
              country
            );
            regionsProcessed += result.regionsProcessed;
          }
          return { regionsProcessed };
        }
      );
      const jpRegionalBudgetPromise = runRegionalBudgetPhase("jpRegionalBudgetProcessing", () =>
        processJPRegionalBudgets(
          db,
          newTurn,
          true,
          regionalBudgetCadence,
          resetSystemVersionsForCountry(gameState, RESET_V2_READY, "JP").legislation === "v2",
          typeof gameState.resetWorldId === "string" ? gameState.resetWorldId : undefined
        )
      );
      const policyEffectsPromise = (async () => {
        const prerequisiteResults = await serializedStateMetricsPrerequisites;
        // Policy effects consume regional delivery multipliers. On a settlement
        // turn, wait for both migrated regional processors so their new validity
        // windows are visible instead of treating the prior settlement as stale.
        await Promise.all([ukRegionalBudgetPromise, jpRegionalBudgetPromise]);
        const policyResult = await runtime.runPhase("policyEffects", () =>
          getLegislationTypes().then((legislationTypes) =>
            processStatePolicyEffects(db, legislationTypes, newTurn)
          )
        );
        return { ...prerequisiteResults, policyResult };
      })();
      return Promise.all([
        policyEffectsPromise,
        // demographicEffects (snapshot tx on states) and topSectorsRecompute
        // (bulkWrite on states) are chained to prevent WiredTiger WriteConflict
        // aborts while keeping both concurrent with the remaining sibling phases.
        (async () => {
          const demo = await runtime.runPhase("demographicEffects", async () => {
            const legTypes = await getLegislationTypes();
            const result = await processAllStateDemographics(db, legTypes, newTurn);
            // Isolated so a checkpoint bug can't mark the whole demographics phase
            // failed (and discard its result) after the demographics writes above
            // have already persisted.
            try {
              await processEraCheckpointsTurn(db, newTurn, "US", legTypes);
            } catch (err) {
              console.error("[eraCheckpoints] turn processing failed:", err);
            }
            return result;
          });
          const top = await runtime.runPhase("topSectorsRecompute", () =>
            processTopSectorsRecompute(db, newTurn, gameNow)
          );
          return [demo, top] as const;
        })(),
        // bucketApprovalDecay (snapshot tx on npps) and nppStanceDrift (bulkWrite
        // on npps) are chained to prevent WiredTiger WriteConflict aborts.
        (async () => {
          const decay = await runtime.runPhase("bucketApprovalDecay", () =>
            processBucketApprovalDecay(newTurn)
          );
          await runtime.runPhase("nppStanceDrift", () => processNppStanceDrift(db, newTurn));
          return decay;
        })(),
        runtime.runPhase("metricDecay", () => processMetricDecay()),
        runtime.runPhase("subsidyBudget", () => processSubsidyBudget(db)),
        ukRegionalBudgetPromise,
        jpRegionalBudgetPromise,
        // Covers every country on the Laender revenue-sharing model, not just DE.
        // DD joined after the unified Germany had no processor at all. The phase
        // key keeps its original name for backward compatibility.
        runRegionalBudgetPhase("deRegionalBudgetProcessing", async () => {
          const tiers = await countryTiers();
          const results = await Promise.all(
            LAENDER_MODEL_COUNTRIES.filter((id) => tiers.tierOf(id) !== "background").map((id) =>
              processLaenderRegionalBudgets(db, id, newTurn, gameState.preset)
            )
          );
          return { regionsProcessed: results.reduce((sum, r) => sum + r.regionsProcessed, 0) };
        }),
        // Covers every country carrying `onePartyRegionalBudget`, not just CN —
        // DD joined when the unified Germany was left with no regional processor
        // at all (#1323). The phase key deliberately keeps its original CN-only
        // name, for the same reason `cnPresidentSync` below does: it is the
        // identifier turn logs and phase-history diagnostics are keyed by, and
        // renaming it would read as the phase disappearing and a new one
        // appearing.
        runRegionalBudgetPhase("cnRegionalBudgetProcessing", () =>
          processAllOnePartyRegionalBudgets(db, newTurn, gameState.preset)
        ),
        runCountryRegionalBudgetPhase("ruRegionalBudgetProcessing", "RU", () =>
          processRURegionalBudgets(db, newTurn)
        ),
        (async () => {
          // Regional delivery factors are outcomes inputs. Wait outside runPhase
          // so politicalMetricsDynamics timing reflects its own work.
          await Promise.all([ukRegionalBudgetPromise, jpRegionalBudgetPromise]);
          return runtime.runPhase("politicalMetricsDynamics", () =>
            processPoliticalMetricsDynamics(db, newTurn)
          );
        })(),
        // Phase key deliberately keeps its original CN-only name even though the step
        // now reconciles every chair-synced country: it is the identifier turn logs and
        // the phase-history diagnostics are keyed by, and renaming it would read as the
        // phase disappearing and a new one appearing. See the TurnLog field doc.
        runtime.runPhase("cnPresidentSync", () =>
          syncAllPartyChairHeadsOfState(db, gameNow, gameState.preset)
        ),
        // Appended last so the positional destructuring above is unaffected;
        // its result (countriesHealed) is intentionally not destructured.
        runtime.runPhase("investorConfidenceDecay", () => processInvestorConfidenceDecay(newTurn)),
        // Appended after confidence decay; result (countriesUpdated) intentionally
        // not destructured. Recomputes SOCI from live corp revenue each turn.
        runtime.runPhase("stateOwnershipConcentration", () =>
          processStateOwnershipConcentration(newTurn)
        ),
        // Appended (result intentionally not destructured): accrue the seated
        // vice-president's self-serve action pool, +1 every VP_ACTION_ACCRUAL_TURNS (#67).
        runtime.runPhase("vicePresidentActionReset", () => resetVicePresidentActions(db, newTurn)),
        // Appended (result intentionally not destructured): refill each active
        // presidential ticket's shared running-mate surrogate action pool once per
        // Eastern-time day. The VP pool accrues per turn instead.
        runtime.runPhase("runningMateSurrogateActionReset", () =>
          resetRunningMateSurrogateActions(db)
        ),
        // Appended (result intentionally not destructured): accrue seated Justices'
        // self-serve action pool, +1 every JUSTICE_ACTION_ACCRUAL_TURNS.
        runtime.runPhase("justiceActionReset", () => resetJusticeActions(db, newTurn)),
      ]);
    });
    const regionalDebtResult = await runtime.runPhase("regionalDebtService", async () => {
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
    // the count that actually moved — a per-country action list would be mostly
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
    phaseResults.topSectorsRecompute = topSectorsResult ?? null;

    if (bucketDecayResult) {
      phaseResults.bucketApprovalDecay = {
        charactersProcessed: bucketDecayResult.charactersProcessed,
        nppsProcessed: bucketDecayResult.nppsProcessed,
      };
      console.log(
        `[Turn] Bucket approval decay: ${bucketDecayResult.charactersProcessed} characters, ${bucketDecayResult.nppsProcessed} NPPs`
      );
    }

    const metricEngineResult = await runtime.runPhase("metricEngine", () =>
      runMetricEngine(db, newTurn)
    );
    phaseResults.metricEngine = { statesProcessed: metricEngineResult ?? 0 };

    // Demographic cohort flows run AFTER the metric engine (they read the
    // birthRate / healthcare / migrationRate metrics it produces) and BEFORE
    // national aggregation (they write state.population + population metrics
    // that the national rollup consumes).
    const demographicFlowsResult = await runtime.runPhase("demographicFlows", () =>
      runDemographicFlows(db, newTurn, gameState.worldEpochId)
    );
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

    // Decade-era crossing: stamps gameState.currentEraId + posts wire news
    // in Week 1 of years ending in 0 (same trigger cadence as the census —
    // the decade rolls over once, both fire). A mid-decade start
    // self-heals the marker quietly (healed: true, no news).
    const eraCrossingResult = await runtime.runPhase("eraCrossing", () =>
      runEraCrossing(db, currentYear)
    );
    phaseResults.eraCrossing = {
      ran: eraCrossingResult?.ran ?? false,
      ...(eraCrossingResult?.eraId ? { eraId: eraCrossingResult.eraId } : {}),
      ...(eraCrossingResult?.healed ? { healed: true } : {}),
    };

    // Metric activation news (era catalog): flavored world posts + Discord
    // news-channel webhook when the live year crosses a metric's window.
    // Flag-gated inside; quiet self-heal on first flag-on run (no burst).
    const metricActivationResult = await runtime.runPhase("metricActivation", () =>
      runMetricActivation(db, currentYear)
    );
    phaseResults.metricActivation = {
      posted: metricActivationResult?.posted.length ?? 0,
      ...(metricActivationResult?.healed ? { healed: true } : {}),
    };

    // Cabinet year crossing: seat unlocks/renames/retirements vs the live
    // year. State reconcile (succession auto-transfer) always runs when year
    // data exists. First run
    // self-heals quietly (no news burst).
    const cabinetYearResult = await runtime.runPhase("cabinetYearCrossing", () =>
      runCabinetYearCrossing(db, currentYear)
    );
    phaseResults.cabinetYearCrossing = {
      ran: cabinetYearResult?.ran ?? false,
      transferred: cabinetYearResult?.transferred.length ?? 0,
      posted: cabinetYearResult?.posted.length ?? 0,
      ...(cabinetYearResult?.healed ? { healed: true } : {}),
    };

    // Military branch year crossing: stand up a service whose founding year the
    // world has now reached (the NVA in 1956, the Bundesheer in 1955). Without
    // this the bootstrap seeder's one-shot skip is permanent and the country
    // never gets an army at all. First run stands up active-but-empty branches
    // silently; later runs post one item per service raised.
    const militaryBranchResult = await runtime.runPhase("militaryBranchYearCrossing", () =>
      runMilitaryBranchYearCrossing(db, currentYear)
    );
    phaseResults.militaryBranchYearCrossing = {
      ran: militaryBranchResult?.ran ?? false,
      branchesRaised: militaryBranchResult?.raised.length ?? 0,
      posted: militaryBranchResult?.posted.length ?? 0,
      ...(militaryBranchResult?.healed ? { healed: true } : {}),
    };

    const metricsResult = await runtime.runPhase("nationalMetrics", () =>
      computeNationalMetrics(db, newTurn)
    );
    phaseResults.nationalMetrics = { countriesProcessed: metricsResult ?? 0 };

    // Per-turn fiscal base growth: applies a 1/TURNS_PER_YEAR slice of the
    // freshly-aggregated national wageGrowth/tradeGrowth/gdpGrowth to the tax
    // bases and recomputes federal revenue (the per-turn treasuryTurn accrues
    // it next turn). Runs AFTER nationalMetrics (fresh rates) and BEFORE
    // tradeGrowthMirror + inflationRecalc, which read the economicFactors
    // wageGrowth/tradeGrowth this phase writes.
    const fiscalBaseGrowthResult = await runtime.runPhase("fiscalBaseGrowth", () =>
      processFiscalBaseGrowth(newTurn)
    );
    phaseResults.fiscalBaseGrowth = {
      countriesProcessed: fiscalBaseGrowthResult?.countriesProcessed ?? 0,
      statesProcessed: fiscalBaseGrowthResult?.statesProcessed ?? 0,
    };

    // Economic-model classification (P7): reads the settled sector revenue,
    // spending mix, and active laws to derive each country's + region's economic
    // identity. Descriptive only (P7a); the effect channels are P7b.
    const economicModelResult = await runtime.runPhase("economicModel", () =>
      processEconomicModelTurn(newTurn, gameState.startingYear)
    );
    phaseResults.economicModel = {
      countriesProcessed: economicModelResult?.countriesProcessed ?? 0,
      regionsProcessed: economicModelResult?.regionsProcessed ?? 0,
    };

    if (gameState.forexEnabled) {
      const tradeGrowthResult = await runtime.runPhase("tradeGrowthMirror", () =>
        mirrorTradeGrowth(db)
      );
      if (tradeGrowthResult) {
        phaseResults.tradeGrowthMirror = tradeGrowthResult;
      }
    } else {
      await runtime.markPhaseSkipped(
        "tradeGrowthMirror",
        "featureDisabled",
        "Skipped because the forex system is disabled."
      );
    }

    await runtime.runPhase("inflationRecalc", () => recalculateInflationPerTurn(db, newTurn));

    // Command-economy macro state (monetary overhang, shortage, black-market
    // premium, second economy). Self-gates on commandEconomyEnabled; no-op for
    // market worlds. Runs after inflationRecalc so wage/gdp growth are fresh.
    await runtime.runPhase("commandEconomy", () =>
      processCommandEconomyTurn(db, newTurn, currentYear)
    );

    // Bretton Woods exit tracker (issue #7). Self-gates on the era and the
    // gold-cover model, so a world that never reaches 1971 writes nothing.
    // Runs after inflationRecalc (the gold-cover drain reads this turn's
    // settled US inflation gap) and before forexTurn (which applies the
    // persisted regime's band and drift the same turn). Forex reads the
    // stored regime off its own exchange-rate rows, so a resume that skips
    // this already-applied phase still prices the regime in force.
    const brettonWoodsResult = await runtime.runPhase("brettonWoodsTurn", () =>
      processBrettonWoodsTurn(db, newTurn, currentYear)
    );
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
      // pegs, modern otherwise — re-anchoring on era crossings would snap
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

    const chairExecRemovalResult = await runtime.runPhase("centralBankChairExecutiveRemoval", () =>
      processCentralBankChairExecutiveRemoval(db, newTurn, gameNow)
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

    // UK Independence/Reunification Desire drift. Runs after inflationRecalc
    // (so the inflation driver reads the just-updated value) and before
    // metricHistory (so the snapshot captures the new desire value).
    const independenceDesireResult = await runtime.runPhase("independenceDesireDrift", () =>
      processIndependenceDesireDrift(db, newTurn)
    );
    if (independenceDesireResult) {
      phaseResults.independenceDesireDrift = {
        regionsProcessed: independenceDesireResult.regionsProcessed,
      };
    }

    // Referendum lifecycle — advances any active UK independence/reunification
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

    // Reconcile the denormalized party memberCount cache against live
    // membership before the party-history snapshot reads it. Runs here —
    // after all NPP/party churn for the turn has settled — so the stored
    // count (used by wiki / registration / coalition roster totals) stays
    // exact without manual heals. Cheap: two grouped aggregations + a
    // bulkWrite of only the parties that drifted.
    const memberCountReconcileResult = await runtime.runPhase("partyMemberCountReconcile", () =>
      reconcilePartyMemberCounts(db)
    );
    if (memberCountReconcileResult && memberCountReconcileResult.partiesUpdated > 0) {
      phaseResults.partyMemberCountReconcile = memberCountReconcileResult;
    }

    // V2 boards are independent of the legacy display store and may advance
    // only from complete, owner-produced observations. While the reset release
    // gate is closed this is a zero-query skip and v1 remains authoritative.
    if (
      RESET_V2_COUNTRIES.some(
        (country) =>
          resetSystemVersionsForCountry(gameState, RESET_V2_READY, country).metrics === "v2"
      )
    ) {
      const [{ collectResetMetricOwnerReadings }, { refreshResetMetricSnapshotsTurn }] =
        await Promise.all([
          import("@/lib/resetMetrics/collectOwnerReadings"),
          import("@/lib/resetMetrics/refreshTurn"),
        ]);
      await runtime.runPhase("resetMetricRefresh", () =>
        refreshResetMetricSnapshotsTurn({
          db,
          gameState,
          turn: newTurn,
          ownerReadings: (boards) =>
            collectResetMetricOwnerReadings(db, boards, newTurn, currentYear),
        })
      );
    } else {
      await runtime.markPhaseSkipped(
        "resetMetricRefresh",
        "featureDisabled",
        "Skipped because the reset metrics v2 gate is inactive."
      );
    }

    // Durable long-horizon provenance, resolved once per turn and shared by
    // telemetry writers and history snapshots. Stays inside the lock because
    // game logic reads what it writes; pure reporting runs after lock release.
    const longHorizonCtx = await runtime.runPhase("longHorizonContext", () =>
      resolveLongHorizonContext(db, newTurn)
    );
    const [metricHistResult, approvalSnapshotResult] = await Promise.all([
      runtime.runPhase("metricHistory", async () => {
        const steps = substepMarker();
        await Promise.all([
          snapshotMetricHistory(db, newTurn),
          longHorizonCtx ? appendMacroTelemetry(db, longHorizonCtx, newTurn) : Promise.resolve(),
        ]);
        steps.mark("metricArrays+macroTelemetry");
      }),
      // Covers the active countries plus any belligerent that is not one of
      // them, so a war block is computed for every country actually fighting.
      // The count is read back off the run rather than recomputed here: the
      // roster is now turn-dependent, and a recomputed constant would report a
      // number the phase did not do.
      runtime.runPhase("approvalSnapshot", () =>
        snapshotApprovalsForTurn(
          db,
          newTurn,
          longHorizonCtx ?? undefined,
          context.config?.privateBankingEnabled === true,
          context.config?.marketAdjustmentStage ?? 0
        )
      ),
      runtime.runPhase("interestRateSnapshot", () => snapshotInterestRateHistory(db, newTurn)),
    ]);
    phaseResults.metricHistory = { snapshotsTaken: metricHistResult ?? 0 };
    phaseResults.approvalSnapshot = {
      countriesProcessed: approvalSnapshotResult?.countriesProcessed ?? 0,
    };
  },
};

/**
 * Closing financial snapshots follow all income and tax settlement phases.
 * Only the two that economic vital signs reads for this turn stay inside the
 * lock; portfolio history and the investor ranking run after it is released.
 */
export const closingFinancialSnapshotsPhase: TurnPhaseAdapter = {
  key: "closingFinancialSnapshots",
  async execute(context, runtime) {
    const { newTurn } = context;
    await Promise.all([
      runtime.runPhase("stockExchangeSnapshot", () =>
        generateStockExchangeSnapshots(newTurn, context.db)
      ),
      runtime.runPhase("wealthListSnapshot", () =>
        generateWealthListSnapshots(newTurn, context.db)
      ),
    ]);
  },
};
