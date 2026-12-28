/**
 * Humanitarian responses durably authorize conserved reception and initial services.
 * prepareRefugeeReceptionOrder freezes a leader's permission and cost before the response
 * claim; materializeRefugeeReceptionResults records actual arrivals without another cash debit.
 */
import { ObjectId, type Db } from "mongodb";
import type { Crisis, CrisisDecisionOption, CrisisInteraction } from "@/lib/db/types/crisis";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { State } from "@/lib/db/types/state";
import type { LivingConflictState } from "./types";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { ensureDemographicWorldEpoch } from "@/lib/demographics/worldEpoch";
import { completeCrisisPopulationOrders } from "./crisisPopulationOutbox";
import {
  REFUGEE_ADMISSION_LAW_IDS,
  refugeeAdmissionAuthorization,
  refugeeServiceCostsByCountry,
  type RefugeeAdmissionAuthorization,
  type RefugeeReceptionOrder,
  type RefugeeReceptionResult,
} from "./rules/refugeeReception";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import { refugeeReceptionHistoryCollection } from "@/lib/db/repositories/refugeeReceptionHistory";

interface RefugeeReceptionHistory extends RefugeeReceptionResult {
  batchId: string;
  createdAt: Date;
}

import { createDbScopedCache } from "@/lib/db/clientScopedCache";
const indexReadiness = createDbScopedCache<Promise<void>>();

async function ensureRefugeeReceptionIndexes(db: Db): Promise<void> {
  let ready = indexReadiness.peek(db);
  if (!ready) {
    ready = (async () => {
      await crisisInteractionsCollection(db).createIndex(
        { populationOrderEpochId: 1, populationOrdersPending: 1 },
        { name: "crisis_population_orders_pending" }
      );
      await refugeeReceptionHistoryCollection<RefugeeReceptionHistory>(db).createIndex(
        { worldEpochId: 1, serviceEndTurn: 1, destinationCountryId: 1 },
        { name: "refugee_services_world_country_expiry" }
      );
    })().catch((error) => {
      indexReadiness.delete(db);
      throw error;
    });
    indexReadiness.set(db, ready);
  }
  await ready;
}

/** The host's enacted asylum and border laws, folded into an admission multiplier. */
export async function loadRefugeeAdmissionAuthorization(
  db: Db,
  countryId: string
): Promise<RefugeeAdmissionAuthorization> {
  const laws = await enactedLawsCollection(db)
    .find(
      {
        scope: "national",
        repealedAt: { $exists: false },
        legislationTypeId: { $in: [...REFUGEE_ADMISSION_LAW_IDS] },
        ...(countryId === COUNTRY_CONFIGS.US.id
          ? { $or: [{ countryId }, { countryId: { $exists: false } }] }
          : { countryId }),
      },
      { projection: { legislationTypeId: 1, policyOptionIndex: 1, enactedAt: 1 } }
    )
    .toArray();
  return refugeeAdmissionAuthorization(
    laws.map((law) => ({
      legislationTypeId: law.legislationTypeId,
      policyOptionIndex: law.policyOptionIndex,
      enactedAt: law.enactedAt instanceof Date ? law.enactedAt.getTime() : Number.NaN,
    }))
  );
}

const AUTO_CLIMATE_ORIGIN_PRIORITY = [
  "EG",
  "NG",
  "BD",
  "VN",
  "ID",
  "PH",
  "IN",
  "BR",
  "MX",
  "CN",
  "RU",
  "US",
] as const;

async function resolveOriginCountryId(
  db: Db,
  specOrigin: string,
  hostCountryId: string,
  crisis: Crisis
): Promise<string | null> {
  if (specOrigin !== "auto") return specOrigin;
  const fromCrisis = (crisis.countryIds ?? []).find((id) => id && id !== hostCountryId);
  if (fromCrisis) return fromCrisis;
  const rows = await statesCollection(db)
    .find(
      {
        countryId: { $ne: hostCountryId as never },
        regionType: { $nin: ["nation", "constituency"] },
      },
      { projection: { countryId: 1 } }
    )
    .toArray();
  const present = new Set(rows.map((r) => String(r.countryId)));
  for (const preferred of AUTO_CLIMATE_ORIGIN_PRIORITY) {
    if (preferred !== hostCountryId && present.has(preferred)) return preferred;
  }
  const first = [...present].find((id) => id && id !== hostCountryId);
  return first ?? null;
}

