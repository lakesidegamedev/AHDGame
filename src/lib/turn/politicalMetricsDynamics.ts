import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { appendTurnHistory } from "./rules/turnHistory";
import { loadPandemicSignal } from "@/lib/livingConflict/pandemicSignal";
import { pandemicPoliticalEffects } from "@/lib/livingConflict/rules/pandemic";
import { loadTerrorismSignal } from "@/lib/livingConflict/terrorismSignal";
import { terrorismPoliticalEffects } from "@/lib/livingConflict/rules/transnationalTerrorism";
import { loadNorthernIrelandSignal } from "@/lib/countries/uk/northernIreland/service";
import {
  northernIrelandPoliticalEffects,
  northernIrelandRegion,
} from "@/lib/countries/uk/northernIreland/rules";
/**
 * Political-metrics dynamics turn phase: enacted laws define per-metric
 * equilibrium targets; every region's politicalMetrics drift toward them each
 * turn. Writes REGIONAL values only; the national display remains the read-time
 * population-weighted aggregate.
 *
 * Every HISTORY_CADENCE_TURNS the national aggregate is appended to
 * politicalMetricsHistory (capped at HISTORY_MAX_ENTRIES), and each region's
 * own post-drift board is appended to politicalMetricsRegionHistory (capped at
 * REGION_HISTORY_MAX_ENTRIES) so the region registry can show trends too.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import type {
  PoliticalMetricsDoc,
  PoliticalMetricsHistoryDoc,
  PoliticalMetricsRegionHistoryDoc,
} from "@/lib/db/types/politicalMetrics";

import { aggregateNationalPoliticalMetrics } from "@/lib/politicalMetrics/aggregate";
import {
  HISTORY_CADENCE_TURNS,
  HISTORY_MAX_ENTRIES,
  REGION_HISTORY_MAX_ENTRIES,
} from "@/lib/politicalMetrics/historyCadence";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import {
  composeTarget,
  rebaseResiduals,
  driftStep,
  lawTargets,
  structuralResidual,
} from "@/lib/politicalLegislation/dynamics";
import { getEnactedLevelsByCountry } from "@/lib/politicalLegislation/enactedLevels";
import { loadPoliticalCabinetContributions } from "@/lib/db/collections/politicalCabinetContribution";
import {
  addContributions,
  foldCabinetResidualsBySource,
  seedBySourceFromLegacy,
  sumCabinetResiduals,
  type CabinetResidualsBySource,
} from "@/lib/politicalMetrics/cabinetResidual";
import { macroResidualFor } from "@/lib/politicalLegislation/macroResidual";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import { resolveGameYear } from "@/lib/era/era";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import {
  loadMacroSharedInputs,
  type MacroSharedInputs,
} from "@/lib/metricEngine/macroSharedInputs";
import type { SectorRevenueTaxPayload } from "@/lib/metricEngine/registry/economic";
import { legacyPoliticalHalfFromBoard } from "@/lib/politicalLegislation/legacyProjection";
import { politicalNodeTargets } from "@/lib/politicalMetrics/engineNodes";
import { engineTermFor } from "@/lib/politicalMetrics/engineTerm";
import { loadLabourRelationsPoliticalNudgesByCountry } from "@/lib/unions/labourRelationsPoliticalProvider";
import {
  loadDepartmentDeliveryMultipliersByCountry,
  loadRegionalDeliveryMultipliersByRegion,
} from "@/lib/governmentFinance/deliveryMultipliers";
import { loadSharedCapacityMultipliersByCountry } from "@/lib/governmentFinance/sharedCapacity";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { politicalMetricsHistoryCollection } from "@/lib/db/repositories/politicalMetricsHistory";
import { politicalMetricsRegionHistoryCollection } from "@/lib/db/repositories/politicalMetricsRegionHistory";

// Defined in politicalMetrics/historyCadence so a client component can read the
// cadence without importing this module (and with it the whole turn engine).
// Re-exported here because the existing tests and callers import them from the
// phase that writes the series.
export {
  HISTORY_CADENCE_TURNS,
  HISTORY_MAX_ENTRIES,
  REGION_HISTORY_MAX_ENTRIES,
} from "@/lib/politicalMetrics/historyCadence";

/** Shallow numeric-map equality - whether a cabinetResiduals fold produced a change. */
function sameNums(a: Record<string, number>, b: Record<string, number>): boolean {
  for (const k in a) if ((a[k] ?? 0) !== (b[k] ?? 0)) return false;
  for (const k in b) if (!(k in a) && (b[k] ?? 0) !== 0) return false;
  return true;
}

