import { writeCrisisApprovalPressure } from "@/lib/approval/nationalCrisisApproval";
import { ObjectId, type Db, type Document } from "mongodb";
import { logWireEvent } from "@/lib/wireEvent";
import { createNotifications } from "@/lib/notifications";
import { isMacroMetricPath } from "@/lib/macroMetrics/paths";
import {
  BOARD_TICK_DELTA_CAP,
  boardDeltaForLegacyEffect,
} from "@/lib/politicalLegislation/legacyEffectBridge";
import {
  applyBoardValueDeltasByRegion,
  type BoardDelta,
} from "@/lib/politicalLegislation/boardWrite";
import type { Crisis, CrisisEffect } from "@/lib/db/types/crisis";
import { getMetricDefinition } from "@/lib/constants/metricDefinitions";
import type { MetricCategoryId } from "@/lib/db/types";
import {
  createCrisisInteraction,
  getExpiredInteractions,
  autoResolveCrisisInteraction,
  calculateCollectiveReduction,
  calculateDecisionDurationReduction,
} from "@/lib/crises/interactionEngine";
import { processCrisisAidResolutions, reverseCrisisAidPenalties } from "@/lib/crises/aidFinalize";
import { processCrisisChain } from "@/lib/crises/crisisChain";
import { syncVietnamFront, VIETNAM_FRONT_NAME } from "@/lib/crises/vietnamFront";
import {
  normalizeVietnamLevel,
  setVietnamEscalationLevel,
} from "@/lib/crises/vietnamEscalationInterface";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resolveCrisisMetricPath } from "@/lib/crises/rules/metricPath";
import { resolveGlobalResponse } from "@/lib/livingConflict/globalResponse";
import { isCampaignCrisis } from "@/lib/livingConflict/campaignCrisis";
import { processLivingConflictsTurn } from "@/lib/livingConflict/processTurn";
import {
  livingVietnamAsLegacyState,
  retireLegacyVietnamCrises,
} from "@/lib/livingConflict/vietnamCompat";
import { getStatesCollection } from "@/lib/db/collections/states";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";

/**
 * Process active crises for the current turn.
 * - Flat effects applied on startTurn only; tick effects every turn
 * - Scope resolved to target stateIds; effects applied per region
 * - Auto-resolves crises that exceed durationTurns
 * - Emits wire events on crisis activation and resolution
 * - Handles crisis interactions (decision trees, collective contributions)
 *
 * Runs in Group 11 (Effects & Metrics) — parallel-safe with other phases.
 * Runs after corporations (Group 1a), before history snapshots (Group 13).
 */