export async function prepareRefugeeReceptionOrder(
  db: Db,
  crisis: Crisis,
  interaction: CrisisInteraction,
  countryId: string,
  option: CrisisDecisionOption,
  nodeId: string
): Promise<RefugeeReceptionOrder | undefined> {
  const spec = option.refugeeReception;
  if (!spec) return undefined;
  const originCountryId = await resolveOriginCountryId(db, spec.originCountryId, countryId, crisis);
  if (!originCountryId) return undefined;
  if (
    originCountryId === countryId ||
    !Number.isFinite(spec.hostPopulationShare) ||
    spec.hostPopulationShare <= 0 ||
    spec.hostPopulationShare > 0.02 ||
    !Number.isFinite(spec.annualServiceGdpPerCapitaShare) ||
    spec.annualServiceGdpPerCapitaShare <= 0 ||
    spec.annualServiceGdpPerCapitaShare > 1 ||
    !Number.isSafeInteger(spec.serviceDurationTurns) ||
    spec.serviceDurationTurns < 1 ||
    spec.serviceDurationTurns > 480
  )
    throw new Error("Invalid authored refugee reception");
  const [gameState, states, conflict, budget, authorization] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          worldEpochId: 1,
          currentTurn: 1,
          isProcessing: 1,
          processingTargetTurn: 1,
        },
      }
    ),
    statesCollection(db)
      .find(
        { countryId: countryId as State["countryId"] },
        { projection: { _id: 1, population: 1 } }
      )
      .toArray(),
    livingConflictsCollection<LivingConflictState>(db).findOne(
      { defKey: spec.conflictKey },
      { projection: { hasOpened: 1, status: 1, tracks: 1 } }
    ),
    federalBudgetCollection(db).findOne(
      { countryId: countryId as FederalBudget["countryId"] },
      { projection: { gdp: 1, gdpSmoothed: 1 } }
    ),
    loadRefugeeAdmissionAuthorization(db, countryId),
  ]);
  if (!gameState || !Number.isSafeInteger(gameState.currentTurn) || gameState.currentTurn < 1)
    throw new Error("Refugee reception requires a valid game clock");
  const population = states
    .filter((state) => !NATIONAL_SCOPE_IDS.has(state._id))
    .reduce((sum, state) => sum + (state.population ?? 0), 0);
  const gdp = budget?.gdpSmoothed && budget.gdpSmoothed > 0 ? budget.gdpSmoothed : budget?.gdp;
  if (
    !Number.isFinite(population) ||
    !(population > 0) ||
    typeof gdp !== "number" ||
    !Number.isFinite(gdp) ||
    !(gdp > 0)
  )
    throw new Error("Refugee reception requires the host's population and fiscal base");
  const worldEpochId = await ensureDemographicWorldEpoch(db, gameState);
  const effectiveTurn = Math.max(
    gameState.currentTurn + 1,
    gameState.isProcessing === true
      ? (gameState.processingTargetTurn ?? gameState.currentTurn) + 1
      : 1
  );
  authorization.displacementActive =
    conflict?.hasOpened === true &&
    conflict.status !== "closed" &&
    ((Number.isFinite(conflict.tracks?.displacement) && (conflict.tracks?.displacement ?? 0) > 0) ||
      (spec.originCountryId === "auto" && conflict.status === "active"));
  return {
    _id: `${worldEpochId}:${interaction._id.toString()}:${countryId}:${nodeId}:${option.optionId}:refugees`,
    worldEpochId,
    interactionId: interaction._id.toString(),
    crisisId: crisis._id.toString(),
    nodeId,
    optionId: option.optionId,
    originCountryId,
    destinationCountryId: countryId,
    effectiveTurn,
    // This decision opens an initial corridor for one response window.
    expiresTurn: effectiveTurn + 24,
    requestedPeople: population * spec.hostPopulationShare,
    annualServiceCostPerPerson: (gdp / population) * spec.annualServiceGdpPerCapitaShare,
    serviceDurationTurns: spec.serviceDurationTurns,
    authorization,
    status: "pending",
  };
}

