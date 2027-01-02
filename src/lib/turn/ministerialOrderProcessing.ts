// src/lib/turn/ministerialOrderProcessing.ts
import { cabinetApprovalPoints } from "@/lib/cabinet/rules/approvalEffect";
import { getDb } from "@/lib/mongodb";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { StateMetrics, CabinetSetting } from "@/lib/db/types";
import { statMultiplier } from "@/lib/stats/statMultiplier";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { isPoliticalApprovalCountry } from "@/lib/politicalLegislation/politicalApprovalProvider";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import {
  mapCabinetDeltasToPolitical,
  mapRegionalCabinetDeltasToPolitical,
  addContributions,
  type CabinetSourceId,
} from "@/lib/politicalMetrics/cabinetResidual";
import {
  getPoliticalCabinetContributionCollection,
  type CabinetSourceContribution,
  type PoliticalCabinetContributionDoc,
} from "@/lib/db/collections/politicalCabinetContribution";
import {
  getCabinetSettingsCollection,
  getMinisterialOrdersCollection,
} from "@/lib/db/collections/cabinetSettings";
import { getCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { resetMinisterialPools } from "@/lib/cabinet/ministerialActionPool";
import { resolveMetricPath } from "@/lib/cabinet/resolveMetricPath";
import { foreignSettingEffects } from "@/lib/cabinet/foreignSettingEffects";
import { FOREIGN_AFFAIRS_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import { applyMilitaryForceEffects } from "./militaryForceEffects";
import { resolveBattleDeclarations } from "./battleResolution";
import { resolveColdWarHolds } from "./coldWarHolds";
import { resolveMatureWarPoles } from "./matureWarPoles";
import { resolvePeaceWindows } from "./peaceWindows";
import { emitWarWire } from "@/lib/military/emitWarWire";
import { deferAfterTurn } from "./deferredTurnWork";
import { processGeneralTenure } from "./generalTenure";
import {
  applyReinforcement,
  hasReinforcementWork,
  loadReinforcementStances,
} from "./reinforcement";
import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { applyDefenseAppropriation } from "./defenseAppropriationTurn";
import { settleAllDoctrineIncome } from "@/lib/db/collections/nationalDoctrine";
import { applyDefenceDeliveries } from "./defenceDeliveryTurn";
import {
  boardReadinessFor,
  defenceBoardEnabled,
  loadBoardArsenals,
  refreshDefenceBoards,
  settleBoardLateFees,
} from "./defenceBoardTurn";
import { loadBoardLiquidity } from "@/lib/military/procurementBoard/liquidity";
import { applyDefenceRefit, unitRefitLotsNeeded } from "./defenceRefitTurn";
import { applyNavalRepair } from "./navalRepairTurn";
import { applyStateArmsProduction, planStateArmsProduction } from "./stateArmsTurn";
import { applyNuclearProduction } from "./nuclearProductionTurn";
import { applyCovertNuclearTurn } from "./covertNuclearTurn";
import { COVERT_CAPABLE } from "@/lib/military/covertNuclear";
import { loadPoliticalMacroInputs } from "@/lib/politicalLegislation/politicalMacroInputs";
import { maxTechTierForPreset } from "@/lib/admin/seed/seedMilitaryUnits";
import { resolveGameYear } from "@/lib/era/era";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { DEFENSE_POSITION_BY_COUNTRY } from "@/lib/constants/military";
import { applyEstateEffects } from "./estateEffects";
import { ESTATE_PORTFOLIO_BY_COUNTRY } from "@/lib/constants/cabinetEstatesTables";
import { getCabinetEstatesCollection } from "@/lib/db/collections/cabinetEstates";
import type { CabinetEstate } from "@/lib/db/types/cabinetEstate";
import { applyEnergyEffects } from "./energyEffects";
import { ENERGY_POSITION_BY_COUNTRY } from "@/lib/constants/cabinetEnergy";
import { applyInfraEffects } from "./infraEffects";
import { INFRA_POSITION_BY_COUNTRY } from "@/lib/constants/cabinetInfraTables";
import { applyTreasuryEffects } from "./treasuryEffects";
import { THRESHOLDS } from "@/lib/utils/metricScoring";
import { getBankId } from "@/lib/centralBank/helpers";
import type { MilitaryUnit } from "@/lib/db/types/militaryUnit";
import type { CountryId } from "@/lib/constants/countries";
import { expireMinisterialOrders } from "@/lib/cabinet/ministerialOrderLifecycle";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { defenceContractsCollection } from "@/lib/db/repositories/defenceContracts";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { getNuclearProgramsCollection } from "@/lib/db/collections/nuclearPrograms";
import { getCovertNuclearProgramsCollection } from "@/lib/db/collections/covertNuclearPrograms";
import { getNationalManpowerCollection } from "@/lib/db/collections/nationalManpower";
import { getEnergyPlantsCollection } from "@/lib/db/collections/energyPlants";
import { getInfraProjectsCollection } from "@/lib/db/collections/infraProjects";
import { pinnedUpkeep } from "@/lib/military/seedRosterUpkeepPin";
import { seedRosterUpkeepFor } from "@/lib/military/seedRosterUpkeep";
import { FREE_REPAIR_CEILING } from "@/lib/navair/repair";

/**
 * Maximum |modifier| any single metric can receive per turn from the combined
 * effect of all active cabinet orders, tier settings, regional targets, and
 * advocacy. This is a HARD per-turn ceiling: without it, a fully-staffed
 * cabinet stacking 10+ active orders each $inc-ing the same metric produces
 * runaway gdpGrowth before policyEffects decay can pull the metric back.
 *
 * Exported so the plateau regression test measures the SAME applied per-turn
 * step the turn phase uses, rather than a drifting copy.
 */
export const MAX_PER_METRIC_MODIFIER_PER_TURN = 0.28;

/**
 * Uniform strength multiplier applied to every cabinet metric effect before the
 * per-metric cap. One tuning knob instead of editing ~200 authored magnitudes.
 * Does NOT touch inflation-pressure effects (routed to the central bank before
 * this point) or non-metric values (cost/duration/thresholds).
 */
export const CABINET_EFFECT_STRENGTH = 2.75;

/**
 * Cabinet modifiers (orders, tier settings, regional targets, advocacy) are
 * authored in 0-100-convention points. Metrics on larger real-unit scales
 * (per-100k crimeRate, per-pupil educationSpending) would be inert under the
 * 0.05/turn cap - scale BOTH the applied modifier and the cap by the metric's
 * realistic span (THRESHOLDS, the post-S1 normalization SSOT). Metrics without
 * a THRESHOLDS entry keep scale 1 - bounds spans are clamp guards, not realistic
 * ranges (medianIncome's bounds span ~10M would scale a tick 100,000×; its
 * THRESHOLDS span scales it 750×). Currency-scale metrics like medianIncome
 * get a currency-ABSOLUTE tick out of this - named for the balance pass.
 */
export function modifierSpanScale(metricPath: string): number {
  const leaf = metricPath.includes(".")
    ? metricPath.slice(metricPath.lastIndexOf(".") + 1)
    : metricPath;
  const t = THRESHOLDS[leaf];
  if (!t) return 1;
  return Math.max(1, Math.abs(t.worst - t.best) / 100);
}

/**
 * Effect keys that represent discretionary monetary-policy inflation pressure
 * (pp). These are routed to centralBanks.policyInflationPressure for the
 * inflation model, NOT into stateMetrics. Matched by leaf so all stored forms
 * are caught: bare `inflationPressure`, legacy `inflationRate`, and the resolved
 * `economic.inflationRate` form persisted on in-flight order docs.
 */
const INFLATION_PRESSURE_LEAVES = new Set(["inflationPressure", "inflationRate"]);

function isInflationPressureKey(metric: string): boolean {
  const leaf = metric.includes(".") ? metric.slice(metric.lastIndexOf(".") + 1) : metric;
  return INFLATION_PRESSURE_LEAVES.has(leaf);
}

export async function prepareMinisterialDefence(db: Db) {
  const defenseCountryIds = Object.keys(DEFENSE_POSITION_BY_COUNTRY) as CountryId[];
  const defenceStateRead = gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        preset: 1,
        currentYear: 1,
        currentTurn: 1,
        startingYear: 1,
        defenceProcurementPaused: 1,
        worldEpochId: 1,
        resetWorldId: 1,
      },
    }
  );
  const arsenalsRead = loadBoardArsenals(db, defenseCountryIds);
  const covertProgramsRead = getCovertNuclearProgramsCollection(db)
    .find({ _id: { $in: [...COVERT_CAPABLE] } }, { projection: { _id: 1, lastProcessedTurn: 1 } })
    .toArray();
  const procurementRead = defenceStateRead.then(async (defenceGameState) => {
    const defenceYear = defenceGameState
      ? (resolveGameYear(defenceGameState) ?? undefined)
      : undefined;
    const [activeContracts, nuclearPrograms] = await Promise.all([
      defenceYear == null
        ? []
        : defenceContractsCollection(db)
            .find(
              { countryId: { $in: defenseCountryIds }, status: "active" },
              { projection: { countryId: 1 } }
            )
            .toArray(),
      defenceYear == null || defenceGameState?.defenceProcurementPaused === true
        ? []
        : getNuclearProgramsCollection(db)
            .find(
              { _id: { $in: defenseCountryIds }, productionRate: { $gt: 0 } },
              { projection: { _id: 1 } }
            )
            .toArray(),
    ]);
    return { defenceGameState, defenceYear, activeContracts, nuclearPrograms };
  });
  const reads = [procurementRead, arsenalsRead, covertProgramsRead] as const;
  try {
    const [procurement, defenceArsenals, covertPrograms] = await Promise.all(reads);
    return { ...procurement, defenceArsenals, covertPrograms };
  } catch (error) {
    await Promise.allSettled(reads);
    throw error;
  }
}

