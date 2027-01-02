/**
 * Metric owners publish live cohort and economic readings, with funded linked
 * estimates where household and service ledgers do not exist. Legacy political
 * scores never stand in for owned healthcare access.
 */
import { inheritedCalibrationRegion } from "./rules/conversionCalibration";
import { metricHistoryDue } from "./rules/history";
import { preferredNationalMetricWeight } from "./rules/nationalAggregation";
import type { Db } from "mongodb";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import { getGdpAnchorRate } from "@/lib/currency/gdpAnchorRate";
import { commodityTradeBalance } from "./rules/tradeOwner";
import { loadTurnoutReadings } from "./loadTurnoutReadings";
import {
  openingGrossPurchasingInputs1991,
  openingLifeCalibration1991,
  openingHouseholdCalibration1991,
} from "./openingSeed1991";
import { prepareCalibratedHouseholds } from "./rules/calibratedHouseholdCohorts";
import { prepareCalibratedHousing } from "./rules/calibratedHousing";
import { fiscalOwnerReadings } from "./rules/fiscalOwner";
import { nationalForceReadiness } from "./rules/forceReadiness";
import { provisionalRealPurchasingPower } from "./rules/realPurchasingPower";
import { dueResetMetricIds } from "./rules/refresh";
import {
  driftProxyValue,
  policyDriftTarget,
  POLICY_DRIFT_RATE_PER_TURN,
} from "./rules/policyDrift";
import { linkedOutcomeTargets } from "./rules/linkedOutcomes";
import { productivityBasis, productivityGrowth } from "./rules/productivity";
import { compatibleConditionChange, gameplayMetricPressure } from "./rules/gameplayDrivers";
import { marketServicePressure } from "./rules/marketServices";
import { resetMetricConditionScore } from "./conditionScore";
import { demographicRates } from "./rules/demographicMeasurement";
import { ownedHealthAccess } from "./rules/ownedHealthAccess";
import { loadResetPolicyPressure } from "./loadPolicyPressure";
import { primaryMetricById } from "./catalog";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { ResetMetricSnapshot } from "./rules/snapshot";
import type { MetricOwnerTurnReadingsByBoard } from "./refreshTurn";
import { addConditionPressure } from "./rules/policyPressure";
import { loadMetricLawDelivery } from "./loadLawDelivery";
import { householdPublication, HOUSEHOLD_PUBLICATION_IDS } from "./rules/householdPublication";
import { housingPublication, HOUSING_PUBLICATION_IDS } from "./rules/housingPublication";
import { produceHouseholdSource } from "./rules/produceHouseholdSource";
import type { HouseholdProductionStatus } from "./rules/householdSources";
import { modelHouseholdIncome } from "./rules/modelHouseholdIncome";
import { resolveRegionalBudgetCadence } from "@/simulation/phases/regionalBudgetCadence";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { militaryUnitsCollection } from "@/lib/db/repositories/militaryUnits";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";

let openingCalibrationCache: {
  gross: ReturnType<typeof openingGrossPurchasingInputs1991>;
  life: ReturnType<typeof openingLifeCalibration1991>;
} | null = null;

function openingCalibration() {
  return (openingCalibrationCache ??= {
    gross: openingGrossPurchasingInputs1991(),
    life: openingLifeCalibration1991(),
  });
}

const DIRECT_ECONOMIC_OWNERS = [
  ["01", "unemploymentRate"],
  ["03", "povertyRate"],
  ["05", "gdpGrowth"],
  ["06", "productivityGrowth"],
] as const;

const FAIL_CLOSED_OWNER_IDS = new Set([
  "01",
  "03",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "16",
  "18",
  "20",
  "54",
  "55",
  "56",
  "57",
]);