/** Trim to a max length on a word boundary, appending an ellipsis when cut. */
function truncate(s: string | undefined | null, max: number): string {
  if (!s) return "";
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

export async function processCrisisTurn(
  db: Db,
  turn: number,
  currentYear?: number | null,
  { pauseOpenings = false }: { pauseOpenings?: boolean } = {}
): Promise<number> {
  // Penalty reversal follows aid finalization. The year and feature flag are independent.
  const [gameStateRead, aidSweep] = await Promise.allSettled([
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, livingConflictsEnabled: 1 } }
    ),
    (async () => {
      await processCrisisAidResolutions(db, turn);
      await reverseCrisisAidPenalties(db, turn);
    })(),
  ]);
  if (aidSweep.status === "rejected") throw aidSweep.reason;
  if (gameStateRead.status === "rejected") throw gameStateRead.reason;
  const gameState = gameStateRead.value;
  // Prefer the caller's authoritative calendar year: gameState.currentYear is
  // only stamped at turn end, so on the first turn of a new year it still holds
  // the prior year. Non-turn callers omit it and use the persisted value.
  const effectiveYear = currentYear ?? gameState?.currentYear;
  // Emergency kill switch. The system ships on, so only an explicit false stops it.
  if (!pauseOpenings && gameState?.livingConflictsEnabled !== false) {
    await processLivingConflictsTurn(db, turn, effectiveYear);
  }
  await retireLegacyVietnamCrises(db);
  // Fetch after living-conflict materialization so new response events receive
  // their start-turn effects, interaction, wire item, and notifications now.
  const [crises, vietnam] = await Promise.all([
    crisesCollection(db).find({ status: "active" }).toArray(),
    livingVietnamAsLegacyState(db),
  ]);
  setVietnamEscalationLevel(normalizeVietnamLevel(vietnam.level));
  // The ladder decides how deep the superpowers are in; the front is what that
  // adds up to on the ground.
  if (!pauseOpenings) {
    await announceVietnamFront(await syncVietnamFront(db, vietnam, turn));
  }

  if (crises.length === 0) return 0;

  const interactionCrisisIds = crises
    .filter((c) => !c.v2 && c.interactionDefinition)
    .map((c) => c._id);
  const needsTargetStates = crises.some(
    (crisis) => !crisis.v2 || (crisis.startTurn === turn && !isCampaignCrisis(crisis))
  );
  const [allStates, interactions] = await Promise.all([
    needsTargetStates
      ? getStatesCollection(db).then((states) =>
          states.find({}, { projection: { _id: 1, countryId: 1 } }).toArray()
        )
      : [],
    interactionCrisisIds.length > 0
      ? crisisInteractionsCollection(db)
          .find(
            { crisisId: { $in: interactionCrisisIds } },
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
          .toArray()
      : Promise.resolve([]),
  ]);
  const interactionByCrisisId = new Map(interactions.map((i) => [i.crisisId.toString(), i]));

  // country → stateId[] for scope resolution
  const statesByCountry = new Map<string, string[]>();
  for (const state of allStates) {
    const existing = statesByCountry.get(state.countryId) ?? [];
    existing.push(state._id);
    statesByCountry.set(state.countryId, existing);
  }
  const allStateIds = allStates.map((s) => s._id);

  // stateId → countryId for region-scoped approval effects
  const countryByState = new Map<string, string>();
  for (const state of allStates) {
    countryByState.set(state._id, state.countryId);
  }

  const toResolve: Crisis[] = [];

  for (const crisis of crises) {
    const targetStateIds = resolveScope(crisis, allStateIds, statesByCountry);

    // Crisis v2 documents take their effects and their end from the v2 phase;
    // this loop only announces them.
    // legacy-engine: the rest of the body is for documents without `v2`, removable once none are live.
    let effectiveDuration = crisis.durationTurns;
    if (!crisis.v2) {
      // Check for interaction-based duration reduction
      if (crisis.interactionDefinition) {
        const interaction = interactionByCrisisId.get(crisis._id.toString());
        if (interaction && effectiveDuration !== null) {
          // Two independent ways to shorten a crisis: funding a shared aid tally,
          // and taking a decisive response. A crisis carrying both earns both.
          const reduction =
            calculateCollectiveReduction(interaction, effectiveDuration) +
            calculateDecisionDurationReduction(interaction);
          effectiveDuration = Math.max(1, effectiveDuration - reduction);
        }
      }

      // Per-turn effects ramp DOWN linearly from full strength at onset to zero at
      // expiry (so a 24-turn crisis is at 50% by turn 12). One-time `flat`/`gdpLoss`
      // effects are not scaled — they fire once, at onset.
      const tickScale = tickDecayFactor(turn, crisis.startTurn, effectiveDuration);
      const effectsToApply = crisis.effects
        .filter(
          (e) => e.effectType === "tick" || (e.effectType === "flat" && turn === crisis.startTurn)
        )
        .map((e) => (e.effectType === "tick" ? { ...e, value: e.value * tickScale } : e));

      if (effectsToApply.length > 0 && targetStateIds.length > 0) {
        await applyCrisisTurnEffects(
          db,
          crisis,
          effectsToApply,
          targetStateIds,
          countryByState,
          statesByCountry,
          turn
        );
      }
    }

    // Activation turn only: announce to the wire + inbox, and materialize the
    // decision interaction. Admin-created crises run the same announcement at
    // creation time (see announceCrisisStart) since they never pass through this
    // `turn === startTurn` branch.
    if (turn === crisis.startTurn && !isCampaignCrisis(crisis)) {
      await announceCrisisStart(db, crisis, targetStateIds);

      if (crisis.interactionDefinition) {
        await createCrisisInteraction(db, crisis);
      }
    }

    // Expiry check: durationTurns null = indefinite; use effectiveDuration
    if (!crisis.v2 && effectiveDuration !== null && turn >= crisis.startTurn + effectiveDuration) {
      toResolve.push(crisis);
    }
  }

  const [expiredInteractions] = await Promise.all([
    getExpiredInteractions(db),
    finalizeResolvedCrises(db, toResolve, turn, {
      year: effectiveYear,
      allStateIds,
      statesByCountry,
    }),
  ]);
  for (const interaction of expiredInteractions) {
    try {
      await autoResolveCrisisInteraction(db, interaction._id);
    } catch (error) {
      console.error(`[crisisTurn] auto-resolve of interaction ${interaction._id} failed:`, error);
    }
  }

  return crises.length;
}

