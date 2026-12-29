import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { withSessionDb, unboundDb } from "@/lib/db/sessionDb";
import { loadAccountabilityAttributions } from "./crisisV2/attribution";
import { freezeAccountabilityAttributions } from "@/lib/crises/v2/accountability";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { logger } from "@/lib/observability/logger";
import { logWireEvent } from "@/lib/wireEvent";
import type { Crisis, CrisisLeverUse, CrisisV2Output } from "@/lib/db/types/crisis";
import {
  recordInaction,
  recordLeverUses,
  type OfficeHolders,
} from "@/lib/crises/v2/accountability";
import {
  decideOpenings,
  type DirectorActiveCrisis,
  type DirectorCandidate,
} from "@/lib/crises/v2/director";
import {
  evaluateEffectModules,
  LEGACY_STORED_EFFECTS_MODULE_ID,
  legacyEffectsForTurn,
} from "@/lib/crises/v2/effectModule";
import {
  applyTrackedSeverity,
  SCRIPTED_REFERENCE_SEVERITY,
  scriptedStageAt,
} from "@/lib/crises/v2/scriptedPacing";
import {
  calculateCollectiveReduction,
  calculateDecisionDurationReduction,
} from "@/lib/crises/interactionEngine";
import { getGameStateCore } from "@/lib/gameState";
import { ensureCampaignCrisisContent } from "@/lib/livingConflict/campaignCrisis";
import { applyCrisisTurnEffects, finalizeResolvedCrises } from "./crisisTurn";
import { ensureLegacyCrisisContent } from "./crisisV2/legacyContent";
import { createCrisisInstance } from "@/lib/crises/v2/instance";
import { applySeverityStep, computeSeverityStep } from "@/lib/crises/v2/severity";
import { applyTransition, nextStage, type StageTransition } from "@/lib/crises/v2/stageMachine";
import { STAGE_INDEX } from "@/lib/crises/v2/types";
import type {
  CrisisDefinition,
  CrisisInstance,
  CrisisRole,
  CrisisScope,
  LeverUse,
} from "@/lib/crises/v2/types";
import { processCrisisEmergencyBills } from "@/lib/crises/levers/emergencyBill";
import {
  filterExposedHolders,
  type CrisisReach,
  type HolderFootprint,
} from "@/lib/crises/v2/exposure";
import { EMERGENCY_APPROVAL_DRIFT, stepForcedEvents } from "@/lib/crises/v2/forcedEvents";
import { layScars, scarHorizon, scarTargets } from "@/lib/crises/v2/scars";
import type { EffectIntent } from "@/lib/crises/v2/effectModule";
import { ensureBuiltinCrisisV2Content } from "./crisisV2/builtins";
import { deliverPending, owedDelivery, type DeliveryTarget } from "./crisisV2/pendingDelivery";
import { ensureBuiltinCrisisHolderProviders } from "./crisisV2/holderProviders";
import { processCrisisScars } from "./crisisV2/scarsShell";
import { stanceIntents } from "@/lib/crises/v2/stanceLevers";
import { routeEffectIntents } from "./crisisV2/intents";
import { loadDetectorWorld } from "./crisisV2/detectors";
import { runNppCrisisResponse } from "./crisisV2/nppResponse";
import { runCrisisSpillover } from "./crisisV2/spillover";
import {
  getCrisisDefinition,
  getCrisisEffectRegistry,
  getCrisisInputProvider,
  listCrisisHolderProviders,
  listCrisisOpenCandidateProviders,
  type CrisisOpenCandidate,
} from "./crisisV2/registry";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import { crisisLeverUsesCollection } from "@/lib/db/repositories/crisisLeverUses";

const COMPONENT = "crisisV2Turn";

export interface CrisisV2TurnResult {
  processed: number;
  failed: number;
  resolved: number;
  opened: number;
}

type LiveCrisis = Pick<
  Crisis,
  | "_id"
  | "name"
  | "scope"
  | "countryIds"
  | "regionIds"
  | "wireMessageOnEnd"
  | "startTurn"
  | "effects"
  | "durationTurns"
> & { v2: CrisisInstance; interactionDefinition?: { autoResolveOnExpiry: boolean } };