/** The response claim is the durable outbox, including when the HTTP request exits afterward. */
export async function loadPendingRefugeeReceptions(
  db: Db,
  worldEpochId: string,
  turn: number
): Promise<RefugeeReceptionOrder[]> {
  await ensureRefugeeReceptionIndexes(db);
  const interactions = await crisisInteractionsCollection(db)
    .find(
      {
        populationOrderEpochId: worldEpochId,
        populationOrdersPending: true,
      },
      { projection: { leaderResponses: 1 } }
    )
    .limit(2001)
    .toArray();
  if (interactions.length > 2000)
    throw new Error("Refugee response backlog exceeds the safe batch limit");
  return interactions.flatMap((interaction) =>
    (interaction.leaderResponses ?? []).flatMap((response) => {
      const order = response.refugeeReceptionOrder;
      return order?.status === "pending" &&
        order.worldEpochId === worldEpochId &&
        order.effectiveTurn <= turn
        ? [order]
        : [];
    })
  );
}

/** Frozen population results and their fiscal obligation finish before the flow receipt completes. */
export async function materializeRefugeeReceptionResults(
  db: Db,
  results: readonly RefugeeReceptionResult[],
  batchId: string,
  createdAt: Date
): Promise<void> {
  if (!results.length) return;
  await ensureRefugeeReceptionIndexes(db);
  await refugeeReceptionHistoryCollection<RefugeeReceptionHistory>(db).bulkWrite(
    results.map((result) => ({
      updateOne: {
        filter: { _id: result._id, batchId },
        update: { $setOnInsert: { ...result, batchId, createdAt } },
        upsert: true,
      },
    })),
    { ordered: true }
  );
  const recorded = await refugeeReceptionHistoryCollection<RefugeeReceptionHistory>(db)
    .find(
      {
        _id: { $in: results.map((result) => result._id) },
        batchId,
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  if (recorded.length !== results.length)
    throw new Error("Refugee reception history write was not confirmed");
  const crisisResults = results.filter((result) => result.origin === "crisis");
  await completeCrisisPopulationOrders(db, { civilianLoss: [], reception: crisisResults });
  const interactionResults = results.filter((result) => result.origin !== "crisis");
  if (interactionResults.length === 0) return;
  const completed = await crisisInteractionsCollection(db).bulkWrite(
    interactionResults.map((result) => ({
      updateOne: {
        filter: {
          _id: new ObjectId(result.interactionId),
          populationOrderEpochId: result.worldEpochId,
          "leaderResponses.refugeeReceptionOrder._id": result._id,
        },
        update: {
          $set: {
            "leaderResponses.$[response].refugeeReceptionOrder.status": "complete",
            "leaderResponses.$[response].refugeeReceptionResult": result,
          },
        },
        arrayFilters: [{ "response.refugeeReceptionOrder._id": result._id }],
      },
    })),
    { ordered: true }
  );
  if (completed.matchedCount !== interactionResults.length)
    throw new Error("Refugee reception response completion was not confirmed");
  await crisisInteractionsCollection(db).updateMany(
    {
      _id: {
        $in: [...new Set(interactionResults.map((result) => result.interactionId))].map(
          (id) => new ObjectId(id)
        ),
      },
      populationOrdersPending: true,
      leaderResponses: { $not: { $elemMatch: { "refugeeReceptionOrder.status": "pending" } } },
    },
    { $set: { populationOrdersPending: false } }
  );
}

/** One world read and one projected obligation read, shared by the national budget sweep. */
export async function loadRefugeeServiceCosts(db: Db): Promise<Record<string, number>> {
  const world = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { worldEpochId: 1, currentTurn: 1, isProcessing: 1, processingTargetTurn: 1 } }
  );
  if (!world?.worldEpochId) return {};
  const turn =
    world.isProcessing === true
      ? (world.processingTargetTurn ?? world.currentTurn)
      : world.currentTurn;
  if (!Number.isSafeInteger(turn) || turn < 1)
    throw new Error("Refugee service costing requires a valid turn");
  const obligations = await refugeeReceptionHistoryCollection<RefugeeReceptionHistory>(db)
    .find(
      {
        worldEpochId: world.worldEpochId,
        appliedTurn: { $lte: turn },
        serviceEndTurn: { $gt: turn },
      },
      {
        projection: {
          _id: 1,
          worldEpochId: 1,
          destinationCountryId: 1,
          appliedTurn: 1,
          serviceEndTurn: 1,
          annualServiceCost: 1,
        },
      }
    )
    .toArray();
  return refugeeServiceCostsByCountry(obligations, world.worldEpochId, turn);
}