/** The same shallow comparison, one level deeper, for the per-source residuals. */
function sameBySource(
  a: Record<string, Record<string, number>>,
  b: Record<string, Record<string, number>>
): boolean {
  for (const source in a) if (!sameNums(a[source] ?? {}, b[source] ?? {})) return false;
  for (const source in b) if (!(source in a) && !sameNums({}, b[source] ?? {})) return false;
  return true;
}

/**
 * `{ category: { metricId: { value } } }` → `{ "category.metricId": value }`.
 *
 * The engine's node ids ARE legacy dotted paths, so this is the whole adapter
 * between the board's legacy projection and a node's input map. Non-finite
 * entries are dropped rather than passed through: a node reading NaN would
 * produce a NaN target, and every family sharing it would lose its average.
 */
function flattenLegacy(nested: Record<string, unknown> | null): Record<string, number> {
  const flat: Record<string, number> = {};
  for (const [category, metrics] of Object.entries(nested ?? {})) {
    for (const [metricId, mv] of Object.entries(
      (metrics ?? {}) as Record<string, { value?: number }>
    )) {
      const v = mv?.value;
      if (typeof v === "number" && Number.isFinite(v)) flat[`${category}.${metricId}`] = v;
    }
  }
  return flat;
}

export async function processPoliticalMetricsDynamics(
  db: Db,
  turnNumber: number,
  cadence = 1,
  {
    expectedWorldId,
    deferHistory,
    macroSharedInputs,
  }: {
    expectedWorldId?: string;
    macroSharedInputs?: Promise<MacroSharedInputs>;
    deferHistory?: (label: string, work: () => Promise<void>) => void;
  } = {}
): Promise<{ countriesProcessed: number; regionsDrifted: number }> {
  cadence = Math.max(1, Math.floor(cadence));
  const inputs = await loadPoliticalMetricsInputs(db, turnNumber, cadence, macroSharedInputs);
  if (!inputs) return { countriesProcessed: 0, regionsDrifted: 0 };
  if (expectedWorldId !== undefined && inputs.eraGameState?.worldEpochId !== expectedWorldId)
    throw new Error("World changed before political metrics dynamics");
  let verifiedEpoch = false;
  const result = await withTurnValueSettlement(
    db,
    "political-metric-dynamics",
    turnNumber,
    async (txDb) => {
      if (expectedWorldId !== undefined) {
        const world = await gameStateCollection(txDb).findOne(
          { _id: "current", worldEpochId: expectedWorldId },
          { projection: { _id: 1 } }
        );
        if (!world) throw new Error("World changed before political metrics dynamics");
        verifiedEpoch = true;
      }
      return processPoliticalMetricsDynamicsWork(txDb, turnNumber, inputs, cadence);
    }
  );
  if (expectedWorldId !== undefined && !verifiedEpoch) {
    const world = await gameStateCollection(db).findOne(
      { _id: "current", worldEpochId: expectedWorldId },
      { projection: { _id: 1 } }
    );
    if (!world) throw new Error("World changed before political metrics dynamics");
  }
  if (result.allHistoryOps.length || result.allRegionHistoryOps.length) {
    const publish = async () => {
      await Promise.all([
        result.allHistoryOps.length &&
          politicalMetricsHistoryCollection(db).bulkWrite(result.allHistoryOps, { ordered: false }),
        result.allRegionHistoryOps.length &&
          politicalMetricsRegionHistoryCollection(db).bulkWrite(result.allRegionHistoryOps, {
            ordered: false,
          }),
      ]);
    };
    if (deferHistory) deferHistory("politicalMetricsDynamics.history", publish);
    else await publish();
  }
  return { countriesProcessed: result.countriesProcessed, regionsDrifted: result.regionsDrifted };
}