export interface FinalizeOptions {
  year?: number | null;
  allStateIds: string[];
  statesByCountry: Map<string, string[]>;
}

/**
 * Closes crises whose time is up: resolves shared response windows, flips the
 * lifecycle flag, closes open interactions, announces the end and advances any
 * chained family. Shared by the legacy loop and the Crisis v2 phase so a crisis
 * ends the same way whichever engine ran it. Idempotent on replay.
 */
export async function finalizeResolvedCrises(
  db: Db,
  crisesToResolve: Crisis[],
  turn: number,
  options: FinalizeOptions
): Promise<void> {
  let toResolve = crisesToResolve;
  // Shared response windows derive and apply their aggregate outcome before
  // the generic lifecycle close. The resolver is idempotent on replay, so a
  // crisis whose resolver throws stays active and retries alone next turn
  // instead of holding every other expiring crisis open with it.
  const resolvable: Crisis[] = [];
  for (const crisis of toResolve) {
    if (crisis.globalResponse) {
      try {
        await resolveGlobalResponse(db, crisis._id);
      } catch (error) {
        console.error(`[crisisTurn] global response for crisis ${crisis._id} failed:`, error);
        continue;
      }
    }
    resolvable.push(crisis);
  }
  toResolve = resolvable;
  if (toResolve.length === 0) return;
  const ids = toResolve.map((c) => c._id);
  await crisesCollection(db).updateMany(
    { _id: { $in: ids } },
    { $set: { status: "resolved", endTurn: turn, resolvedAt: new Date() } }
  );
  // Close any still-open interactions for the resolved crises. Multi-responder
  // global crises carry no decision deadline, so they never auto-resolve on a
  // timer; without this they would linger "open" after the crisis itself ended.
  // Each leader's effects were already applied at response time; this only
  // flips the lifecycle flag so the panel reads as resolved.
  await crisisInteractionsCollection(db).updateMany(
    { crisisId: { $in: ids }, resolvedAt: null },
    {
      $set: {
        currentNodeId: null,
        decisionDeadline: null,
        resolvedAt: new Date(),
        resolutionOutcome: "completed",
        updatedAt: new Date(),
      },
    }
  );
  for (const crisis of toResolve) {
    if (crisis.wireMessageOnEnd) {
      await logWireEvent("crisis_end", crisis.wireMessageOnEnd, {
        href: `/world/crises/${crisis._id.toString()}`,
      });
    }
    // Notify affected players of resolution
    const targetStateIds = resolveScope(crisis, options.allStateIds, options.statesByCountry);
    await notifyAffectedPlayers(db, crisis, targetStateIds, "crisis_end");
  }

  // A rung of a chained family ending is what advances the chain. The family's
  // own state decides what comes next, including nothing at all.
  await processCrisisChain(
    db,
    toResolve.filter((crisis) => crisis.chain?.family !== "vietnam"),
    turn,
    options.year ?? undefined
  );
}