/**
 * Process ministerial orders and cabinet settings each turn (all countries).
 * - Expire completed orders
 * - Apply active order metric modifiers
 * - Apply tier setting effects
 * - Apply regional target effects
 * - Apply advocacy bonuses
 * - Refill ministerial action pools once per Eastern day
 */
export async function processMinisterialOrders(
  currentTurn: number,
  now: Date = new Date(),
  preparedDefence?: Awaited<ReturnType<typeof prepareMinisterialDefence>>
): Promise<{
  ordersExpired: number;
  ordersActive: number;
  settingsApplied: number;
  actionsRegenerated: number;
}> {
  const db = await getDb();
  const ordersCol = getMinisterialOrdersCollection(db);
  const settingsCol = getCabinetSettingsCollection(db);

  const defenseCountryIds = Object.keys(DEFENSE_POSITION_BY_COUNTRY) as CountryId[];
  const estateCountryIds = Object.entries(ESTATE_PORTFOLIO_BY_COUNTRY)
    .filter(([, seats]) => Boolean(seats))
    .map(([cid]) => cid);
  const energyCountryIds = Object.keys(ENERGY_POSITION_BY_COUNTRY) as CountryId[];
  const infraCountryIds = Object.keys(INFRA_POSITION_BY_COUNTRY) as CountryId[];
  const budgetCountryIds = [
    ...new Set([...defenseCountryIds, ...estateCountryIds, ...energyCountryIds]),
  ];
  const [
    allSettings,
    stateRows,
    {
      defenceGameState,
      defenceYear,
      activeContracts,
      nuclearPrograms,
      covertPrograms,
      defenceArsenals,
    },
    defenseUnits,
    defenseBudgets,
    defenceBoardOn,
    seedRosterConfig,
    energyPlants,
    infraProjects,
    allEstates,
    energyPoliticalInputs,
    allBanks,
  ] = await Promise.all([
    settingsCol
      .find({})
      .project<
        Pick<
          CabinetSetting,
          | "_id"
          | "countryId"
          | "positionId"
          | "tierSetting"
          | "tierSettings"
          | "targetRegionId"
          | "advocacyActive"
          | "targetCountryId"
          | "aidPriority"
        >
      >({
        _id: 1,
        countryId: 1,
        positionId: 1,
        tierSetting: 1,
        tierSettings: 1,
        targetRegionId: 1,
        advocacyActive: 1,
        targetCountryId: 1,
        aidPriority: 1,
      })
      .toArray(),
    statesCollection<{ _id: string; countryId: string; population?: number }>(db)
      .find({}, { projection: { _id: 1, countryId: 1, population: 1 } })
      .toArray(),
    preparedDefence ?? prepareMinisterialDefence(db),
    militaryUnitsCollection(db)
      .find({ countryId: { $in: defenseCountryIds } })
      .toArray(),
    getFederalBudgetCollection(db).then((budgets) =>
      budgets
        .find(
          { countryId: { $in: budgetCountryIds } },
          {
            projection: {
              countryId: 1,
              spending: 1,
              baselineSpendingByCategory: 1,
              gdp: 1,
              militaryPriceBaselineGdp: 1,
              defenseAppropriation: 1,
              legislativeSupply: 1,
              treasuryBalance: 1,
              lawLevers: 1,
            },
          }
        )
        .toArray()
    ),
    defenceBoardEnabled(db),
    gameConfigCollection(db).findOne({ _id: "default" }, { projection: { seedRosterUpkeep: 1 } }),
    getEnergyPlantsCollection(db)
      .find({ countryId: { $in: energyCountryIds } })
      .toArray(),
    getInfraProjectsCollection(db)
      .find(
        { countryId: { $in: infraCountryIds } },
        { projection: { countryId: 1, positionId: 1 } }
      )
      .toArray(),
    getCabinetEstatesCollection(db)
      .find({ countryId: { $in: estateCountryIds as CountryId[] } })
      .toArray(),
    loadPoliticalMacroInputs(db, currentTurn),
    centralBanksCollection(db)
      .find({}, { projection: { _id: 1, policyInflationPressure: 1 } })
      .toArray(),
  ]);
  // Structure: { countryId: { national: {...}, regional: { regionId: {...} } } }
  interface CabinetEffectBucket {
    national: Record<string, number>;
    regional: Record<string, Record<string, number>>;
    // Direct political-family contributions (already in political-point space),
    // e.g. the military force effect's defense-family drive. Merged into the
    // political contribution snapshot for pipeline countries.
    politicalDirect?: Record<string, number>;
  }

  // Effects are kept SPLIT BY CHANNEL rather than summed per country. The macro
  // half re-merges them below, but the political half is capped per channel, so a
  // saturated order book no longer makes a newly built estate worth zero.
  const effectsByCountry: Record<
    string,
    Partial<Record<CabinetSourceId, CabinetEffectBucket>>
  > = {};

  function ensureCountry(cid: string) {
    if (!effectsByCountry[cid]) effectsByCountry[cid] = {};
  }

  function sourceBucket(
    cid: string,
    source: CabinetSourceId,
    effects = effectsByCountry
  ): CabinetEffectBucket {
    const forCountry = (effects[cid] ??= {});
    return (forCountry[source] ??= { national: {}, regional: {} });
  }

  /** All channels summed: the shape the macro $inc path has always consumed. */
  function mergedBucket(
    forCountry: Partial<Record<CabinetSourceId, CabinetEffectBucket>>
  ): CabinetEffectBucket {
    const merged: CabinetEffectBucket = { national: {}, regional: {} };
    for (const bucket of Object.values(forCountry)) {
      if (!bucket) continue;
      for (const [metric, v] of Object.entries(bucket.national)) {
        merged.national[metric] = (merged.national[metric] ?? 0) + v;
      }
      for (const [regionId, deltas] of Object.entries(bucket.regional)) {
        const into = (merged.regional[regionId] ??= {});
        for (const [metric, v] of Object.entries(deltas)) into[metric] = (into[metric] ?? 0) + v;
      }
    }
    return merged;
  }

  const expectedWorldId = defenceGameState?.resetWorldId ?? defenceGameState?.worldEpochId;
  const appropriationPreset = defenceGameState?.preset ?? DEFAULT_SEED_PRESET;
  const defenceLiquidityRead = defenceBoardOn
    ? loadBoardLiquidity(db, { countryIds: defenseCountryIds, preset: appropriationPreset })
    : Promise.resolve(new Map());
  const defenseBudgetByCountry = new Map(
    defenseBudgets.map((budget) => [budget.countryId, budget])
  );

  const finishTasks = async (tasks: readonly Promise<unknown>[]) => {
    const outcomes = await Promise.allSettled(tasks);
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  };
  const domesticByCountry: typeof effectsByCountry = {};
  const domesticEffects = (async () => {
    const plantsBySeat = new Map<string, typeof energyPlants>();
    for (const plant of energyPlants) {
      const key = `${plant.countryId}:${plant.positionId}`;
      const plants = plantsBySeat.get(key) ?? [];
      plants.push(plant);
      plantsBySeat.set(key, plants);
    }
    const activeInfraSeats = new Set(
      infraProjects.map((project) => `${project.countryId}:${project.positionId}`)
    );
    const estatesBySeat = new Map<string, CabinetEstate[]>();
    for (const estate of allEstates) {
      const key = `${estate.countryId}:${estate.positionId}`;
      const list = estatesBySeat.get(key);
      if (list) list.push(estate);
      else estatesBySeat.set(key, [estate]);
    }
    return finishTasks([
      finishTasks(
        Object.entries(ESTATE_PORTFOLIO_BY_COUNTRY).map(async ([cid, seats]) => {
          if (!seats) return;
          const bucket = sourceBucket(cid, "estates", domesticByCountry);
          const budget = defenseBudgetByCountry.get(cid) ?? null;
          await finishTasks(
            Object.keys(seats).map((positionId) =>
              applyEstateEffects(
                db,
                cid,
                positionId,
                bucket,
                budget,
                estatesBySeat.get(`${cid}:${positionId}`) ?? []
              )
            )
          );
        })
      ),
      finishTasks(
        Object.entries(ENERGY_POSITION_BY_COUNTRY).map(([cid, positionId]) => {
          if (!positionId) return Promise.resolve();
          return applyEnergyEffects(
            db,
            cid,
            positionId,
            sourceBucket(cid, "energy", domesticByCountry),
            energyPoliticalInputs,
            {
              energyPlants: plantsBySeat.get(`${cid}:${positionId}`) ?? [],
              gameState: defenceGameState,
              budget: defenseBudgetByCountry.get(cid) ?? null,
            }
          );
        })
      ),
      finishTasks(
        Object.entries(INFRA_POSITION_BY_COUNTRY).map(([cid, positionId]) => {
          if (!positionId) return Promise.resolve();
          return applyInfraEffects(
            db,
            cid,
            positionId,
            sourceBucket(cid, "infrastructure", domesticByCountry),
            currentTurn,
            { hasActiveProjects: activeInfraSeats.has(`${cid}:${positionId}`), expectedWorldId }
          );
        })
      ),
      applyTreasuryEffects(db, currentTurn),
    ]);
  })();
  const poolReset = resetMinisterialPools(db, now);
  const domesticWork = Promise.allSettled([domesticEffects, poolReset] as const);
  try {
    // 1. Expire completed orders (all countries)
    const { expired: ordersExpired } = await expireMinisterialOrders(db, currentTurn);

    // 2. Fetch active orders for metric application (all countries)
    const activeOrders = await ordersCol
      .find({ active: true }, { projection: { countryId: 1, characterId: 1, effects: 1 } })
      .toArray();

    // Statecraft: scale each order's effect magnitude by the issuing minister's
    // stat (gentle ±20%). Batch-load the issuers' stats once. Unmigrated ministers
    // (no stat block) and missing characters default to 1.0×. The per-metric cap
    // below still applies after summation, so this only shifts sub-cap outcomes.
    const orderCharIds = [
      ...new Set(
        activeOrders.map((o) => o.characterId?.toString()).filter((s): s is string => !!s)
      ),
    ].map((s) => new ObjectId(s));
    const statecraftMultByChar = new Map<string, number>();
    if (orderCharIds.length > 0) {
      const issuers = await (
        await getCharactersCollection(db)
      )
        .find({ _id: { $in: orderCharIds } }, { projection: { _id: 1, stats: 1 } })
        .toArray();
      for (const c of issuers) {
        statecraftMultByChar.set(
          c._id.toString(),
          statMultiplier(c.stats?.statecraft ?? NEUTRAL_STAT)
        );
      }
    }

    // 3. Accumulate order effects per country
    /** Per-country discretionary inflation pressure (pp), summed from stance + orders + emergency. */
    const policyInflationByCountry: Record<string, number> = {};

    for (const order of activeOrders) {
      const bucket = sourceBucket(order.countryId, "orders");
      const orderMult = statecraftMultByChar.get(order.characterId?.toString() ?? "") ?? 1;
      for (const effect of order.effects) {
        const scaledModifier = effect.modifier * orderMult;
        if (isInflationPressureKey(effect.metric)) {
          // Inflation is a national monetary concept - route to the central bank
          // regardless of the effect's declared scope (emergency effects are
          // stored as regional but inflation has no per-region meaning).
          policyInflationByCountry[order.countryId] =
            (policyInflationByCountry[order.countryId] ?? 0) + scaledModifier;
          continue;
        }
        if (effect.scope === "national") {
          bucket.national[effect.metric] = (bucket.national[effect.metric] ?? 0) + scaledModifier;
        } else if (effect.scope === "regional" && effect.regionId) {
          if (!bucket.regional[effect.regionId]) bucket.regional[effect.regionId] = {};
          bucket.regional[effect.regionId][effect.metric] =
            (bucket.regional[effect.regionId][effect.metric] ?? 0) + scaledModifier;
        }
      }
    }

    // 4. Fetch and apply cabinet settings effects (all countries)
    const stateIdsByCountry = new Map<string, string[]>();
    const populationByCountry = new Map<string, number>();
    const populationByState = new Map<string, number>();
    const settingsById = new Map(allSettings.map((setting) => [setting._id, setting]));
    for (const state of stateRows) {
      const ids = stateIdsByCountry.get(state.countryId) ?? [];
      ids.push(state._id);
      populationByState.set(state._id, state.population ?? 0);
      stateIdsByCountry.set(state.countryId, ids);
      populationByCountry.set(
        state.countryId,
        (populationByCountry.get(state.countryId) ?? 0) + (state.population ?? 0)
      );
    }
    let settingsApplied = 0;

    for (const setting of allSettings) {
      const mechanics = getCabinetMechanics(setting.countryId, setting.positionId);
      if (!mechanics) continue;

      const bucket = sourceBucket(setting.countryId, "settings");

      const positionMetrics = [...mechanics.nationalMetrics, ...mechanics.regionalMetrics];

      // Apply a resolved tier option's effects to national metrics / inflation.
      const applyTierEffects = (effects: Record<string, number>) => {
        for (const [metric, modifier] of Object.entries(effects)) {
          if (isInflationPressureKey(metric)) {
            policyInflationByCountry[setting.countryId] =
              (policyInflationByCountry[setting.countryId] ?? 0) + modifier;
            continue;
          }
          const path = resolveMetricPath(metric, positionMetrics);
          bucket.national[path] = (bucket.national[path] ?? 0) + modifier;
        }
      };

      // Tier setting effects (national) - primary lever
      if (setting.tierSetting && mechanics.tierSetting) {
        const tier = mechanics.tierSetting.options.find((o) => o.id === setting.tierSetting);
        if (tier) {
          applyTierEffects(tier.effects);
          settingsApplied++;
        }
      }

      // Extra portfolio levers (e.g. HEW education + welfare). Each selection is
      // keyed by its tier's `key`; unset keys fall through to no effect (default).
      if (setting.tierSettings && mechanics.tierSettings) {
        for (const cfg of mechanics.tierSettings) {
          if (!cfg.key) continue;
          const selectedId = setting.tierSettings[cfg.key];
          if (!selectedId) continue;
          const option = cfg.options.find((o) => o.id === selectedId);
          if (option) {
            applyTierEffects(option.effects);
            settingsApplied++;
          }
        }
      }

      // Trade envoy and aid priority (foreign ministers only)
      if (
        FOREIGN_AFFAIRS_POSITION_BY_COUNTRY[setting.countryId as CountryId] === setting.positionId
      ) {
        const effects = foreignSettingEffects(setting);
        if (Object.keys(effects).length > 0) {
          applyTierEffects(effects);
          settingsApplied++;
        }
      }

      // Regional target effects
      if (setting.targetRegionId && mechanics.regionalTarget) {
        const rid = setting.targetRegionId;
        if (!bucket.regional[rid]) bucket.regional[rid] = {};
        for (const [metric, modifier] of Object.entries(mechanics.regionalTarget.effects)) {
          const path = resolveMetricPath(metric, positionMetrics);
          bucket.regional[rid][path] = (bucket.regional[rid][path] ?? 0) + modifier;
        }
        // Non-target effects (e.g., policing zero-sum)
        if (mechanics.regionalTarget.nonTargetEffects) {
          for (const stateId of stateIdsByCountry.get(setting.countryId) ?? []) {
            if (stateId === rid) continue;
            if (!bucket.regional[stateId]) bucket.regional[stateId] = {};
            for (const [metric, modifier] of Object.entries(
              mechanics.regionalTarget.nonTargetEffects
            )) {
              const path = resolveMetricPath(metric, positionMetrics);
              bucket.regional[stateId][path] = (bucket.regional[stateId][path] ?? 0) + modifier;
            }
          }
        }
        settingsApplied++;
      }

      // Advocacy toggle (territorial secretaries)
      if (setting.advocacyActive && mechanics.advocacy) {
        const rid = mechanics.advocacy.regionId;
        if (!bucket.regional[rid]) bucket.regional[rid] = {};
        for (const [metric, modifier] of Object.entries(mechanics.advocacy.effects)) {
          const path = resolveMetricPath(metric, positionMetrics);
          bucket.regional[rid][path] = (bucket.regional[rid][path] ?? 0) + modifier;
        }
        settingsApplied++;
      }
    }

    // 4a-iii. Defence appropriation - accrue each country's slice of its enacted defence
    // line and fund the standing force's upkeep from it, drawing the overdraft as national
    // debt when it will not stretch.
    //
    // Placed immediately BEFORE 4b, which is the one real ordering constraint: that loop
    // drifts readiness toward a baseline this step suppresses, so it must see THIS turn's
    // arrears ratio rather than last turn's. It deliberately does NOT need to follow
    // reinforcement below - `computeEffectiveUpkeep` reads only upkeepBase/posture/techTier,
    // so a change in manning does not change what a force costs.
    //
    // Covers EVERY country with units, the same reach as reinforcement at 4b-iii and
    // deliberately not 4b's seat-only reach: a nation whose army is fed manpower but never
    // charged for it would be a standing asymmetry between the two sweeps.
    const defenseUnitsByCountry = new Map<CountryId, MilitaryUnit[]>();
    for (const unit of defenseUnits) {
      const units = defenseUnitsByCountry.get(unit.countryId) ?? [];
      units.push(unit);
      defenseUnitsByCountry.set(unit.countryId, units);
    }
    const seedUpkeepByCountry = new Map(
      [...defenseUnitsByCountry.keys()].map((countryId) => [
        countryId,
        pinnedUpkeep(seedRosterConfig?.seedRosterUpkeep, appropriationPreset, countryId) ??
          seedRosterUpkeepFor(appropriationPreset, countryId),
      ])
    );
    const defenseSettingsFor = (countryId: CountryId) => {
      const positionId = DEFENSE_POSITION_BY_COUNTRY[countryId];
      return positionId ? (settingsById.get(`${countryId}_${positionId}`) ?? null) : null;
    };

    const defenceEraMaxGrade = maxTechTierForPreset(appropriationPreset);
    const defenceLiquidity = await defenceLiquidityRead;
    const defenceBoardReadiness = defenceBoardOn
      ? boardReadinessFor({
          countryIds: defenseCountryIds,
          budgetByCountry: defenseBudgetByCountry,
          arsenalByCountry: defenceArsenals,
          eraMaxGrade: defenceEraMaxGrade,
          liquidityByCountry: defenceLiquidity,
        })
      : new Map<string, { suppression: number }>();
    const readinessOps: AnyBulkWriteOperation<MilitaryUnit>[] = [];
    const appropriationResults = await Promise.allSettled(
      [...defenseUnitsByCountry].flatMap(([cid, units]) => {
        const budget = defenseBudgetByCountry.get(cid);
        if (!budget || (budget.defenseAppropriation?.accruedThroughTurn ?? -1) >= currentTurn)
          return [];
        return [
          applyDefenseAppropriation(
            db,
            cid,
            currentTurn,
            appropriationPreset,
            units,
            defenceBoardReadiness.get(cid)?.suppression ?? 0,
            {
              settings: defenseSettingsFor(cid),
              budget,
              seedRosterUpkeep: seedUpkeepByCountry.get(cid) ?? 0,
              readinessOps,
            }
          ),
        ];
      })
    );
    if (readinessOps.length > 0) {
      await militaryUnitsCollection(db).bulkWrite(readinessOps, { ordered: false });
    }
    for (const result of appropriationResults) {
      if (result.status === "rejected") throw result.reason;
    }
    // Persist the suppression the drift above used, so every reader that projects readiness
    // outside the turn loop quotes the same target. One write for the whole sweep; the
    // conflict record is the reason this cannot be recomputed at read time.
    const suppressionOps = defenceBoardOn
      ? defenseCountryIds.flatMap((cid) => {
          const budget = defenseBudgetByCountry.get(cid);
          const suppression = defenceBoardReadiness.get(cid)?.suppression ?? 0;
          if (!budget || budget.defenseAppropriation?.arsenalSuppression === suppression) return [];
          return [
            {
              updateOne: {
                filter: { countryId: cid },
                update: { $set: { "defenseAppropriation.arsenalSuppression": suppression } },
              },
            },
          ];
        })
      : [];
    if (suppressionOps.length > 0) {
      await (await getFederalBudgetCollection(db)).bulkWrite(suppressionOps, { ordered: false });
    }

    // 4a-iv. Defence industry - active contracts deliver what their plants produced into the
    // national arsenal, paid for out of the appropriation accrued immediately above; then the
    // arsenal refits whatever is under-equipped.
    //
    // Delivery MUST follow the accrual: it spends the balance that step just credited, and
    // procurement has no overdraft, so running it first would stall every contract on turn one
    // of a fresh world. Refit follows delivery for the same reason - materiel has to arrive
    // before it can be issued.
    //
    // Same reach as the sweep above and as reinforcement: every country with units.
    const contractCountries = new Set(activeContracts.map((contract) => contract.countryId));
    const nuclearCountries = new Set(nuclearPrograms.map((program) => program._id));
    const covertCountries = new Set(
      covertPrograms
        .filter((program) => (program.lastProcessedTurn ?? -1) < currentTurn)
        .map((program) => program._id)
    );
    await Promise.all(
      defenseCountryIds.map(async (cid) => {
        const delivery =
          defenceYear != null && contractCountries.has(cid)
            ? await applyDefenceDeliveries(db, cid, defenceYear, defenceEraMaxGrade, currentTurn, {
                hasActiveContracts: true,
                expectedWorldId,
              })
            : undefined;
        const units = defenseUnitsByCountry.get(cid) ?? [];
        const stock: Partial<Record<MilitaryUnit["domain"], number>> =
          defenceArsenals.get(cid)?.stock ?? {};
        const arms = planStateArmsProduction(cid, units, stock)
          ? await applyStateArmsProduction(db, cid, undefined, currentTurn, {
              hasEligibleWork: true,
              expectedWorldId,
            })
          : undefined;
        const receivedLots = (delivery?.lots ?? 0) > 0 || (arms?.lots ?? 0) > 0;
        const repairOrRefitUnits = units.filter(
          (unit) =>
            (receivedLots || (stock[unit.domain] ?? 0) > 0) && unitRefitLotsNeeded(unit) !== null
        );
        if (
          repairOrRefitUnits.some(
            (unit) =>
              (unit.domain === "naval" || unit.domain === "air") &&
              (unit.integrity ?? 100) <= FREE_REPAIR_CEILING.station
          )
        ) {
          await applyNavalRepair(db, cid, undefined, currentTurn, {
            hasEligibleWork: true,
            expectedWorldId,
          });
        }
        if (repairOrRefitUnits.some((unit) => (unitRefitLotsNeeded(unit) ?? 0) > 0)) {
          await applyDefenceRefit(db, cid, undefined, currentTurn, {
            hasEligibleWork: true,
            expectedWorldId,
          });
        }
        if (defenceYear != null && nuclearCountries.has(cid)) {
          await applyNuclearProduction(db, cid, defenceYear, currentTurn, {
            defenceProcurementPaused: defenceGameState?.defenceProcurementPaused,
            hasActiveProgram: true,
          });
        }
        if (covertCountries.has(cid)) await applyCovertNuclearTurn(db, cid, currentTurn, true);
      })
    );

    // 4a-v. The defence requirements board. Runs after deliveries so it prices the arsenal
    // the sweep just changed, and after the appropriation accrued, so a country that cannot
    // afford an order does not post one. The budgets are already read above; passing them in
    // avoids one identical query per country per turn.
    if (defenceYear != null) {
      if (defenceBoardOn)
        await refreshDefenceBoards(db, {
          countryIds: Object.keys(DEFENSE_POSITION_BY_COUNTRY),
          turn: currentTurn,
          year: defenceYear,
          eraMaxGrade: defenceEraMaxGrade,
          budgetByCountry: defenseBudgetByCountry,
          enabled: defenceBoardOn,
          arsenalByCountry: defenceArsenals,
          liquidityByCountry: defenceLiquidity,
        });
      await settleBoardLateFees(db, currentTurn);
    }

    // Yearly doctrine-point income. Same reach as the appropriation sweep: every
    // country in the defense map, seat or not - points sit unused until a seat
    // exists, and a later-enabled seat must not start from a frozen 12.
    const doctrineStartYear = defenceGameState?.startingYear;
    await Promise.all([
      defenceYear != null && doctrineStartYear != null
        ? settleAllDoctrineIncome(db, defenseCountryIds, doctrineStartYear, defenceYear)
        : Promise.resolve(),
      Promise.all(
        defenseCountryIds.map((cid) => {
          if (!DEFENSE_POSITION_BY_COUNTRY[cid]) {
            return Promise.resolve();
          }
          ensureCountry(cid);
          return applyMilitaryForceEffects(
            db,
            cid,
            sourceBucket(cid, "military"),
            appropriationPreset,
            defenseUnitsByCountry.get(cid) ?? [],
            defenseBudgetByCountry.get(cid) ?? null,
            {
              settings: defenseSettingsFor(cid),
              seedRosterUpkeep: seedUpkeepByCountry.get(cid) ?? 0,
            }
          );
        })
      ),
    ]);

    // 4b-ii. Resolve declared theater offensives (Conflicts). Declarations made on an
    // earlier turn resolve now against the target's real units, persisting outcomes to
    // both nations' live units + reports.
    await resolveBattleDeclarations(db, currentTurn);

    const generalTenureResult = Promise.allSettled([
      processGeneralTenure(db, currentTurn, expectedWorldId),
    ]).then(([result]) => result);
    try {
      await (async () => {
        // 4b-ii-a. Resolve proxy wars pinned at a pole for three turns. Runs AFTER battles
        // so a front pushed off the pole this turn has cleared its stamp.
        //
        // Must be a turn step, not a check inside `applyOccupation`: once pinned at 100
        // the front cannot move, so nothing would re-enter it and the timer would never
        // fire.
        await resolveColdWarHolds(db, currentTurn, expectedWorldId);
        // 4b-ii-a-i. Finish non-proxy wars that reached a pole before their 24-turn
        // minimum and still hold it now. This runs after battles for the same reason as
        // the proxy hold sweep: a counterattack this turn must clear the pole first.
        await resolveMatureWarPoles(db, currentTurn);
        // 4b-ii-a-ii. White-peace any won war whose dictate window has lapsed. A real
        // sweep rather than lazy expiry: nothing forces a victor to open the conflict
        // document, so a window nobody answered would leave the war frozen for ever with
        // both rosters already stood down.
        await resolvePeaceWindows(db, currentTurn, expectedWorldId);
      })();
    } catch (error) {
      await generalTenureResult;
      throw error;
    }

    // 4b-ii-a-iii. Report every war that has settled since the last tick. Reached from
    // a STAMP rather than from the command that settled the war: both roads to a
    // settlement are request paths, and a news post made from a request would put a
    // network call on a player's request and fire again on a retry.
    deferAfterTurn("ministerialOrders:warWire", async () => {
      await emitWarWire(db, currentTurn);
    });

    // 4b-ii-b. Tenure skill points for commissioned generals. Placed AFTER battle
    // resolution so a general promoted by this turn's fighting is already at their new
    // level when tenure pays out, and the two grants never race for the same profile
    // write. Country-agnostic - every corps accrues, whether or not it fought.

    // 4b-iii. Replacement flow: regenerate each nation's manpower pool and top up
    // under-strength units. Runs AFTER battle resolution so the turn reads fight →
    // losses → rebuild - a formation mauled above starts rebuilding here, in place,
    // still under its own general. Deliberately covers EVERY country, not just those
    // with a defense seat - simulated nations must sustain their forces too.
    const defenseLawLeversByCountry = new Map<string, Partial<LawLevers>>();
    for (const [cid, budget] of defenseBudgetByCountry) {
      if (budget.lawLevers) defenseLawLeversByCountry.set(cid, budget.lawLevers);
    }
    const [tenureResult] = await Promise.all([
      generalTenureResult,
      reinforceCountries(
        db,
        defenseCountryIds,
        populationByCountry,
        currentTurn,
        expectedWorldId,
        defenseLawLeversByCountry
      ),
    ]);
    if (tenureResult?.status === "rejected") throw tenureResult.reason;

    const [domesticResult, poolResult] = await domesticWork;
    if (domesticResult.status === "rejected") throw domesticResult.reason;
    if (poolResult.status === "rejected") throw poolResult.reason;
    const actionsRegenerated = poolResult.value;
    for (const [countryId, sources] of Object.entries(domesticByCountry)) {
      Object.assign((effectsByCountry[countryId] ??= {}), sources);
    }

    // 5. Apply all accumulated effects to region metrics, per country
    const macroMetricsBulkOps: AnyBulkWriteOperation<StateMetrics>[] = [];

    const politicalContributionOps: AnyBulkWriteOperation<PoliticalCabinetContributionDoc>[] = [];
    for (const [countryId, sourceBuckets] of Object.entries(effectsByCountry)) {
      const bucket = mergedBucket(sourceBuckets);
      const stateIds = stateIdsByCountry.get(countryId) ?? [];

      for (const stateId of stateIds) {
        const combinedEffects: Record<string, number> = { ...bucket.national };
        if (bucket.regional[stateId]) {
          for (const [metric, modifier] of Object.entries(bucket.regional[stateId])) {
            combinedEffects[metric] = (combinedEffects[metric] ?? 0) + modifier;
          }
        }

        if (Object.keys(combinedEffects).length === 0) continue;

        const macroInc: Record<string, number> = {};
        for (const [metricPath, modifier] of Object.entries(combinedEffects)) {
          if (!isMacroMetricPath(metricPath)) continue;
          const boosted = modifier * CABINET_EFFECT_STRENGTH;
          const capped = Math.max(
            -MAX_PER_METRIC_MODIFIER_PER_TURN,
            Math.min(MAX_PER_METRIC_MODIFIER_PER_TURN, boosted)
          );
          macroInc[`${metricPath}.value`] = capped * modifierSpanScale(metricPath);
        }

        if (Object.keys(macroInc).length > 0) {
          macroMetricsBulkOps.push({
            updateOne: {
              filter: { _id: stateId },
              update: { $inc: macroInc },
            },
          });
        }
      }

      if (isPoliticalApprovalCountry(countryId)) {
        const sources: Record<string, CabinetSourceContribution> = {};
        let politicalContribution: Record<string, number> = {};
        const regionalPolitical: Record<string, Record<string, number>> = {};
        for (const [source, sourceEffects] of Object.entries(sourceBuckets)) {
          if (!sourceEffects) continue;
          const contribution = addContributions(
            mapCabinetDeltasToPolitical(sourceEffects.national),
            sourceEffects.politicalDirect ?? {}
          );
          const regional = mapRegionalCabinetDeltasToPolitical(sourceEffects.regional);
          if (Object.keys(contribution).length === 0 && Object.keys(regional).length === 0)
            continue;
          sources[source] = { contribution, regional };
          politicalContribution = addContributions(politicalContribution, contribution);
          for (const [regionId, deltas] of Object.entries(regional)) {
            regionalPolitical[regionId] = addContributions(
              regionalPolitical[regionId] ?? {},
              deltas
            );
          }
        }
        politicalContributionOps.push({
          updateOne: {
            filter: { _id: countryId },
            update: {
              $set: {
                countryId,
                contribution: politicalContribution,
                regional: regionalPolitical,
                sources,
                approvalPoints: cabinetApprovalPoints(
                  bucket,
                  (id) =>
                    (populationByState.get(id) ?? 0) /
                    Math.max(1, populationByCountry.get(countryId) ?? 0)
                ),
                turn: currentTurn,
              },
            },
            upsert: true,
          },
        });
      }
    }

    const pressureByBank: Record<string, number> = {};
    for (const [cid, pressure] of Object.entries(policyInflationByCountry)) {
      const bankId = getBankId(cid as CountryId);
      pressureByBank[bankId] = (pressureByBank[bankId] ?? 0) + pressure;
    }
    await finishTasks([
      politicalContributionOps.length > 0
        ? getPoliticalCabinetContributionCollection(db).bulkWrite(politicalContributionOps, {
            ordered: false,
          })
        : Promise.resolve(),
      macroMetricsBulkOps.length > 0
        ? macroMetricsCollection(db).bulkWrite(macroMetricsBulkOps, { ordered: false })
        : Promise.resolve(),
      (async () => {
        const ops = allBanks.flatMap((bank) => {
          const pressure = pressureByBank[bank._id] ?? 0;
          return (bank.policyInflationPressure ?? 0) === pressure
            ? []
            : [
                {
                  updateOne: {
                    filter: { _id: bank._id },
                    update: { $set: { policyInflationPressure: pressure } },
                  },
                },
              ];
        });
        if (ops.length > 0) await centralBanksCollection(db).bulkWrite(ops, { ordered: false });
      })(),
    ]);

    return {
      ordersExpired,
      ordersActive: activeOrders.length,
      settingsApplied,
      actionsRegenerated,
    };
  } finally {
    await domesticWork;
  }
}