async function loadPoliticalMetricsInputs(
  db: Db,
  turnNumber: number,
  cadence: number,
  shared = loadMacroSharedInputs(db, true, turnNumber)
) {
  const supplyStart = appropriationsStartTurn();
  const regionalBudgets =
    supplyStart !== null && turnNumber >= supplyStart
      ? shared.then((inputs) => inputs.regionalBudgets ?? [])
      : undefined;
  const docsPromise = politicalMetricsCollection(db)
    .find(
      {},
      {
        batchSize: 1_000,
        projection: {
          countryId: 1,
          values: 1,
          residuals: 1,
          lawCapacityBasis: 1,
          cabinetResiduals: 1,
          cabinetResidualsBySource: 1,
          labourResiduals: 1,
          livingConflictResiduals: 1,
        },
      }
    )
    .toArray();
  const gameState = gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1, currentTurn: 1, startingYear: 1, preset: 1, worldEpochId: 1 } }
  );
  const [
    countryInputs,
    spendingRollup,
    approvalByCountry,
    sectorTax,
    eraGameState,
    labourRelationsNudgesByCountry,
    northernIrelandSignal,
    terrorismSignal,
    pandemicSignal,
    deliveryByRegion,
    allStates,
  ] = await Promise.all([
    docsPromise.then((allDocs) =>
      loadPoliticalMetricsCountryInputs(
        db,
        turnNumber,
        allDocs,
        shared.then((inputs) => inputs.federalBudgets)
      )
    ),
    shared.then((inputs) => inputs.spending),
    shared.then((inputs) => inputs.governmentApproval),
    shared.then((inputs) => inputs.sectorRevenueTax(0, { gameState, skipSalesTax: true })),
    gameState,
    loadLabourRelationsPoliticalNudgesByCountry(db, turnNumber),
    loadNorthernIrelandSignal(db),
    loadTerrorismSignal(db),
    loadPandemicSignal(db),
    loadRegionalDeliveryMultipliersByRegion(
      db,
      turnNumber,
      true,
      undefined,
      shared.then((inputs) => inputs.stateBudgets),
      regionalBudgets
    ),
    shared.then((inputs) => inputs.states),
  ]);
  if (!countryInputs) return null;
  const publishHistory = (turnNumber - (cadence > 1 ? 3 : 0)) % HISTORY_CADENCE_TURNS === 0;
  return {
    ...countryInputs,
    publishHistory,
    spendingRollup,
    approvalByCountry,
    sectorTax,
    eraGameState,
    labourRelationsNudgesByCountry,
    northernIrelandSignal,
    terrorismSignal,
    pandemicSignal,
    deliveryByRegion,
    allStates: publishHistory ? allStates : [],
  };
}