/** Applies a turn's metric, approval, margin, inflation, GDP and stat effects to a crisis's scope. */
export async function applyCrisisTurnEffects(
  db: Db,
  crisis: Crisis,
  effects: CrisisEffect[],
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  turn: number
): Promise<void> {
  await Promise.all([
    applyMetricEffects(
      db,
      targetStateIds,
      effects.filter((e) => e.targetType === "metric")
    ),
    applyApprovalEffects(
      db,
      crisis,
      targetStateIds,
      countryByState,
      statesByCountry,
      effects.filter((e) => e.targetType === "approval"),
      turn
    ),
    applyProfitMarginEffects(
      db,
      targetStateIds,
      effects.filter((e) => e.targetType === "profitMargin")
    ),
    applyInflationEffects(
      db,
      crisis,
      targetStateIds,
      countryByState,
      statesByCountry,
      effects.filter((e) => e.targetType === "inflation")
    ),
    applyGdpLossEffects(
      db,
      targetStateIds,
      effects.filter((e) => e.targetType === "gdpLoss")
    ),
    applyStatEffects(
      db,
      crisis,
      targetStateIds,
      countryByState,
      statesByCountry,
      effects.filter((e) => e.targetType === "stat")
    ),
  ]);
}

/** Wire copy for a change in the Vietnam front's lifecycle. Silent on no change. */
async function announceVietnamFront(
  action: Awaited<ReturnType<typeof syncVietnamFront>>
): Promise<void> {
  if (!action) return;
  const message =
    action === "opened"
      ? `The ${VIETNAM_FRONT_NAME} opens as a shooting war.`
      : action === "reopened"
        ? `Fighting in the ${VIETNAM_FRONT_NAME} escalates again.`
        : action === "wound_down"
          ? `The ${VIETNAM_FRONT_NAME} is winding down as the superpowers step back.`
          : `The ${VIETNAM_FRONT_NAME} is over.`;
  await logWireEvent(action === "ended" ? "crisis_end" : "crisis_start", message);
}

/**
 * Linear ramp-down for per-turn (`tick`) effects: 1.0 at onset → 0 at expiry, so
 * a crisis's drag fades smoothly over its life (at the midpoint it is at 50%).
 * Indefinite crises (`duration` null/≤0) never fade — they hold full strength.
 */
export function tickDecayFactor(turn: number, startTurn: number, duration: number | null): number {
  if (duration === null || duration <= 0) return 1;
  const elapsed = turn - startTurn;
  return Math.max(0, Math.min(1, 1 - elapsed / duration));
}

/**
 * One-time real GDP-output loss (physical-destruction disasters). Each effect's
 * `value` is the fraction of the affected region's GDP destroyed; multiple losses
 * compound multiplicatively. Applied as `$mul` on `state.gdp` so the economy
 * regrows from the reduced base on subsequent turns (the loss persists).
 */
async function applyGdpLossEffects(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  if (effects.length === 0 || targetStateIds.length === 0) return;

  let factor = 1;
  for (const effect of effects) {
    const fraction = Math.max(0, Math.min(0.95, Math.abs(effect.value)));
    factor *= 1 - fraction;
  }
  if (factor >= 1) return;

  await statesCollection<Document>(db).updateMany(
    { _id: { $in: targetStateIds.map((id) => id as unknown as import("mongodb").ObjectId) } },
    { $mul: { gdp: factor } }
  );
}

function resolveScope(
  crisis: Crisis,
  allStateIds: string[],
  statesByCountry: Map<string, string[]>
): string[] {
  if (crisis.scope === "global") return allStateIds;
  if (crisis.scope === "country") {
    return crisis.countryIds.flatMap((cId) => statesByCountry.get(cId) ?? []);
  }
  return crisis.regionIds;
}

/**
 * Resolve a crisis's affected state IDs on its own, for callers outside the turn
 * loop (which already has the state map in hand). Region scope is stored as state
 * IDs directly; country/global need the states collection.
 */
async function resolveCrisisTargetStateIds(db: Db, crisis: Crisis): Promise<string[]> {
  if (crisis.scope === "region") return crisis.regionIds;
  const states = await (
    await getStatesCollection(db)
  )
    .find({}, { projection: { _id: 1, countryId: 1 } })
    .toArray();
  if (crisis.scope === "global") return states.map((s) => s._id);
  const countries = new Set(crisis.countryIds);
  return states.filter((s) => countries.has(s.countryId)).map((s) => s._id);
}