export async function collectResetMetricOwnerReadings(
  db: Db,
  boards: readonly ResetMetricSnapshot[],
  turn: number,
  year?: number
): Promise<MetricOwnerTurnReadingsByBoard> {
  const { gross: openingGross, life: openingLife } = openingCalibration();
  const regionalIds = boards
    .filter((board) => board.scope === "regional")
    .map((board) => board.regionId!);
  const countryIds = [...new Set(boards.map((board) => board.countryId))];
  const readinessDue = boards.some(
    (board) =>
      board.scope === "national" && dueResetMetricIds(board, turn, false, false).includes("57")
  );
  const [macro, budgets, units, trade, states, world] = await Promise.all([
    macroMetricsCollection<MacroMetricsDoc>(db)
      .find(
        { _id: { $in: regionalIds } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            "economic.medianIncome.value": 1,
            "economic.costOfLiving.value": 1,
            "economic.unemploymentRate.value": 1,
            "economic.povertyRate.value": 1,
            "economic.gdpGrowth.value": 1,
            "economic.productivityGrowth.value": 1,
            "economic.tradeBalance.value": 1,
            resetCohortReading: 1,
            labourEmployment: 1,
            labourProductivity: 1,
          },
        }
      )
      .toArray(),
    federalBudgetCollection(db)
      .find(
        { countryId: { $in: countryIds } },
        {
          projection: {
            countryId: 1,
            gdp: 1,
            "revenue.total": 1,
            "spending.total": 1,
            "economicFactors.inflationRate": 1,
            "debt.principal": 1,
            householdResourceControl: 1,
            taxRates: 1,
          },
        }
      )
      .toArray(),
    readinessDue
      ? militaryUnitsCollection(db)
          .find(
            { countryId: { $in: countryIds } },
            {
              projection: {
                countryId: 1,
                basePower: 1,
                readiness: 1,
                integrity: 1,
                supply: 1,
                readyAtTurn: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    tradeFlowSnapshotsCollection(db)
      .find({ turn }, { projection: { turn: 1, national: 1 } })
      .toArray(),
    statesCollection(db)
      .find(
        { _id: { $in: regionalIds }, countryId: { $in: countryIds } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            population: 1,
            gdp: 1,
            workingAgePopulation: 1,
            votingEligiblePopulation: 1,
          },
        }
      )
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { preset: 1 } }),
  ]);
  const [turnout, serviceMarkets] = await Promise.all([
    loadTurnoutReadings(db, {
      turn,
      sourceTurn: Math.min(...boards.map((b) => b.sourceTurn)),
      afterTurn: regionalIds.length
        ? Math.min(
            ...boards
              .filter((board) => board.scope === "regional")
              .map((board) => board.observations["51"]?.observedAtTurn ?? board.sourceTurn)
          )
        : turn,
      countries: countryIds,
      states,
    }),
    commodityPricesCollection(db)
      .find(
        {
          commodity: {
            $in: ["healthcare_services", "energy", "food", "coal", "oil", "natural_gas"],
          },
          turn,
        },
        {
          projection: {
            _id: 0,
            commodity: 1,
            turn: 1,
            ...Object.fromEntries(
              regionalIds.flatMap((id) => [
                [`stateDemand.${id}`, 1],
                [`stateDeliveredSupply.${id}`, 1],
              ])
            ),
          },
        }
      )
      .toArray(),
  ]);
  const stateById = new Map(states.map((s) => [s._id, s]));
  const automaticCountries = countryIds.filter(
    (country) =>
      world?.preset === "1991-default" &&
      ["US", "UK", "JP"].includes(country) &&
      boards.some(
        (b) =>
          b.countryId === country &&
          b.scope === "national" &&
          !b.householdSource &&
          !b.householdReference &&
          !b.householdCurrentState &&
          !b.householdIncomeModel
      )
  );
  const laws =
    automaticCountries.length ||
    boards.some(
      (b) =>
        b.scope === "national" &&
        (b.householdSource ||
          b.housingSource ||
          b.householdReference ||
          b.householdCurrentState ||
          b.householdIncomeModel)
    )
      ? await loadMetricLawDelivery(db, {
          worldId: boards[0]!.worldId,
          turn,
          countryIds,
          regions: boards
            .filter((b) => b.scope === "regional")
            .map((b) => ({ _id: b.regionId!, countryId: b.countryId })),
        })
      : undefined;
  const pressurePromise = loadResetPolicyPressure(db, {
    worldId: boards[0]!.worldId,
    boards,
    turn,
    laws,
  });
  // Only calibrated model countries need this one batched statutory-rate read.
  const automaticPacks = new Map(
    automaticCountries.map((countryId) => [
      countryId,
      prepareCalibratedHouseholds({
        worldId: boards[0]!.worldId,
        countryId,
        preset: world?.preset ?? "",
        regionIds: boards
          .filter((b) => b.scope === "regional" && b.countryId === countryId)
          .map((b) => b.regionId!),
        calibration: openingHouseholdCalibration1991(countryId),
        programs: laws?.programs ?? [],
      }),
    ])
  );
  const modeledCountryIds = [
    ...new Set([
      ...automaticCountries,
      ...boards
        .filter((b) => b.scope === "national" && b.householdIncomeModel)
        .map((b) => b.countryId),
    ]),
  ];
  const modeledRegionalTaxesPromise = modeledCountryIds.length
    ? stateBudgetsCollection(db)
        .find(
          { _id: { $in: regionalIds }, countryId: { $in: modeledCountryIds } },
          { projection: { _id: 1, countryId: 1, taxRates: 1 } }
        )
        .toArray()
    : Promise.resolve([]);
  // UK and JP regional tax owners publish annual assessments, not StateBudget rates.
  const cohortRegionalBudgetsPromise = automaticCountries.some(
    (c) => !countryHasFeature("usSeeds", c)
  )
    ? regionalBudgetsCollection(db)
        .find(
          {
            _id: { $in: regionalIds },
            countryId: { $in: automaticCountries.filter((c) => !countryHasFeature("usSeeds", c)) },
          },
          {
            projection: {
              _id: 1,
              countryId: 1,
              turn: 1,
              councilTaxRevenue: 1,
              residentTaxRevenue: 1,
              fixedAssetTaxRevenue: 1,
            },
          }
        )
        .toArray()
    : Promise.resolve([]);
  const [pressureByBoard, modeledRegionalTaxes, cohortRegionalBudgets] = await Promise.all([
    pressurePromise,
    modeledRegionalTaxesPromise,
    cohortRegionalBudgetsPromise,
  ]);
  const taxesByRegion = new Map(modeledRegionalTaxes.map((r) => [r._id, r]));
  const cohortTaxByRegion = new Map(cohortRegionalBudgets.map((r) => [r._id, r]));
  const regionalTaxCadence = resolveRegionalBudgetCadence();
  const macroByRegion = new Map(macro.map((r) => [r._id, r]));
  const productionByCountry = new Map(
    countryIds.map((countryId) => {
      const stored = boards.find((b) => b.countryId === countryId && b.scope === "national");
      const pack = automaticPacks.get(countryId);
      const national = pack?.model
        ? { ...stored, householdIncomeModel: pack.model, householdReference: pack.reference }
        : stored;
      const modeled = national?.householdIncomeModel
        ? modelHouseholdIncome({
            worldId: boards[0]!.worldId,
            countryId,
            turn,
            year: year ?? NaN,
            preset: world?.preset ?? "",
            reference: national.householdReference,
            model: national.householdIncomeModel,
            nationalTaxes: budgets.find((b) => b.countryId === countryId)?.taxRates,
            activity: boards
              .filter((b) => b.scope === "regional" && b.countryId === countryId)
              .map((b) => {
                const state = stateById.get(b.regionId!);
                const tax = taxesByRegion.get(b.regionId!);
                const regionalBudget = cohortTaxByRegion.get(b.regionId!);
                return {
                  regionId: b.regionId!,
                  output: state?.gdp ?? NaN,
                  population: state?.population ?? NaN,
                  costOfLiving:
                    macroByRegion.get(b.regionId!)?.economic?.costOfLiving?.value ?? NaN,
                  regionalTaxes: tax?.countryId === countryId ? tax.taxRates : undefined,
                  ...(pack?.model && !countryHasFeature("usSeeds", countryId)
                    ? {
                        annualHouseholdLevy:
                          regionalBudget?.countryId === countryId &&
                          Number.isSafeInteger(regionalBudget.turn) &&
                          regionalBudget.turn > 0 &&
                          regionalBudget.turn <= turn &&
                          turn - regionalBudget.turn < regionalTaxCadence
                            ? countryId === COUNTRY_CONFIGS.UK.id
                              ? regionalBudget.councilTaxRevenue
                              : (regionalBudget.residentTaxRevenue ?? NaN) +
                                (regionalBudget.fixedAssetTaxRevenue ?? NaN)
                            : NaN,
                      }
                    : {}),
                };
              }),
          })
        : undefined;
      const current = modeled ? modeled.current : national?.householdCurrentState;
      const populationMatches = current?.regions.every((region) => {
        const state = stateById.get(region.regionId);
        return state?.countryId === countryId && state.population >= region.householdResidents;
      });
      return [
        countryId,
        pack?.gaps.length || modeled?.gaps.length
          ? {
              evaluatedAtTurn: turn,
              path: "legacy" as const,
              gaps: pack?.gaps.length ? pack.gaps : modeled!.gaps,
              source: undefined,
            }
          : produceHouseholdSource({
              worldId: boards[0]!.worldId,
              countryId,
              turn,
              year: year ?? NaN,
              regionIds: boards
                .filter((b) => b.countryId === countryId && b.scope === "regional")
                .map((b) => b.regionId!),
              reference: national?.householdReference,
              current: populationMatches ? current : undefined,
              fiscalControls: modeled
                ? modeled.fiscalControls
                : budgets.find((b) => b.countryId === countryId)?.householdResourceControl,
              programs: laws?.programs ?? [],
              settlements: laws?.settlements ?? new Map(),
            }),
      ] as const;
    })
  );
  const householdSourceByCountry = new Map(
    countryIds.map((countryId) => {
      const national = boards.find((b) => b.countryId === countryId && b.scope === "national");
      const production = productionByCountry.get(countryId)!;
      // A failed new source cannot fall back to a stale externally prepared source.
      return [
        countryId,
        national?.householdReference ||
        national?.householdCurrentState ||
        national?.householdIncomeModel ||
        automaticPacks.has(countryId)
          ? production.source
          : national?.householdSource,
      ] as const;
    })
  );
  const productionStatusByCountry = new Map<string, HouseholdProductionStatus>();
  const householdByRegion = new Map(
    countryIds.flatMap((countryId) => {
      const regions = boards.filter((b) => b.countryId === countryId && b.scope === "regional");
      const result = householdPublication({
        worldId: boards[0]!.worldId,
        countryId,
        turn,
        regionIds: regions.map((b) => b.regionId!),
        source: householdSourceByCountry.get(countryId),
        programs: laws?.programs ?? [],
        settlements: laws?.settlements ?? new Map(),
      });
      const production = productionByCountry.get(countryId)!;
      productionStatusByCountry.set(
        countryId,
        result.size === regions.length && regions.length > 0
          ? { evaluatedAtTurn: turn, path: "produced", gaps: [] }
          : {
              evaluatedAtTurn: turn,
              path: "legacy",
              gaps:
                production.path === "produced"
                  ? ["publication-reconciliation-failed"]
                  : production.gaps,
            }
      );
      // Adoption is country-wide. Missing later inputs freeze the adopted definition
      // with its old measurement date, never silently revert it to a gross-income proxy.
      const adopted = regions.some((b) =>
        HOUSEHOLD_PUBLICATION_IDS.some((id) => b.observations[id]?.definitionVersion === 2)
      );
      return regions.map(
        (b) =>
          [
            b._id,
            result.get(b.regionId!) ??
              (adopted
                ? Object.fromEntries(
                    HOUSEHOLD_PUBLICATION_IDS.map((id) => [id, b.observations[id]!])
                  )
                : {}),
          ] as const
      );
    })
  );
  const housingCandidates = countryIds.filter(
    (country) =>
      !boards.find((b) => b.countryId === country && b.scope === "national")?.housingSource &&
      householdSourceByCountry.get(country)?.calibration
  );
  const constructionMarket = housingCandidates.length
    ? await commodityPricesCollection(db).findOne(
        { commodity: "construction_services", turn },
        {
          projection: {
            commodity: 1,
            turn: 1,
            ...Object.fromEntries(regionalIds.map((id) => [`stateSupply.${id}`, 1])),
          },
        }
      )
    : null;
  const housingStatusByCountry = new Map<string, HouseholdProductionStatus>();
  const housingByRegion = new Map(
    countryIds.flatMap((countryId) => {
      const national = boards.find((b) => b.countryId === countryId && b.scope === "national");
      const regions = boards.filter((b) => b.countryId === countryId && b.scope === "regional");
      const priorStates = new Map(
        regions.flatMap((b) => (b.housingState ? [[b.regionId!, b.housingState] as const] : []))
      );
      const generated = !national?.housingSource
        ? prepareCalibratedHousing({
            worldId: boards[0]!.worldId,
            countryId,
            preset: world?.preset ?? "",
            turn,
            reference: automaticPacks.get(countryId)?.reference ?? national?.householdReference,
            households: householdSourceByCountry.get(countryId),
            priorStates,
            construction: regions.map((b) => ({
              regionId: b.regionId!,
              population: stateById.get(b.regionId!)?.population ?? NaN,
              turn: constructionMarket?.turn ?? NaN,
              crewDays: constructionMarket?.stateSupply?.[b.regionId!] ?? NaN,
            })),
            programs: laws?.programs ?? [],
            settlements: laws?.settlements ?? new Map(),
          })
        : undefined;
      const source = national?.housingSource ?? generated?.source;
      const populationMatches = source?.regions.every((r) => {
        const state = stateById.get(r.regionId);
        return state?.countryId === countryId && state.population === r.flow.population;
      });
      const result = housingPublication({
        worldId: boards[0]!.worldId,
        countryId,
        turn,
        regionIds: regions.map((b) => b.regionId!),
        source: populationMatches ? source : undefined,
        householdSource: householdSourceByCountry.get(countryId),
        householdReadings: new Map(
          regions.map((b) => [b.regionId!, householdByRegion.get(b._id) ?? {}])
        ),
        priorStates,
        programs: laws?.programs ?? [],
        settlements: laws?.settlements ?? new Map(),
      });
      housingStatusByCountry.set(countryId, {
        evaluatedAtTurn: turn,
        path: result.size === regions.length && regions.length > 0 ? "produced" : "legacy",
        gaps:
          result.size === regions.length && regions.length > 0
            ? []
            : generated?.gaps.length
              ? generated.gaps
              : ["housing-publication-reconciliation-failed"],
      });
      const adopted = regions.some((b) =>
        HOUSING_PUBLICATION_IDS.some((id) => b.observations[id]?.definitionVersion === 2)
      );
      return regions.map(
        (b) =>
          [
            b._id,
            result.get(b.regionId!) ?? {
              state: undefined,
              updates: adopted
                ? Object.fromEntries(HOUSING_PUBLICATION_IDS.map((id) => [id, b.observations[id]!]))
                : {},
            },
          ] as const
      );
    })
  );
  const scoreYear = year ?? 1991 + Math.floor((turn - 1) / TURNS_PER_YEAR);
  // All country members must publish the same definition/window, including a
  // partially completed bulk retry. Never certify a half-migrated country.
  for (const countryId of countryIds) {
    const regions = boards.filter((b) => b.countryId === countryId && b.scope === "regional");
    for (const [ids, readings] of [
      [
        HOUSEHOLD_PUBLICATION_IDS,
        new Map(regions.map((b) => [b._id, householdByRegion.get(b._id) ?? {}])),
      ],
      [
        HOUSING_PUBLICATION_IDS,
        new Map(regions.map((b) => [b._id, housingByRegion.get(b._id)?.updates ?? {}])),
      ],
    ] as const) {
      for (const id of ids) {
        const candidates = regions.map((b) => readings.get(b._id)?.[id]);
        if (
          candidates.some((o) => o?.definitionVersion === 2) &&
          candidates.some((o) => o?.definitionVersion !== 2)
        )
          throw new Error("Cannot publish a partial country definition migration");
        for (const board of regions.filter((b) => b.asOfTurn === turn)) {
          const prior = board.observations[id],
            candidate = readings.get(board._id)?.[id];
          if (prior?.definitionVersion !== 2 && candidate?.definitionVersion !== 2) continue;
          const receipt = (o: typeof prior | undefined) =>
            JSON.stringify(
              o && [o.value, o.unit, o.definitionVersion, o.observedAtTurn, o.countryBasis]
            );
          if (receipt(prior) !== receipt(candidate))
            throw new Error("Metric source changed during partial country replay");
        }
      }
    }
  }
  const macroById = new Map(macro.map((row) => [String(row._id), row]));
  const productivityReady = new Set(
    countryIds.filter((countryId) => {
      const regions = boards.filter((b) => b.countryId === countryId && b.scope === "regional");
      return (
        regions.length > 0 &&
        regions.every((b) => {
          const row = macroById.get(b.regionId!);
          return (
            row?.countryId === countryId &&
            productivityBasis(row.labourProductivity)?.endTurn === turn
          );
        })
      );
    })
  );
  const budgetByCountry = new Map(budgets.map((row) => [row.countryId, row]));
  const unitsByCountry = new Map(
    countryIds.map((countryId) => [countryId, units.filter((unit) => unit.countryId === countryId)])
  );
  return Object.fromEntries(
    boards.map((board) => {
      // The demographic phase runs each turn. A missing current-turn receipt
      // must leave the cohort observation due, not silently defer it forever.
      const cohortDue = board.scope === "regional";
      const event = board.regionId ? turnout.get(board.regionId) : undefined;
      const electionDue = Boolean(
        event && event.turn > (board.observations["51"]?.observedAtTurn ?? board.sourceTurn)
      );
      const dueIds = dueResetMetricIds(board, turn, cohortDue, electionDue);
      const due = new Set(dueIds);
      const updates: Record<string, ResetMetricSnapshot["observations"][string]> = {};
      const state = board.regionId ? stateById.get(board.regionId) : undefined;
      const historyWeights =
        board.asOfTurn !== turn &&
        metricHistoryDue(board.sourceTurn, turn) &&
        state &&
        Number.isFinite(state.population) &&
        state.population > 0
          ? Object.fromEntries(
              Object.keys(board.observations).map((id) => [
                id,
                preferredNationalMetricWeight(id, {
                  ...state,
                  regionId: state._id,
                  observations: board.observations,
                }).value,
              ])
            )
          : undefined;
      if (board.asOfTurn === turn)
        return [
          board._id,
          {
            updates: Object.fromEntries(dueIds.map((id) => [id, board.observations[id]!])),
            cohortDue,
            electionDue,
          },
        ];
      if (board.scope === "national") {
        const budget = budgetByCountry.get(board.countryId);
        const fiscal = fiscalOwnerReadings({
          gdp: budget?.gdp,
          revenue: budget?.revenue?.total,
          spending: budget?.spending?.total,
          debtPrincipal: budget?.debt?.principal,
          inflationRate: budget?.economicFactors?.inflationRate,
        });
        if (due.has("07") && fiscal.priceChange !== null) {
          updates["07"] = {
            ...board.observations["07"]!,
            value: fiscal.priceChange,
            status: "derived",
            source: "current federal budget price process",
            note: "Annual CPI change from the live price process, not a 0-100 score.",
          };
        }
        if (due.has("09") && fiscal.balanceToGdp !== null) {
          updates["09"] = {
            ...board.observations["09"]!,
            value: fiscal.balanceToGdp,
            status: "derived",
            source: "current national revenue less spending and GDP",
            note: "Annual budget balance as a share of current GDP.",
          };
        }
        if (due.has("10") && fiscal.debtToGdp !== null) {
          updates["10"] = {
            ...board.observations["10"]!,
            value: fiscal.debtToGdp,
            status: "derived",
            source: "current sovereign principal and GDP",
            note: "Outstanding sovereign principal as a share of current GDP.",
          };
        }
        if (due.has("57")) {
          const readiness = nationalForceReadiness(
            unitsByCountry.get(board.countryId) ?? [],
            turn,
            countryHasFeature("scoSeeds", board.countryId) ||
              countryHasFeature("walSeeds", board.countryId)
          );
          if (readiness !== null) {
            updates["57"] = {
              ...board.observations["57"]!,
              value: readiness,
              status: "derived",
              source: "current national military roster",
              note: "Power-weighted readiness after condition, supply, and operational-date checks.",
            };
          }
        }
      } else {
        if (electionDue && event)
          updates["51"] = {
            ...board.observations["51"]!,
            value: (100 * event.ballots) / event.eligible,
            status: "proxy",
            source: "latest completed election tally",
            note: "Counted ballots divided by current eligible residents. Historical tallies without a frozen register remain an electorate-denominator proxy; simultaneous offices are not added together.",
            observedAtTurn: event.turn,
            ratioBasis: { numerator: event.ballots, denominator: event.eligible },
          };
        if (due.has("08")) {
          const flows = trade.find((s) => s.turn === turn)?.national[board.countryId];
          const gdp = budgetByCountry.get(board.countryId)?.gdp;
          const value =
            flows && typeof gdp === "number"
              ? commodityTradeBalance({
                  exports: flows.exports,
                  imports: flows.imports,
                  annualGdpAnchor: gdp * getGdpAnchorRate(board.countryId, world?.preset),
                  turnsPerYear: TURNS_PER_YEAR,
                })
              : null;
          updates["08"] = {
            ...board.observations["08"]!,
            value: value ?? board.observations["08"]!.value,
            status: "proxy",
            source:
              value === null
                ? "retained trade observation: current cleared-flow ledger unavailable"
                : "current national cleared-commodity trade ledger",
            note:
              value === null
                ? "No current trade-flow receipt; this is not a newly measured balance."
                : "Annualized commodity exports less imports as a share of annual GDP. National scope repeated on regional boards; services and unmodeled external trade are not included.",
            observedAtTurn:
              value === null
                ? (board.observations["08"]?.observedAtTurn ?? board.sourceTurn)
                : turn,
          };
        }
        const candidateMacro = macroById.get(board.regionId!);
        const liveMacro =
          candidateMacro?.countryId === board.countryId ? candidateMacro : undefined;
        for (const [id, field] of DIRECT_ECONOMIC_OWNERS) {
          if (!due.has(id)) continue;
          if (id === "06") {
            const basis = productivityReady.has(board.countryId)
              ? productivityBasis(liveMacro?.labourProductivity)
              : null;
            const growth = basis?.endTurn === turn ? productivityGrowth([basis]) : null;
            if (growth !== null && basis) {
              updates[id] = {
                ...board.observations[id]!,
                value: growth,
                status: "proxy",
                observedAtTurn: turn,
                growthBasis: basis,
                source: "modeled real output per modeled hour worked",
                note: "Trailing 48-turn growth. Whole-economy real output and background plus corporate employment share the same window. Hours use a fixed country assumption, not recorded timecards. Funded policies affect output and employment through their owning systems, not a second headline bonus.",
              };
              continue;
            }
            if (board.observations[id]?.growthBasis) {
              updates[id] = board.observations[id]!;
              continue;
            }
          }
          const value = liveMacro?.economic?.[field]?.value;
          if (typeof value !== "number" || !Number.isFinite(value)) continue;
          // Output growth is the economy's current annual rate, the same reading the
          // budget shows. A retained trailing-window basis would pin an old value.
          const { growthBasis: _retiredBasis, ...carried } = board.observations[id]!;
          updates[id] = {
            ...carried,
            ...(id === "05" ? { observedAtTurn: turn } : {}),
            value,
            status: id === "03" || id === "06" ? "proxy" : "derived",
            source: `current regional economy engine: ${field}`,
            note:
              id === "05"
                ? "The economy's current annual real-growth rate, updated every turn. The budget's Real GDP growth reads the same figure. National growth is the GDP-weighted mean of regional rates. This is a game model, not observed national accounts."
                : id === "03"
                  ? "Share of people under the game's own modeled poverty line, driven by joblessness, inequality, crime and delivered relief. It is not the half-of-median-income measure used in published statistics, so it will not match real figures for a country and two countries should not be compared one for one."
                  : "Current model result, not a political-board score or an independently measured statistic.",
            ratioBasis:
              id === "01" &&
              liveMacro?.labourEmployment?.lastTurn === turn &&
              liveMacro.labourEmployment.laborForce > 0
                ? {
                    numerator: (value / 100) * liveMacro.labourEmployment.laborForce,
                    denominator: liveMacro.labourEmployment.laborForce,
                  }
                : undefined,
          };
        }
        if (due.has("02")) {
          const current = liveMacro;
          const opening =
            openingGross[
              inheritedCalibrationRegion(board.countryId, board.regionId!)
                .countryId as keyof typeof openingGross
            ]?.[inheritedCalibrationRegion(board.countryId, board.regionId!).regionId];
          const income = current?.economic?.medianIncome?.value;
          const basket = current?.economic?.costOfLiving?.value;
          if (
            (board.modeledOpening || opening) &&
            typeof income === "number" &&
            typeof basket === "number"
          ) {
            try {
              updates["02"] = {
                ...board.observations["02"]!,
                value: provisionalRealPurchasingPower({
                  currentGrossIncome: income,
                  currentBasketIndex: basket,
                }),
                status: "proxy",
                source: "game-calibrated gross household income and consumer basket",
                note: `Annual real household income in local currency at constant ${board.modeledOpening?.preset ?? "1991"} prices. Taxes and transfers are not yet included.`,
              };
            } catch {
              // The missing due reading is surfaced by the persistence shell.
            }
          }
        }
        const cohort = liveMacro?.resetCohortReading;
        if (cohort?.asOfTurn === turn) {
          const lifeCalibration =
            board.modeledOpening?.life ??
            openingLife[
              inheritedCalibrationRegion(board.countryId, board.regionId!)
                .countryId as keyof typeof openingLife
            ]?.[inheritedCalibrationRegion(board.countryId, board.regionId!).regionId];
          const measures = [
            [
              "20",
              cohort.mortality
                ? (demographicRates([cohort.mortality]) ?? cohort.periodLifeExpectancy)
                : typeof cohort.periodLifeExpectancy === "number" && lifeCalibration
                  ? lifeCalibration.openingYears +
                    cohort.periodLifeExpectancy -
                    lifeCalibration.modeledYears
                  : null,
              "Period life expectancy from this turn's age-specific mortality curve, calibrated to the world opening regional anchor.",
            ],
            [
              "54",
              cohort.populationGrowthAnnualized,
              "Annualized population change from this turn's realized births, deaths, and migration.",
            ],
            [
              "55",
              cohort.fertility
                ? (demographicRates([cohort.fertility]) ?? cohort.realizedTfr)
                : cohort.realizedTfr,
              "Realized fertility from births and the female age distribution, including service constraints.",
            ],
            [
              "56",
              cohort.dependencyBurden15To64,
              "Residents under 15 and 65 or older per 100 residents aged 15-64.",
            ],
          ] as const;
          for (const [id, value, note] of measures) {
            if (!due.has(id) || typeof value !== "number" || !Number.isFinite(value)) continue;
            updates[id] = {
              ...board.observations[id]!,
              value,
              status: "derived",
              source: "current single-year age and sex cohort flow",
              note,
              demographicBasis: undefined,
              ratioBasis: undefined,
              observedAtTurn: turn,
              ...(id === "20" && cohort.mortality
                ? {
                    demographicBasis: cohort.mortality,
                    note: "Period life table from the same age-specific mortality used by the cohort flow, including pandemic excess deaths. No additive display adjustment.",
                  }
                : {}),
              ...(id === "55" && cohort.fertility
                ? {
                    demographicBasis: cohort.fertility,
                    note: "Sum of annual births per woman at each maternal age. Service withdrawals reduce only the affected ages.",
                  }
                : {}),
              ...(id === "54" && cohort.populationBefore && cohort.populationAfter !== undefined
                ? {
                    ratioBasis: {
                      numerator:
                        (cohort.populationAfter - cohort.populationBefore) * TURNS_PER_YEAR,
                      denominator: cohort.populationBefore,
                    },
                  }
                : {}),
              ...(id === "56" && stateById.get(board.regionId!)?.population
                ? {
                    ratioBasis: {
                      numerator:
                        stateById.get(board.regionId!)!.population -
                        stateById.get(board.regionId!)!.population / (1 + value / 100),
                      denominator: stateById.get(board.regionId!)!.population / (1 + value / 100),
                    },
                  }
                : {}),
            };
          }
        }
      }
      // These v2 outcomes have no granular physical ledger yet. They carry
      // their opening value forward rather than reading the retired v1
      // political score, and funded law plus Cabinet pressure move them toward
      // settlement on each refresh. Deliberately labelled a game-calibrated
      // estimate so the UI never presents it as a fresh measurement. Owners
      // with live ledgers remain fail-closed.
      const pressure = { ...(pressureByBoard.get(board._id) ?? {}) };
      const regions =
        board.scope === "regional"
          ? [board.regionId!]
          : boards
              .filter((b) => b.scope === "regional" && b.countryId === board.countryId)
              .map((b) => b.regionId!);
      for (const [id, points] of Object.entries(
        marketServicePressure(serviceMarkets, regions, turn, board.scope === "national")
      ))
        pressure[id] = addConditionPressure(pressure[id], points);
      // T-1 published conditions break same-turn circular feedback. Current law
      // settlement remains T; measured owners above are never overwritten.
      if (board.scope === "regional")
        for (const [id, points] of Object.entries(gameplayMetricPressure(board, scoreYear)))
          pressure[id] = addConditionPressure(pressure[id], points);
      for (const id of dueIds) {
        if (updates[id] || FAIL_CLOSED_OWNER_IDS.has(id)) continue;
        const prior = board.observations[id];
        if (typeof prior?.value !== "number" || !Number.isFinite(prior.value)) continue;
        if (prior.definitionVersion === 2) {
          updates[id] = prior;
          continue;
        }
        // A partially completed bulk retry must not apply proxy drift twice.
        if (board.asOfTurn === turn) {
          updates[id] = prior;
          continue;
        }
        const metric = primaryMetricById(id);
        const openingValue = board.openingValues?.[id] ?? board.history?.[id]?.[0]?.value;
        const points = pressure[id] ?? 0;
        const value =
          metric && typeof openingValue === "number" && Number.isFinite(openingValue)
            ? driftProxyValue({
                metric,
                currentValue: prior.value,
                openingValue,
                pressure: points,
                countryId: board.countryId,
                year: scoreYear,
              })
            : prior.value;
        const moved = points !== 0 || value !== prior.value;
        updates[id] = {
          ...prior,
          value,
          status: "proxy",
          source: moved
            ? `game outcome owner: ${prior.owner}, funded policy delivery and lagged game conditions`
            : `provisional continuity owner: ${prior.owner}`,
          note: moved
            ? "Modeled estimate, not a survey or counted ledger. Current funded laws and Cabinet delivery combine with bounded prior-turn livelihood, production and service conditions. Effects settle gradually; withdrawn support decays rather than granting a permanent bonus."
            : "Game-calibrated carry-forward until this owner has a physical live ledger. Laws and actions affect underlying systems where implemented; this estimate does not invent a direct bonus.",
        };
      }
      if (board.scope === "regional") {
        const opening =
          board.openingValues ??
          Object.fromEntries(
            Object.entries(board.history ?? {}).map(([id, series]) => [id, series[0]!.value])
          );
        const accessTargets = ["16", "18"].map((id) =>
          policyDriftTarget({
            metric: primaryMetricById(id)!,
            currentValue: board.observations[id]!.value!,
            openingValue: opening[id]!,
            pressure: pressure[id] ?? 0,
            countryId: board.countryId,
            year: scoreYear,
          })
        );
        const access = accessTargets.every((v) => v !== null)
          ? ownedHealthAccess({
              coverageTarget: accessTargets[0]!,
              delayTarget: accessTargets[1]!,
              preparedness: updates["23"]?.value ?? board.observations["23"]!.value!,
              openingPreparedness: opening["23"]!,
            })
          : null;
        if (access)
          for (const [id, target] of [
            ["16", access.coverage],
            ["18", access.delay],
          ] as const) {
            if (due.has(id))
              updates[id] = {
                ...board.observations[id]!,
                value: Number(
                  (
                    board.observations[id]!.value! +
                    POLICY_DRIFT_RATE_PER_TURN * (target - board.observations[id]!.value!)
                  ).toFixed(6)
                ),
                status: "proxy",
                source: "owned health coverage, delay and delivered preparedness model",
                note: "Opening-calibrated funded service estimate. Uses owned preparedness, not retired political-score inversions; patient/provider ledgers are not yet modeled.",
              };
          }
        const current = Object.fromEntries(
          Object.entries({ ...board.observations, ...updates }).map(([id, o]) => [id, o.value])
        );
        // Compare new household/housing units only to their own pinned baseline.
        // Otherwise a migration could look like an economic shock. These
        // livelihood channels intentionally use T-1 published household values.
        const linkedOpening = { ...opening };
        for (const id of ["02", "03", "24", "41"])
          if (board.observations[id]?.definitionVersion === 2) {
            const observation = board.observations[id]!;
            const reference = board.gameplayReferences?.[id];
            if (reference?.definitionVersion === 2 && reference.unit === observation.unit) {
              current[id] = observation.value;
              linkedOpening[id] = reference.value;
            } else current[id] = opening[id] ?? current[id];
          }
        const policyTargets: Record<string, number> = {};
        for (const id of ["19", "24", "41", "42"]) {
          if (board.observations[id]?.definitionVersion === 2) continue;
          const metric = primaryMetricById(id)!;
          const value = policyDriftTarget({
            metric,
            currentValue: board.observations[id]!.value!,
            openingValue: opening[id]!,
            pressure: pressure[id] ?? 0,
            countryId: board.countryId,
            year: scoreYear,
          });
          if (value !== null) policyTargets[id] = value;
        }
        const conditionChanges = [
          "01",
          "03",
          "16",
          "19",
          "24",
          "26",
          "29",
          "30",
          "31",
          "47",
          "48",
          "50",
        ].flatMap((id) => {
          if (board.observations[id]?.definitionVersion === 2) {
            const change = compatibleConditionChange(board, id, board.countryId, scoreYear);
            return change === null ? [] : [change];
          }
          const metric = primaryMetricById(id)!;
          const now = current[id],
            base = opening[id];
          if (typeof now !== "number" || typeof base !== "number") return [];
          const a = resetMetricConditionScore(metric, now, board.countryId, scoreYear);
          const b = resetMetricConditionScore(metric, base, board.countryId, scoreYear);
          return a !== null && b !== null ? [a - b] : [];
        });
        const targets = linkedOutcomeTargets({
          opening: linkedOpening,
          current,
          policyTargets,
          conditionChanges,
        });
        for (const [id, target] of Object.entries(targets)) {
          if (!due.has(id)) continue;
          const prior = board.observations[id]!;
          if (prior.definitionVersion === 2) continue;
          updates[id] = {
            ...prior,
            value: Number(
              (prior.value! + POLICY_DRIFT_RATE_PER_TURN * (target - prior.value!)).toFixed(6)
            ),
            status: "proxy",
            source:
              "linked outcome model using current owned conditions and funded program delivery",
            note:
              id === "49"
                ? "Trust follows livelihood, service and governance conditions; legislation cannot grant trust directly. Model estimate, not a survey."
                : "Opening-calibrated model with explicit livelihood or care-access elasticities and funded policy delivery. Not an observed household or clinical ledger.",
          };
        }
        const population = stateById.get(board.regionId!)?.population;
        const median = updates["02"]?.value,
          gini = updates["04"]?.value;
        for (const id of ["02", "04"])
          if (updates[id]) updates[id] = { ...updates[id]!, householdBasis: undefined };
        if (
          typeof median === "number" &&
          median > 0 &&
          typeof gini === "number" &&
          gini >= 0 &&
          gini <= 95 &&
          population &&
          population > 0
        ) {
          const householdBasis = { median, gini, weight: population };
          for (const id of ["02", "04"]) updates[id] = { ...updates[id]!, householdBasis };
        }
      }
      for (const [id, observation] of Object.entries(householdByRegion.get(board._id) ?? {}))
        if (due.has(id)) updates[id] = observation;
      for (const [id, observation] of Object.entries(housingByRegion.get(board._id)?.updates ?? {}))
        if (due.has(id)) updates[id] = observation;
      return [
        board._id,
        {
          updates,
          historyWeights,
          cohortDue,
          electionDue,
          housingState: housingByRegion.get(board._id)?.state,
          ...(board.scope === "national"
            ? {
                householdProductionStatus: productionStatusByCountry.get(board.countryId),
                housingProductionStatus: housingStatusByCountry.get(board.countryId),
              }
            : {}),
        },
      ];
    })
  );
}