async function loadPoliticalMetricsCountryInputs(
  db: Db,
  turnNumber: number,
  allDocs: readonly PoliticalMetricsDoc[],
  federalBudgets: Parameters<typeof loadDepartmentDeliveryMultipliersByCountry>[4]
) {
  const docsByCountry = new Map<PoliticalMetricsDoc["countryId"], PoliticalMetricsDoc[]>();
  for (const doc of allDocs) {
    if (!doc.countryId) continue;
    const docs = docsByCountry.get(doc.countryId) ?? [];
    docs.push(doc);
    docsByCountry.set(doc.countryId, docs);
  }
  const countryIds = [...docsByCountry.keys()];
  if (!countryIds.length) return null;
  const catalogByCountry = new Map(countryIds.map((id) => [id, getCatalog(id)]));
  const allProgramLawIds = new Set<string>();
  for (const catalog of catalogByCountry.values())
    for (const law of catalog) if (law.kind !== "tax") allProgramLawIds.add(law.id);

  const [deliveryByCountry, allMacroDocs, allRegionalRecords, levelsByCountry, cabinetByCountry] =
    await Promise.all([
      loadDepartmentDeliveryMultipliersByCountry(db, turnNumber, true, countryIds, federalBudgets),
      macroMetricsCollection<MacroMetricsDoc>(db)
        .find(
          { countryId: { $in: countryIds } },
          { batchSize: 1_000, projection: { countryId: 1, economic: 1, population: 1 } }
        )
        .toArray(),
      allProgramLawIds.size
        ? statePoliciesCollection(db)
            .find(
              { scope: "state", legislationTypeId: { $in: [...allProgramLawIds] } },
              {
                batchSize: 2_000,
                projection: {
                  countryId: 1,
                  stateId: 1,
                  legislationTypeId: 1,
                  policyOptionIndex: 1,
                },
              }
            )
            .toArray()
        : [],
      getEnactedLevelsByCountry(db, countryIds),
      loadPoliticalCabinetContributions(db, countryIds),
    ]);
  // Only until every region has moved off shared capacity; empty from then on.
  const sharedCapacityByCountry =
    federalBudgets && allDocs.some((doc) => doc.residuals && doc.lawCapacityBasis !== 2)
      ? await loadSharedCapacityMultipliersByCountry(
          db,
          turnNumber,
          new Map(countryIds.map((id) => [id, deliveryByCountry.get(id) ?? new Map()])),
          federalBudgets
        )
      : new Map<string, Map<string, number>>();
  return {
    docsByCountry,
    catalogByCountry,
    deliveryByCountry,
    sharedCapacityByCountry,
    allMacroDocs,
    allRegionalRecords,
    levelsByCountry,
    cabinetByCountry,
  };
}