/**
 * Announce a crisis at its start: emit the `crisis_start` wire event and
 * notify players in affected states.
 *
 * Shared by the turn processor (auto-spawned crises, on the start turn) and
 * the admin create route (startTurn already past, so the turn loop never
 * announces it), keeping the announcement identical on both paths.
 *
 * Fires exactly once per crisis; the two paths never both run for one crisis.
 */
export async function announceCrisisStart(
  db: Db,
  crisis: Crisis,
  targetStateIds?: string[]
): Promise<void> {
  const stateIds = targetStateIds ?? (await resolveCrisisTargetStateIds(db, crisis));
  await logWireEvent("crisis_start", crisis.wireMessageOnStart, {
    href: `/world/crises/${crisis._id.toString()}`,
  });
  await notifyAffectedPlayers(db, crisis, stateIds, "crisis_start");
}

async function notifyAffectedPlayers(
  db: Db,
  crisis: Crisis,
  targetStateIds: string[],
  type: "crisis_start" | "crisis_end"
): Promise<void> {
  // Find all characters in affected states
  const characters = await charactersCollection(db)
    .find({
      homeState: { $in: targetStateIds },
      active: { $ne: false },
    })
    .project({ _id: 1, userId: 1 })
    .toArray();

  const userIds = [...new Set(characters.map((c) => c.userId?.toString()).filter(Boolean))];
  if (userIds.length === 0) return;

  const title = type === "crisis_start" ? crisis.name : `${crisis.name} is over`;
  const wireCopy =
    type === "crisis_start" ? crisis.wireMessageOnStart?.trim() : crisis.wireMessageOnEnd?.trim();
  const sameAsTitle = wireCopy?.replace(/[.!?]+$/, "") === title.replace(/[.!?]+$/, "");
  const message =
    wireCopy && !sameAsTitle
      ? wireCopy
      : type === "crisis_start"
        ? truncate(crisis.description, 160) ||
          "Open the crisis to see who is affected and how to respond."
        : "Open the crisis to review how it ended.";

  // The end of a crisis is news, not a task: its own type keeps it out of the
  // action-required filter and off the lock screen.
  const notifications = userIds.map((userId) => ({
    userId: new ObjectId(userId),
    type: type === "crisis_start" ? ("crisis" as const) : ("crisis_resolved" as const),
    title,
    message,
    metadata: { crisisId: crisis._id.toString(), crisisStartTurn: crisis.startTurn },
  }));

  await createNotifications(notifications);
}