interface World {
  allStateIds: string[];
  stateIdsByCountry: Map<string, string[]>;
  countryByState: Map<string, string>;
}

const EMPTY_RESULT: CrisisV2TurnResult = { processed: 0, failed: 0, resolved: 0, opened: 0 };

const LIVE_PROJECTION = {
  name: 1,
  scope: 1,
  countryIds: 1,
  regionIds: 1,
  wireMessageOnEnd: 1,
  startTurn: 1,
  effects: 1,
  durationTurns: 1,
  "interactionDefinition.autoResolveOnExpiry": 1,
  v2: 1,
} as const;

async function loadWorld(db: Db, turn: number): Promise<World> {
  const shared = await loadDetectorWorld(db, turn);
  return {
    allStateIds: shared.allStateIds as string[],
    stateIdsByCountry: shared.inputs.stateIdsByCountry as Map<string, string[]>,
    countryByState: shared.countryByState as Map<string, string>,
  };
}

function crisisCountryIds(crisis: LiveCrisis, world: World): string[] {
  if (crisis.scope === "global") return [...world.stateIdsByCountry.keys()];
  if (crisis.countryIds.length > 0) return crisis.countryIds;
  const derived = new Set<string>();
  for (const stateId of crisis.regionIds) {
    const countryId = world.countryByState.get(stateId);
    if (countryId) derived.add(countryId);
  }
  return [...derived];
}