async function processPoliticalMetricsDynamicsWork(
  db: Db,
  turnNumber: number,
  inputs: NonNullable<Awaited<ReturnType<typeof loadPoliticalMetricsInputs>>>,
  cadence: number
) {
  let countriesProcessed = 0;
  let regionsDrifted = 0;

  const {
    docsByCountry,
    publishHistory,
    catalogByCountry,
    spendingRollup,
    approvalByCountry,
    sectorTax,
    eraGameState,
    labourRelationsNudgesByCountry,
    northernIrelandSignal,
    terrorismSignal,
    pandemicSignal,
    deliveryByCountry,
    sharedCapacityByCountry,
    deliveryByRegion,
    allMacroDocs,
    allRegionalRecords,
    allStates,
    levelsByCountry,
    cabinetByCountry,
  } = inputs;
  const northernIrelandEffects = northernIrelandPoliticalEffects(northernIrelandSignal);
  // A metric's realistic span moves with the era, so scoring a 1953 outcome
  // against modern thresholds would read it as bottom-of-scale.
  const eraYear = eraGameState ? (resolveGameYear(eraGameState) ?? undefined) : undefined;
  const allMetricOps: AnyBulkWriteOperation<PoliticalMetricsDoc>[] = [];
  const allHistoryOps: AnyBulkWriteOperation<PoliticalMetricsHistoryDoc>[] = [];
  const allRegionHistoryOps: AnyBulkWriteOperation<PoliticalMetricsRegionHistoryDoc>[] = [];
  const macroByRegion = new Map(allMacroDocs.map((doc) => [String(doc._id), doc]));
  const populationsByCountry = new Map<string, Map<string, number>>();
  for (const state of allStates) {
    const populations = populationsByCountry.get(state.countryId) ?? new Map<string, number>();
    populations.set(state._id, state.population ?? 0);
    populationsByCountry.set(state.countryId, populations);
  }
  const policyRecordsByRegion = new Map<string, typeof allRegionalRecords>();
  for (const record of allRegionalRecords) {
    const records = policyRecordsByRegion.get(record.stateId) ?? [];
    records.push(record);
    policyRecordsByRegion.set(record.stateId, records);
  }
  for (const [countryId, docs] of docsByCountry) {
    const catalog = catalogByCountry.get(countryId)!;
    const nationalLevels = levelsByCountry.get(countryId) ?? new Map<string, number>();
    const cabinetSnapshot = cabinetByCountry.get(countryId) ?? {
      contribution: {},
      regional: {},
      sources: {},
    };
    countriesProcessed++;

    const nationalMultipliers = deliveryByCountry.get(countryId);
    const national = lawTargets(countryId, nationalLevels, nationalMultipliers);
    const sharedCapacityMultipliers = sharedCapacityByCountry.get(countryId);
    const nationalAtSharedCapacity =
      sharedCapacityMultipliers && lawTargets(countryId, nationalLevels, sharedCapacityMultipliers);
    const labourRelationsContribution = labourRelationsNudgesByCountry.get(countryId);
    const labourRelationsOf = (id: PoliticalMetricId) => labourRelationsContribution?.get(id) ?? 0;
    // Persisted per region alongside cabinetResiduals so the labour term is
    // inspectable: a strike wave that moves the board leaves a stored number
    // naming the metrics it moved and by how much. The provider owns the
    // decay, so this is a snapshot of the applied offset, not an accumulator.
    const nextLabour: Record<string, number> = {};
    for (const [id, value] of labourRelationsContribution ?? []) nextLabour[id] = value;

    const lawIds = new Set(catalog.filter((law) => law.kind !== "tax").map((law) => law.id));
    const now = new Date();
    const ops: AnyBulkWriteOperation<PoliticalMetricsDoc>[] = [];
    for (const doc of docs) {
      const levels = new Map<string, number>();
      for (const record of policyRecordsByRegion.get(doc._id) ?? []) {
        if (
          lawIds.has(record.legislationTypeId) &&
          (!record.countryId || record.countryId === countryId)
        ) {
          levels.set(
            record.legislationTypeId,
            Math.max(0, Math.min(4, record.policyOptionIndex ?? 0))
          );
        }
      }
      const regionalLevels = levels.size > 0 ? levels : null;
      const regionalMultipliers = new Map(deliveryByRegion.get(doc._id) ?? []);
      if (regionalLevels) {
        for (const law of catalog) {
          if (
            law.kind !== "tax" &&
            law.allowedScope !== "national" &&
            (regionalLevels.get(law.id) ?? 0) > 0 &&
            !regionalMultipliers.has(law.id)
          ) {
            regionalMultipliers.set(law.id, 0);
          }
        }
      }
      const supplement = regionalLevels
        ? lawTargets(countryId, regionalLevels, regionalMultipliers)
        : (null as Record<PoliticalMetricId, number> | null);

      const nextValues: Record<PoliticalMetricId, number> = { ...doc.values };
      let residuals = doc.residuals;
      let healed = false;
      let changed = false;

      // Accumulate and decay the cabinet contribution into this region's
      // isolated cabinetResiduals (never the day-one `residuals`). The cap
      // is applied PER CHANNEL (orders, tier settings, military, estates,
      // energy, infrastructure), so one saturated channel cannot zero out
      // the others.
      const regionId = String(doc._id);
      const contributionBySource: Record<string, Record<string, number>> = {};
      for (const [source, sourceContribution] of Object.entries(cabinetSnapshot.sources)) {
        contributionBySource[source] = addContributions(
          sourceContribution.contribution,
          sourceContribution.regional[regionId] ?? {}
        );
      }
      if (Object.keys(cabinetSnapshot.sources).length === 0) {
        // Pre-split snapshot: merge into one channel for this turn;
        // the next ministerial step writes the split.
        const merged = addContributions(
          cabinetSnapshot.contribution,
          cabinetSnapshot.regional[regionId] ?? {}
        );
        if (Object.keys(merged).length > 0) contributionBySource.legacy = merged;
      }
      // Docs written before the split carry only the flat total. Seed the
      // channels from it by this turn's contribution shares rather than
      // migrating: the applied total is unchanged on the first turn, and the
      // 0.9 decay washes the estimate out within a few turns.
      const prevBySource: CabinetResidualsBySource =
        doc.cabinetResidualsBySource ??
        seedBySourceFromLegacy(doc.cabinetResiduals ?? {}, contributionBySource);
      let nextCabinetBySource = prevBySource;
      for (let step = 0; step < cadence; step++) {
        nextCabinetBySource = foldCabinetResidualsBySource(
          nextCabinetBySource,
          contributionBySource
        );
      }
      const nextCabinet = sumCabinetResiduals(nextCabinetBySource) as Record<
        PoliticalMetricId,
        number
      >;
      const cabinetChanged =
        !sameNums(doc.cabinetResiduals ?? {}, nextCabinet) ||
        !sameBySource(doc.cabinetResidualsBySource ?? {}, nextCabinetBySource);
      const cabinetOf = (id: PoliticalMetricId) => nextCabinet[id] ?? 0;
      const labourChanged = !sameNums(doc.labourResiduals ?? {}, nextLabour);
      const nextConflict = { ...terrorismPoliticalEffects(terrorismSignal, countryId) };
      for (const [id, delta] of Object.entries(
        pandemicPoliticalEffects(pandemicSignal, countryId)
      )) {
        const key = id as PoliticalMetricId;
        nextConflict[key] = (nextConflict[key] ?? 0) + delta;
      }
      if (northernIrelandRegion(countryId, String(doc._id))) {
        for (const [id, delta] of Object.entries(northernIrelandEffects)) {
          const key = id as PoliticalMetricId;
          nextConflict[key] = (nextConflict[key] ?? 0) + delta;
        }
      }
      const conflictChanged = !sameNums(doc.livingConflictResiduals ?? {}, nextConflict);

      // The engine term's inputs, in the legacy "category.metricId" shape the
      // nodes were written against: the region's macro doc, plus the board
      // projected back into legacy units. The political half is the board,
      // there is no stored legacy political value to read any more, and that
      // projection is the exact inverse of the derivation, so a node sees the
      // same number a display would.
      const macro = macroByRegion.get(String(doc._id));
      const regionMacro =
        macro?.countryId === countryId
          ? flattenLegacy({ economic: macro.economic, population: macro.population })
          : {};
      const nodeTargets = politicalNodeTargets({
        countryId,
        stateId: String(doc._id),
        legacy: {
          ...regionMacro,
          // Era-aware, so the projection is the exact inverse of the scoring
          // `engineTermFor` applies to the node outputs below. Asymmetric
          // bands made the engine term a constant.
          ...flattenLegacy(legacyPoliticalHalfFromBoard(doc.values, { countryId, year: eraYear })),
        },
        spending: spendingRollup.perCapitaByRegion.get(String(doc._id)) ?? {},
        providers: {
          sectorRevenueTax: {
            owned: sectorTax.ownedByState.get(String(doc._id)) ?? [],
            background: sectorTax.backgroundByState.get(String(doc._id)) ?? [],
          } satisfies Pick<SectorRevenueTaxPayload, "owned" | "background">,
          // National approval applied to every region, matching the engine.
          governmentApproval: approvalByCountry.get(countryId) ?? 45,
        },
      });

      // One-time move off shared capacity: the laws now count in full, so the
      // region's own share gives back exactly what they gained. Today's target
      // stays where it was and only later law changes land at full strength.
      let rebased = false;
      if (residuals && nationalAtSharedCapacity && doc.lawCapacityBasis !== 2) {
        residuals = rebaseResiduals(residuals, nationalAtSharedCapacity, national);
        rebased = true;
      }

      // §4 lazy self-heal: a doc without residuals adopts its CURRENT values
      // as equilibrium so initialization introduces no drift.
      if (!residuals) {
        residuals = {} as Record<PoliticalMetricId, number>;
        for (const [metricId, points] of Object.entries(national)) {
          const id = metricId as PoliticalMetricId;
          residuals[id] = structuralResidual(doc.values[id] ?? 0, points, supplement?.[id] ?? 0);
        }
        healed = true;
      } else {
        for (const [metricId, points] of Object.entries(national)) {
          const id = metricId as PoliticalMetricId;
          const value = doc.values[id] ?? 0;
          // A map that predates a family (or any partial map) falls back to the SAME
          // derivation the heal above uses; failing to add the supplement here
          // would walk the board up every turn for regions holding regional law.
          const structural =
            residuals[id] ?? structuralResidual(value, points, supplement?.[id] ?? 0);
          // Bridge B: macro reality bends the equilibrium, bounded so the law
          // ladder still dominates. `residuals` stays structural.
          const lawTarget = composeTarget(points, supplement?.[id] ?? 0, structural);
          const macroTerm = macroResidualFor(id, lawTarget, regionMacro, countryId, eraYear);
          // The engine term: the same treatment for the CAUSAL half. Bridge B
          // asks "is the economy better or worse than the law book implies";
          // this asks "are the services this government actually funds better
          // or worse than it implies". Both are bounded so the law ladder still
          // sets the equilibrium and reality only bends it, and neither is
          // persisted into `residuals`, the structural gap fixed
          // at reset, and the self-heal recomputes it from the composed law
          // target, so a per-turn term folded in would corrupt every later heal.
          const engineTerm = engineTermFor(id, lawTarget, nodeTargets, countryId, eraYear);
          // The cabinet term is the third bend, and the only one that carries turn
          // to turn: it lives in its own `cabinetResiduals` field, so it is
          // persisted without contaminating the structural `residuals` the
          // self-heal recomputes from. The labour term rides alongside in its
          // own `labourResiduals` field for the same reason: applied here,
          // stored there, so the strike channel can be read back.
          const target = composeTarget(
            points,
            supplement?.[id] ?? 0,
            structural +
              macroTerm +
              engineTerm +
              cabinetOf(id) +
              labourRelationsOf(id) +
              (nextConflict[id] ?? 0)
          );
          let next = value;
          for (let step = 0; step < cadence; step++) next = driftStep(next, target);
          if (next !== value) {
            nextValues[id] = next;
            changed = true;
          }
        }
      }

      if (healed || rebased || changed || cabinetChanged || labourChanged || conflictChanged) {
        ops.push({
          updateOne: {
            filter: { _id: doc._id },
            update: {
              $set: {
                values: nextValues,
                ...((healed || rebased) && { residuals, lawCapacityBasis: 2 as const }),
                ...(cabinetChanged && {
                  cabinetResiduals: nextCabinet,
                  cabinetResidualsBySource: nextCabinetBySource,
                }),
                ...(labourChanged && { labourResiduals: nextLabour }),
                ...(conflictChanged && { livingConflictResiduals: nextConflict }),
                lastUpdated: now,
              },
            },
          },
        });
        if (changed) regionsDrifted++;
        // Keep post-drift values for the history aggregate below.
        doc.values = nextValues;
      }
    }

    allMetricOps.push(...ops);

    // §5 trend history: national aggregate snapshot on cadence.
    if (publishHistory) {
      const values = aggregateNationalPoliticalMetrics(
        docs,
        populationsByCountry.get(countryId) ?? new Map()
      );
      const now = new Date();
      allHistoryOps.push({
        updateOne: {
          filter: { _id: countryId },
          update: [
            {
              $set: {
                entries: appendTurnHistory(
                  "entries",
                  { turn: turnNumber, values },
                  HISTORY_MAX_ENTRIES
                ),
                updatedAt: now,
              },
            },
          ],
          upsert: true,
        },
      });

      // Per-region series. `doc.values` is the POST-drift map: the loop above
      // assigned it before this point, which is why the national aggregate computed
      // above is correct. Snapshotting the pre-drift read would make every region
      // series lag reality by a full cadence.
      //
      // Rotation is $slice, never read-modify-write: a concurrent turn must not
      // truncate the series.
      const regionHistoryOps: AnyBulkWriteOperation<PoliticalMetricsRegionHistoryDoc>[] = docs.map(
        (doc) => ({
          updateOne: {
            filter: { _id: String(doc._id) },
            update: [
              {
                $set: {
                  entries: appendTurnHistory(
                    "entries",
                    { turn: turnNumber, values: doc.values },
                    REGION_HISTORY_MAX_ENTRIES
                  ),
                  countryId: countryId as PoliticalMetricsRegionHistoryDoc["countryId"],
                  updatedAt: now,
                },
              },
            ],
            upsert: true,
          },
        })
      );
      allRegionHistoryOps.push(...regionHistoryOps);
    }
  }

  if (allMetricOps.length)
    await politicalMetricsCollection(db).bulkWrite(allMetricOps, { ordered: false });
  return { countriesProcessed, regionsDrifted, allHistoryOps, allRegionHistoryOps };
}