async function applyMetricEffects(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  if (effects.length === 0) return;

  // Accumulate all metric deltas per path, then apply them as ONE aggregation-
  // pipeline update clamped to the metric's bounds (S8: the old bare `$inc`
  // could push a metric arbitrarily far out of range and the excursion
  // persisted forever). Bound source: metricDefinitions minValue/maxValue with
  // the same `?? 0` / `?? 100` defaults processStateMetrics uses for its own
  // clamp — crisis effects can target ANY stateMetrics field (not just engine
  // registry nodes), and metricDefinitions is the write-path-authoritative
  // range for that collection. Mirrors the profitMargin pipeline clamp below.
  const deltas: Record<string, { delta: number; min: number; max: number; recurring: boolean }> =
    {};
  for (const effect of effects) {
    if (effect.metricCategory && effect.metricField) {
      const metricPath = resolveCrisisMetricPath(effect.metricCategory, effect.metricField);
      const path = `${metricPath.category}.${metricPath.field}.value`;
      const def = getMetricDefinition(metricPath.category as MetricCategoryId, metricPath.field);
      const entry = deltas[path] ?? {
        delta: 0,
        min: metricPath.bounds?.[0] ?? def?.minValue ?? 0,
        max: metricPath.bounds?.[1] ?? def?.maxValue ?? 100,
        recurring: false,
      };
      entry.delta += effect.value;
      // A path carrying ANY per-turn effect is capped as recurring, the
      // conservative read on the one turn where a flat onset shock shares it.
      entry.recurring ||= effect.effectType === "tick";
      deltas[path] = entry;
    }
  }
  if (Object.keys(deltas).length === 0 || targetStateIds.length === 0) return;

  // Routing mirrors crises/applyEffects: macro paths -> macroMetrics for every
  // target region, political paths -> each region's board. The macro half gets
  // the S8 clamped aggregation-pipeline update so a crisis can never push a
  // metric out of its definition bounds; the board half is clamped 0-100 by
  // `applyBoardDelta` itself.
  const macroDeltas: typeof deltas = {};
  const politicalDeltas: typeof deltas = {};
  for (const [path, entry] of Object.entries(deltas)) {
    (isMacroMetricPath(path) ? macroDeltas : politicalDeltas)[path] = entry;
  }
  const clampedSet = (bucket: typeof deltas): Record<string, unknown> => {
    const set: Record<string, unknown> = { lastUpdated: "$$NOW" };
    for (const [path, { delta, min, max }] of Object.entries(bucket)) {
      // $ifNull preserves the old $inc upsert-ish semantics for a missing
      // field (treated as 0, then clamped) instead of erroring on null.
      set[path] = {
        $max: [min, { $min: [max, { $add: [{ $ifNull: [`$${path}`, 0] }, delta] }] }],
      };
    }
    return set;
  };

  const writes: Array<Promise<unknown>> = [];
  if (Object.keys(macroDeltas).length > 0) {
    writes.push(
      macroMetricsCollection<Document>(db).updateMany(
        { _id: { $in: targetStateIds.map((id) => id as unknown as import("mongodb").ObjectId) } },
        [{ $set: clampedSet(macroDeltas) }]
      )
    );
  }
  // The per-turn political half, as a VALUE shift — the same events channel and
  // the same reasoning as the one-off effects in crises/applyEffects: a crisis
  // damages something and the damage heals, which is what the dynamics phase's
  // drift gives a value. A residual would make an ongoing crisis permanently
  // redefine the country's equilibrium every turn it runs.
  //
  // The bridge takes "category.metricId", so the trailing `.value` that the
  // legacy `$set` path carries is dropped.
  const boardDeltas: BoardDelta[] = [];
  for (const [path, { delta, recurring }] of Object.entries(politicalDeltas)) {
    const [category, metricId] = path.split(".");
    // Recurring effects get the per-turn slice of the cap, so a crisis that
    // runs for its whole duration lands the same total bend as a one-off shock
    // rather than 24 of them. Without this the grid-failure tick zeroed
    // `infrastructure.utilities` outright, which then held its own trigger
    // condition true for good.
    const hit = boardDeltaForLegacyEffect(
      category,
      metricId,
      delta,
      undefined,
      recurring ? BOARD_TICK_DELTA_CAP : undefined
    );
    if (!hit) continue;
    boardDeltas.push({ familyId: hit.familyId, scoreDelta: hit.scoreDelta });
  }
  if (boardDeltas.length > 0)
    writes.push(
      applyBoardValueDeltasByRegion(db, new Map(targetStateIds.map((id) => [id, boardDeltas])))
    );

  await Promise.all(writes);
}

async function applyApprovalEffects(
  db: Db,
  crisis: Crisis,
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  effects: CrisisEffect[],
  turn: number
): Promise<void> {
  if (effects.length === 0) return;

  const approvalDelta = effects.reduce((sum, e) => sum + e.value, 0);

  // Deduplicate affected countries — region-scoped crises derive from parent country
  let affectedCountries: string[];
  if (crisis.scope === "global") {
    affectedCountries = [...statesByCountry.keys()];
  } else if (crisis.scope === "country") {
    affectedCountries = crisis.countryIds as string[];
  } else {
    const countries = new Set<string>();
    for (const stateId of targetStateIds) {
      const countryId = countryByState.get(stateId);
      if (countryId) countries.add(countryId);
    }
    affectedCountries = [...countries];
  }

  await writeCrisisApprovalPressure(
    db,
    affectedCountries,
    crisis._id,
    "authored",
    turn,
    approvalDelta
  );
}