function crisisStateIds(crisis: LiveCrisis, world: World): string[] {
  if (crisis.scope === "global") return world.allStateIds;
  if (crisis.scope === "country") {
    return crisis.countryIds.flatMap((id) => world.stateIdsByCountry.get(id) ?? []);
  }
  return crisis.regionIds;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

async function loadInputs(
  db: Db,
  turn: number,
  defs: ReadonlyMap<string, CrisisDefinition>,
  countryIds: ReadonlySet<string>,
  world: World
): Promise<Map<string, Map<string, number>>> {
  const wanted = new Set<string>();
  for (const def of defs.values()) {
    for (const driver of def.severity.drivers) wanted.add(driver.input);
    if (def.pacing?.kind === "tracked") wanted.add(def.pacing.input);
  }
  const loaded = new Map<string, Map<string, number>>();
  // One context for every provider, so inputs that share a read load it once.
  const inputContext = { db, turn, countryIds, stateIdsByCountry: world.stateIdsByCountry };
  await Promise.all(
    [...wanted].map(async (input) => {
      const provider = getCrisisInputProvider(input);
      if (!provider) return;
      try {
        loaded.set(input, await provider.load(inputContext));
      } catch (error) {
        logger.error(COMPONENT, "input provider failed; reading as 0", error, { input });
      }
    })
  );
  return loaded;
}

function mergeHolders(
  perCountry: Map<string, OfficeHolders>[],
  countryIds: string[]
): OfficeHolders {
  const merged: Partial<Record<CrisisRole, Set<string>>> = {};
  for (const byCountry of perCountry) {
    for (const countryId of countryIds) {
      for (const [role, ids] of Object.entries(byCountry.get(countryId) ?? {})) {
        const set = (merged[role as CrisisRole] ??= new Set());
        for (const id of ids ?? []) set.add(id);
      }
    }
  }
  const result: OfficeHolders = {};
  for (const [role, set] of Object.entries(merged)) result[role as CrisisRole] = [...set];
  return result;
}

async function loadHolders(
  db: Db,
  turn: number,
  countryIds: ReadonlySet<string>
): Promise<Map<string, OfficeHolders>[]> {
  const loaded: Map<string, OfficeHolders>[] = [];
  for (const provider of listCrisisHolderProviders()) {
    try {
      loaded.push(await provider.load({ db, turn, countryIds }));
    } catch (error) {
      logger.error(COMPONENT, "holder provider failed; no inaction rows from it", error, {
        provider: provider.id,
      });
    }
  }
  return loaded;
}

/** Claim and return the opening instance inside the effect transaction. */
async function claimTurn(db: Db, crisisId: ObjectId, turn: number): Promise<LiveCrisis | null> {
  const claimed = await crisesCollection(db).findOneAndUpdate(
    {
      _id: crisisId,
      status: "active",
      $or: [
        { "v2.lastEvaluatedTurn": { $exists: false } },
        { "v2.lastEvaluatedTurn": { $lt: turn } },
      ],
    },
    { $set: { "v2.lastEvaluatedTurn": turn } },
    { returnDocument: "before", projection: LIVE_PROJECTION }
  );
  return claimed as LiveCrisis | null;
}

function toCrisisScope(scope: CrisisScope): Crisis["scope"] {
  if (scope === "global") return "global";
  if (scope === "national") return "country";
  return "region";
}

async function openApproved(
  db: Db,
  turn: number,
  approved: readonly CrisisOpenCandidate[]
): Promise<number> {
  const docs: Crisis[] = [];
  for (const candidate of approved) {
    const def = getCrisisDefinition(candidate.definitionId);
    if (!def) continue;
    docs.push({
      _id: new ObjectId(),
      name: def.label,
      description: def.label,
      scope: toCrisisScope(candidate.scope),
      countryIds: [...candidate.countryIds],
      regionIds: [...candidate.regionIds],
      status: "active",
      startTurn: turn,
      endTurn: null,
      durationTurns: null,
      effects: [],
      wireMessageOnStart: `${def.label} is developing.`,
      wireMessageOnEnd: `${def.label} has eased.`,
      createdBy: null,
      createdAt: new Date(),
      resolvedAt: null,
      autoGenerated: true,
      v2: createCrisisInstance(def, turn),
    });
  }
  if (docs.length === 0) return 0;
  await crisesCollection(db).insertMany(docs, { ordered: false });
  for (const doc of docs) {
    try {
      await logWireEvent("crisis_start", doc.wireMessageOnStart, {
        href: `/world/crises/${doc._id.toString()}`,
      });
    } catch (error) {
      logger.warn(COMPONENT, "opening wire event failed", { error: String(error) });
    }
  }
  return docs.length;
}

async function openNewCrises(
  db: Db,
  turn: number,
  stillActive: readonly DirectorActiveCrisis[]
): Promise<number> {
  const providers = listCrisisOpenCandidateProviders();
  if (providers.length === 0) return 0;
  const candidates: CrisisOpenCandidate[] = [];
  for (const provider of providers) {
    try {
      candidates.push(...(await provider.load({ db, turn })));
    } catch (error) {
      logger.error(COMPONENT, "open-candidate provider failed", error, { provider: provider.id });
    }
  }
  const known = candidates.filter((candidate) => getCrisisDefinition(candidate.definitionId));
  if (known.length === 0) return 0;
  const decision = decideOpenings(known as DirectorCandidate[], stillActive, turn);
  const byKey = new Map(known.map((candidate) => [candidate.key, candidate]));
  const approved = decision.approved.flatMap((candidate) => byKey.get(candidate.key) ?? []);
  try {
    return await openApproved(db, turn, approved);
  } catch (error) {
    logger.error(COMPONENT, "opening approved crises failed", error);
    return 0;
  }
}

async function loadFootprints(
  db: Db,
  turn: number,
  perCountry: Map<string, OfficeHolders>[]
): Promise<Map<string, HolderFootprint>> {
  const ids = new Set<string>();
  for (const byCountry of perCountry) {
    for (const holders of byCountry.values()) {
      for (const role of ["stateGovernor", "corpCeo"] as const) {
        for (const id of holders[role] ?? []) ids.add(id);
      }
    }
  }
  const footprints = new Map<string, HolderFootprint>();
  if (ids.size === 0) return footprints;
  for (const provider of listCrisisHolderProviders()) {
    if (!provider.loadFootprints) continue;
    try {
      const loaded = await provider.loadFootprints({ db, turn, holderIds: [...ids] });
      for (const [id, footprint] of loaded) footprints.set(id, footprint);
    } catch (error) {
      logger.error(COMPONENT, "footprint provider failed; local roles go unblamed", error, {
        provider: provider.id,
      });
    }
  }
  return footprints;
}

/**
 * Length each scripted crisis is currently scheduled to run: the stored length
 * less what collective aid and decisive responses have earned. Read in one query.
 */
async function loadScheduledLengths(
  db: Db,
  crises: readonly LiveCrisis[]
): Promise<Map<string, number | null>> {
  const lengths = new Map<string, number | null>();
  const withInteraction = crises.filter((crisis) => crisis.interactionDefinition);
  if (withInteraction.length === 0) return lengths;
  const interactions = await crisisInteractionsCollection(db)
    .find(
      { crisisId: { $in: withInteraction.map((crisis) => crisis._id) } },
      {
        projection: {
          crisisId: 1,
          collectiveCurrent: 1,
          collectiveTarget: 1,
          decisionTree: 1,
          resolutionPath: 1,
        },
      }
    )
    .toArray();
  const byCrisis = new Map(interactions.map((row) => [row.crisisId.toString(), row]));
  for (const crisis of withInteraction) {
    const interaction = byCrisis.get(crisis._id.toString());
    if (!interaction || crisis.durationTurns === null) continue;
    const reduction =
      calculateCollectiveReduction(interaction, crisis.durationTurns) +
      calculateDecisionDurationReduction(interaction);
    lengths.set(crisis._id.toString(), Math.max(1, crisis.durationTurns - reduction));
  }
  return lengths;
}

/** Stage a scripted crisis should be in this turn. Stages only move forward. */
function scriptedTransition(
  instance: CrisisInstance,
  turn: number,
  length: number | null
): StageTransition {
  const target = scriptedStageAt(turn - instance.startTurn, length);
  if (STAGE_INDEX[target] <= STAGE_INDEX[instance.stage]) {
    return { stage: instance.stage, changed: false, reason: "hold" };
  }
  return { stage: target, changed: true, reason: target === "resolved" ? "expired" : "threshold" };
}

async function finalizeScripted(
  db: Db,
  turn: number,
  ids: readonly ObjectId[],
  world: World
): Promise<void> {
  if (ids.length === 0) return;
  try {
    const docs = await crisesCollection(db)
      .find({ _id: { $in: [...ids] } })
      .toArray();
    const gameState = await getGameStateCore(db);
    await finalizeResolvedCrises(db, docs, turn, {
      year: gameState?.currentYear,
      allStateIds: world.allStateIds,
      statesByCountry: world.stateIdsByCountry,
    });
  } catch (error) {
    logger.error(COMPONENT, "closing scripted crises failed; retried next turn", error);
  }
}

function deliveryTarget(
  crisis: LiveCrisis,
  def: CrisisDefinition,
  stateIds: readonly string[],
  countryIds: readonly string[]
): DeliveryTarget {
  return {
    crisisId: crisis._id,
    regionIds: crisis.regionIds,
    scope: crisis.v2.scope,
    stateIds,
    countryIds,
    label: def.label,
    def,
  };
}

/**
 * Finishes the world writes of crises that closed before all of them landed.
 * Active crises retry inside their own step; a closed one is no longer stepped.
 */
async function retryClosedDeliveries(db: Db, turn: number): Promise<void> {
  try {
    const closed = (await crisesCollection(db)
      .find(
        { status: "resolved", "v2.pendingDelivery": { $exists: true } },
        { projection: LIVE_PROJECTION }
      )
      .toArray()) as LiveCrisis[];
    if (closed.length === 0) return;
    const world = await loadWorld(db, turn);
    for (const crisis of closed) {
      const def = getCrisisDefinition(crisis.v2.definitionId);
      if (!def) continue;
      await deliverPending(
        db,
        crisis.v2,
        deliveryTarget(crisis, def, crisisStateIds(crisis, world), crisisCountryIds(crisis, world)),
        turn
      );
    }
  } catch (error) {
    logger.error(COMPONENT, "retrying closed crisis deliveries failed; retried next turn", error);
  }
}

/**
 * Runs every active Crisis v2 instance one turn: fills driver inputs from the
 * sim, applies the lever uses recorded for it, steps severity and stage, routes
 * effect intents to the owning systems and writes the instance back in one bulk
 * write. A crisis that throws is skipped and the rest still run.
 */
export async function processCrisisV2Turn(
  db: Db,
  turn: number,
  { pauseOpenings = false }: { pauseOpenings?: boolean } = {}
): Promise<CrisisV2TurnResult> {
  ensureBuiltinCrisisV2Content();
  ensureLegacyCrisisContent();
  ensureCampaignCrisisContent();
  await retryClosedDeliveries(db, turn);
  const loadLive = () =>
    crisesCollection<LiveCrisis>(db)
      .find(
        { status: "active", "v2.definitionId": { $exists: true } },
        { projection: LIVE_PROJECTION }
      )
      .toArray();
  let crises = await loadLive();
  if (crises.length > 0) {
    // outcomes land on the instance before it is read for stepping
    const bills = await processCrisisEmergencyBills(db, turn);
    if (bills.failed > 0) crises = await loadLive();
  }

  if (crises.length === 0 && (pauseOpenings || listCrisisOpenCandidateProviders().length === 0)) {
    return EMPTY_RESULT;
  }

  ensureBuiltinCrisisHolderProviders();
  if (crises.length > 0) await runNppCrisisResponse(db, turn);
  const world: World =
    crises.length > 0
      ? await loadWorld(db, turn)
      : { allStateIds: [], stateIdsByCountry: new Map(), countryByState: new Map() };
  const result: CrisisV2TurnResult = { processed: 0, failed: 0, resolved: 0, opened: 0 };
  const stillActive: DirectorActiveCrisis[] = [];

  const runnable: { crisis: LiveCrisis; def: CrisisDefinition; activeIndex: number }[] = [];
  const missingDefinitions = new Set<string>();
  for (const crisis of crises) {
    const def = getCrisisDefinition(crisis.v2.definitionId);
    const lastSample = Math.max(
      crisis.v2.severityHistory.at(-1)?.turn ?? -Infinity,
      crisis.v2.lastEvaluatedTurn ?? -Infinity
    );
    if (!def) {
      missingDefinitions.add(crisis.v2.definitionId);
    } else if (lastSample < turn) {
      runnable.push({ crisis, def, activeIndex: stillActive.length });
    }
    stillActive.push({
      definitionId: crisis.v2.definitionId,
      scope: crisis.v2.scope,
      stage: crisis.v2.stage,
      countryIds: crisisCountryIds(crisis, world),
      startTurn: crisis.v2.startTurn,
    });
  }
  if (missingDefinitions.size > 0) {
    logger.warn(COMPONENT, "crises reference unregistered definitions; left untouched", {
      definitions: [...missingDefinitions],
    });
  }

  if (runnable.length > 0) {
    const defs = new Map(runnable.map(({ def }) => [def.id, def]));
    const countryIds = new Set(runnable.flatMap(({ crisis }) => crisisCountryIds(crisis, world)));
    const ids = runnable.map(({ crisis }) => crisis._id);
    const needsHolders = runnable.some(
      ({ crisis }) =>
        crisis.v2.stage === "signal" || crisis.v2.stage === "onset" || crisis.v2.stage === "peak"
    );
    const [inputs, leverRows, holderMaps] = await Promise.all([
      loadInputs(db, turn, defs, countryIds, world),
      crisisLeverUsesCollection(db)
        .find({ crisisId: { $in: ids }, appliedTurn: null, chargeState: { $ne: "pending" } })
        .toArray(),
      needsHolders ? loadHolders(db, turn, countryIds) : Promise.resolve([]),
    ]);
    const attributionIds = [
      ...runnable.flatMap(({ crisis }) => crisis.v2.ledger.map((row) => row.holderId)),
      ...leverRows.map((row) => row.holderId),
      ...holderMaps.flatMap((countries) =>
        [...countries.values()].flatMap((roles) => Object.values(roles).flat())
      ),
    ];
    const [attributions, footprints, scheduledLength] = await Promise.all([
      loadAccountabilityAttributions(db, attributionIds),
      needsHolders ? loadFootprints(db, turn, holderMaps) : new Map<string, HolderFootprint>(),
      loadScheduledLengths(
        db,
        runnable.filter(({ def }) => def.pacing?.kind === "scripted").map(({ crisis }) => crisis)
      ),
    ]);
    const usesByCrisis = new Map<string, CrisisLeverUse[]>();
    for (const row of leverRows) {
      const key = row.crisisId.toString();
      const list = usesByCrisis.get(key);
      if (list) list.push(row);
      else usesByCrisis.set(key, [row]);
    }

    const effectRegistry = getCrisisEffectRegistry();
    const scriptedResolved: ObjectId[] = [];
    const unsupportedTotals: Record<string, number> = {};
    const missingModules = new Set<string>();
    const resolvedCrises: LiveCrisis[] = [];

    const affectedRegions = new KeyedQueue();
    await runInLanes(runnable, 6, (candidate) =>
      affectedRegions.run(
        [
          ...crisisCountryIds(candidate.crisis, world).map((id) => `country:${id}`),
          ...crisisStateIds(candidate.crisis, world).map((id) => `region:${id}`),
          ...(usesByCrisis.get(candidate.crisis._id.toString()) ?? []).flatMap((use) =>
            use.countryId ? [`country:${use.countryId}`] : []
          ),
        ],
        () => stepCandidate(candidate)
      )
    );

    async function stepCandidate(candidate: (typeof runnable)[number]): Promise<void> {
      const { def } = candidate;
      try {
        const committed = await withSessionDb(db, async (db) => {
          const crisis = await claimTurn(db, candidate.crisis._id, turn);
          if (!crisis) return null;
          const writes: AnyBulkWriteOperation<Crisis>[] = [];
          const consumedUseIds: ObjectId[] = [];
          const unsupportedTotals: Record<string, number> = {};
          const missingModules = new Set<string>();
          const afterWrite: (() => Promise<void>)[] = [];
          const crisisCountries = crisisCountryIds(crisis, world);
          const driverInputs: Record<string, number> = {};
          const wantedInputs = def.severity.drivers.map((driver) => driver.input);
          if (def.pacing?.kind === "tracked") wantedInputs.push(def.pacing.input);
          for (const input of wantedInputs) {
            const byCountry = inputs.get(input);
            if (!byCountry) continue;
            driverInputs[input] = mean(
              crisisCountries.flatMap((id) =>
                byCountry.has(id) ? [byCountry.get(id) as number] : []
              )
            );
          }

          const prefetchedRows = usesByCrisis.get(crisis._id.toString()) ?? [];
          const rows = prefetchedRows.length
            ? await crisisLeverUsesCollection(db)
                .find({
                  _id: { $in: prefetchedRows.map((row) => row._id) },
                  appliedTurn: null,
                  chargeState: { $ne: "pending" },
                })
                .toArray()
            : [];
          const leverUses: LeverUse[] = rows.map((row) => ({
            leverId: row.leverId,
            holderId: row.holderId,
            intensity: row.intensity,
            ...(row.attribution ? { attribution: row.attribution } : {}),
          }));

          const before = crisis.v2;
          const step = computeSeverityStep(before, def, { turn, driverInputs, leverUses });
          let next = recordLeverUses(before, step.accepted, turn);
          const stateIds = crisisStateIds(crisis, world);
          const reach: CrisisReach = {
            scope: before.scope,
            stateIds: new Set(stateIds),
            sectors: def.affectedSectors,
          };
          const exposed = filterExposedHolders(
            mergeHolders(holderMaps, crisisCountries),
            footprints,
            reach
          );
          next = recordInaction(next, def, exposed, turn);
          next = {
            ...next,
            ledger: freezeAccountabilityAttributions(
              next.ledger,
              attributions,
              next.scope === "state" || next.scope === "local" ? crisis.regionIds : []
            ),
          };
          next = applySeverityStep(next, step, turn);
          const length = scheduledLength.get(crisis._id.toString()) ?? crisis.durationTurns;
          if (def.pacing?.kind === "tracked" && driverInputs[def.pacing.input] !== undefined) {
            next = applyTrackedSeverity(next, driverInputs[def.pacing.input]);
          }
          const scripted = def.pacing?.kind === "scripted";
          const transition = scripted
            ? scriptedTransition(next, turn, length)
            : nextStage(next, def, step.after, turn);
          next = applyTransition(next, transition, turn);
          const laid = layScars(
            def,
            next,
            scarTargets(next.scope, crisisCountries, crisis.regionIds),
            turn
          );
          if (laid.length > 0) next = { ...next, scars: [...next.scars, ...laid] };
          const forced = stepForcedEvents(def, next);
          next = { ...next, forced: forced.progress, lastEvaluatedTurn: turn };
          if (forced.fired.some((threshold) => threshold.event === "stateOfEmergency")) {
            next = { ...next, emergency: true };
          }
          const settling =
            !next.consequencesSettled && (next.stage === "aftermath" || next.stage === "resolved");
          if (settling || forced.fired.length > 0) {
            const owed = owedDelivery(next.pendingDelivery, {
              consequences: settling,
              forced: forced.fired,
            });
            next = {
              ...next,
              ...(settling ? { consequencesSettled: true } : {}),
              ...(owed ? { pendingDelivery: owed } : {}),
            };
          }

          const refs = scripted
            ? def.effectModules.filter((ref) => ref.moduleId !== LEGACY_STORED_EFFECTS_MODULE_ID)
            : def.effectModules;
          const evaluation = evaluateEffectModules(refs, effectRegistry, {
            instance: next,
            severity: next.severity,
            stage: next.stage,
            turn,
            countryIds: crisisCountries,
            regionIds: crisis.scope === "region" ? crisis.regionIds : [],
          });
          for (const id of evaluation.missing) missingModules.add(id);
          const intents: EffectIntent[] =
            next.emergency && next.stage !== "resolved"
              ? [...evaluation.intents, { kind: "approval", delta: EMERGENCY_APPROVAL_DRIFT }]
              : evaluation.intents;
          let v2Output: CrisisV2Output | undefined;
          if (intents.length > 0) {
            const routing = await routeEffectIntents(db, intents, {
              stateIds,
              countryIds: crisisCountries,
              crisisId: crisis._id,
              turn,
              temporaryApproval: true,
            });
            v2Output = routing.v2Output;
            for (const [kind, count] of Object.entries(routing.unsupported)) {
              unsupportedTotals[kind] = (unsupportedTotals[kind] ?? 0) + count;
            }
          }

          await routeStanceConsequences(db, {
            crisisId: crisis._id,
            definitionId: def.id,
            turn,
            accepted: step.accepted,
            rows,
            stateIdsByCountry: world.stateIdsByCountry,
          });

          if (scripted) {
            // Authored effects keep their original writers, so size and scoping
            // match what the crisis did before it ran on v2.
            const authored = legacyEffectsForTurn(crisis.effects, {
              turn,
              startTurn: crisis.startTurn,
              durationTurns: length,
              factor: Math.min(1, next.severity / SCRIPTED_REFERENCE_SEVERITY),
            });
            if (authored.length > 0 && stateIds.length > 0) {
              await applyCrisisTurnEffects(
                db,
                crisis as unknown as Crisis,
                authored,
                stateIds,
                world.countryByState,
                world.stateIdsByCountry,
                turn
              );
            }
          }

          const resolving = next.stage === "resolved";
          // A scripted crisis is closed by the shared finalizer, which also ends
          // its interactions and advances any chain; until then it stays active.
          const closesHere = resolving && !scripted;
          writes.push({
            updateOne: {
              filter: { _id: crisis._id, status: "active" },
              update: {
                $set: {
                  v2: next,
                  ...(v2Output ? { v2Output } : {}),
                  ...(laid.length > 0 ? { scarsHealUntil: scarHorizon(next.scars) } : {}),
                  ...(closesHere
                    ? { status: "resolved", endTurn: turn, resolvedAt: new Date() }
                    : {}),
                },
              },
            },
          });
          for (const row of rows) consumedUseIds.push(row._id);
          if (next.pendingDelivery) {
            const target = deliveryTarget(crisis, def, stateIds, crisisCountries);
            const instance = next;
            afterWrite.push(() => deliverPending(unboundDb(db), instance, target, turn));
          }
          const saved = await crisesCollection(db).bulkWrite(writes, { ordered: true });
          if (saved.matchedCount !== 1) throw new Error("Crisis changed before state publication");
          if (consumedUseIds.length)
            await crisisLeverUsesCollection(db).updateMany(
              { _id: { $in: consumedUseIds } },
              { $set: { appliedTurn: turn } }
            );
          return {
            crisis,
            before,
            next,
            resolving,
            scripted,
            afterWrite,
            unsupportedTotals,
            missingModules,
          };
        });
        if (!committed) return;
        for (const id of committed.missingModules) missingModules.add(id);
        for (const [kind, count] of Object.entries(committed.unsupportedTotals))
          unsupportedTotals[kind] = (unsupportedTotals[kind] ?? 0) + count;
        for (const run of committed.afterWrite) {
          try {
            await run();
          } catch (error) {
            logger.error(COMPONENT, "consequence delivery remains pending after commit", error);
          }
        }
        if (committed.resolving) {
          if (committed.scripted) scriptedResolved[candidate.activeIndex] = committed.crisis._id;
          else resolvedCrises[candidate.activeIndex] = committed.crisis;
          result.resolved += 1;
          const { activeIndex } = candidate;
          stillActive[activeIndex] = { ...stillActive[activeIndex], stage: "resolved" };
        }
        result.processed += 1;
      } catch (error) {
        result.failed += 1;
        logger.error(COMPONENT, "crisis step failed; skipped this turn", error, {
          crisisId: candidate.crisis._id.toString(),
          definitionId: def.id,
        });
      }
    }

    if (missingModules.size > 0) {
      logger.warn(COMPONENT, "definitions reference unregistered effect modules", {
        modules: [...missingModules],
      });
    }
    if (Object.keys(unsupportedTotals).length > 0) {
      logger.warn(COMPONENT, "unsupported intent kinds dropped", unsupportedTotals);
    }

    await finalizeScripted(db, turn, scriptedResolved.filter(Boolean), world);
    for (const crisis of resolvedCrises) {
      if (!crisis?.wireMessageOnEnd) continue;
      try {
        await logWireEvent("crisis_end", crisis.wireMessageOnEnd, {
          href: `/world/crises/${crisis._id.toString()}`,
        });
      } catch (error) {
        logger.warn(COMPONENT, "closing wire event failed", { error: String(error) });
      }
    }
  }

  try {
    await processCrisisScars(db, turn);
  } catch (error) {
    logger.error(COMPONENT, "scar pass failed", error);
  }
  if (!pauseOpenings) {
    result.opened = await openNewCrises(db, turn, stillActive);
    result.opened += (await runCrisisSpillover(db, turn)).opened;
  }
  return result;
}

/**
 * Sends each accepted stance pull's package (bonds, banks, jobs, approval,
 * election swing) to the country the holder acted for. The pulls are marked
 * applied before anything is routed, so a crash between the two drops a package
 * rather than replaying it onto a country twice.
 */
async function routeStanceConsequences(
  db: Db,
  args: {
    crisisId: ObjectId;
    definitionId: string;
    turn: number;
    accepted: readonly { use: { leverId: string; holderId: string; intensity?: number } }[];
    rows: readonly CrisisLeverUse[];
    stateIdsByCountry: ReadonlyMap<string, string[]>;
  }
): Promise<void> {
  const packages: { row: CrisisLeverUse; intents: EffectIntent[] }[] = [];
  for (const { use } of args.accepted) {
    const intents = stanceIntents(args.definitionId, use.leverId, use.intensity ?? 1);
    if (intents.length === 0) continue;
    const row = args.rows.find(
      (candidate) => candidate.leverId === use.leverId && candidate.holderId === use.holderId
    );
    if (!row?.countryId) continue;
    packages.push({ row, intents });
  }
  if (packages.length === 0) return;
  await crisisLeverUsesCollection(db).updateMany(
    { _id: { $in: packages.map(({ row }) => row._id) }, appliedTurn: null },
    { $set: { appliedTurn: args.turn } }
  );
  for (const { row, intents } of packages) {
    const countryId = row.countryId as string;
    await routeEffectIntents(db, intents, {
      stateIds: args.stateIdsByCountry.get(countryId) ?? [],
      countryIds: [countryId],
      crisisId: args.crisisId,
      turn: args.turn,
    });
  }
}