/** Check replacements against the roster left by the battle and peace sweeps. */
async function reinforceCountries(
  db: Db,
  countryIds: CountryId[],
  populationByCountry: Map<string, number>,
  turn: number,
  expectedWorldId?: string,
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
): Promise<void> {
  const [units, pools, stances] = await Promise.all([
    militaryUnitsCollection(db)
      .find(
        { countryId: { $in: countryIds } },
        { projection: { countryId: 1, domain: 1, type: 1, personnel: 1, vet: 1, xp: 1 } }
      )
      .toArray(),
    getNationalManpowerCollection(db)
      .find({ countryId: { $in: countryIds } }, { projection: { countryId: 1, pool: 1, mode: 1 } })
      .toArray(),
    loadReinforcementStances(db, countryIds),
  ]);
  const poolByCountry = new Map(pools.map((pool) => [pool.countryId, pool]));
  const unitsByCountry = new Map<CountryId, MilitaryUnit[]>();
  for (const unit of units) {
    const roster = unitsByCountry.get(unit.countryId) ?? [];
    roster.push(unit);
    unitsByCountry.set(unit.countryId, roster);
  }
  await Promise.all(
    countryIds.map((countryId) => {
      const population = populationByCountry.get(countryId) ?? 0;
      const stance = stances.get(countryId);
      if (!stance) return;
      const lawManpowerMult = lawLever(lawLeversByCountry?.get(countryId), "manpowerPoolMult");
      return applyReinforcement(
        db,
        countryId,
        undefined,
        turn,
        {
          population,
          expectedWorldId,
          hasEligibleWork: hasReinforcementWork(
            population,
            stance,
            poolByCountry.get(countryId),
            unitsByCountry.get(countryId) ?? [],
            lawManpowerMult
          ),
          lawLeversByCountry,
        },
        lawLeversByCountry
      );
    })
  );
}