async function applyInflationEffects(
  db: Db,
  crisis: Crisis,
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  effects: CrisisEffect[]
): Promise<void> {
  if (effects.length === 0) return;

  const delta = effects.reduce((sum, e) => sum + e.value, 0);
  if (delta === 0) return;

  // Same country derivation as approval — region-scoped crises map to parent country.
  let affectedCountries: string[];
  if (crisis.scope === "global") {
    affectedCountries = [...statesByCountry.keys()];
  } else if (crisis.scope === "country") {
    affectedCountries = crisis.countryIds as string[];
  } else {
    const countries = new Set<string>();
    for (const stateId of targetStateIds) {
      const countryId = countryByState.get(stateId);
      if (countryId) countries.add(countryId);
    }
    affectedCountries = [...countries];
  }

  if (affectedCountries.length > 0) {
    // Bumps the real national inflation rate; the per-turn inflation recalc then
    // blends it through inertia, so a crisis shock decays over subsequent turns.
    await federalBudgetCollection(db).updateMany(
      { countryId: { $in: affectedCountries } },
      {
        $inc: { "economicFactors.inflationRate": delta },
        $set: { "economicFactors.lastUpdated": new Date() },
      }
    );
  }
}

async function applyProfitMarginEffects(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  if (effects.length === 0) return;

  const updates: Array<{ filter: Record<string, unknown>; update: Document[] }> = [];
  for (const effect of effects) {
    if (effect.effectType === "decay") continue;
    const filter: Record<string, unknown> = { stateId: { $in: targetStateIds } };
    if (effect.sectorType) filter.sectorType = effect.sectorType;
    if (effect.strategyId) filter.strategyId = effect.strategyId;

    updates.push({
      filter,
      update: [
        {
          $set: {
            profitMargin: {
              $max: [0, { $min: [100, { $add: ["$profitMargin", effect.value] }] }],
            },
          },
        },
      ],
    });
  }
  if (updates.length === 1) {
    await corporateSectorsCollection<Document>(db).updateMany(updates[0].filter, updates[0].update);
  } else if (updates.length > 1) {
    // Overlapping effects clamp in order, even when they target the same sector.
    await corporateSectorsCollection<Document>(db).bulkWrite(
      updates.map((updateMany) => ({ updateMany })),
      { ordered: true }
    );
  }
}

/**
 * Apply stat-loss effects to characters affected by a crisis.
 * Characters in the affected scope lose the specified stat points.
 */
async function applyStatEffects(
  db: Db,
  crisis: Crisis,
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  effects: CrisisEffect[]
): Promise<void> {
  if (effects.length === 0) return;

  // Build a map: statKey -> total drop
  const dropsByStat: Record<string, number> = {};
  for (const effect of effects) {
    if (!effect.statKey) continue;
    dropsByStat[effect.statKey] = (dropsByStat[effect.statKey] ?? 0) + Math.abs(effect.value);
  }

  const statKeys = Object.keys(dropsByStat);
  if (statKeys.length === 0) return;

  // Resolve affected characters by scope
  const filter: Record<string, unknown> = { retiredAt: null };
  if (crisis.scope === "global") {
    // All active characters
  } else if (crisis.scope === "country") {
    const affectedCountries = crisis.countryIds as string[];
    filter["currentOffice.countryId"] = { $in: affectedCountries };
  } else {
    filter["currentOffice.stateId"] = { $in: targetStateIds };
  }

  const chars = await charactersCollection<{ _id: ObjectId; stats?: Record<string, number> }>(db)
    .find(filter, { projection: { _id: 1, stats: 1 } })
    .toArray();

  const ops: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $set: { stats: Record<string, number>; updatedAt: Date } };
    };
  }> = [];

  for (const char of chars) {
    if (!char.stats) continue;
    const nextStats = { ...char.stats };
    for (const key of statKeys) {
      if (nextStats[key] != null) {
        nextStats[key] = Math.min(10, Math.max(1, nextStats[key] - dropsByStat[key]));
      }
    }
    ops.push({
      updateOne: {
        filter: { _id: char._id },
        update: { $set: { stats: nextStats, updatedAt: new Date() } },
      },
    });
  }

  if (ops.length > 0) {
    await charactersCollection<Document>(db).bulkWrite(ops);
  }
}

export { applyProfitMarginEffects as applyProfitMarginEffectsForTest };
