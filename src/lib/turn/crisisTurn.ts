import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { ensureGovernmentApproval } from "@/lib/approval/ensureGovernmentApproval";
import { ObjectId, type Collection, type Db, type Document, type UpdateManyModel } from "mongodb";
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
import { createCrisisInteraction } from "@/lib/crises/createCrisisInteraction";
import {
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
import { isTargetedApprovalGroup } from "@/lib/crises/rules/approvalGroups";
import { clampCrisisTurnInflationDelta } from "@/lib/crises/rules/inflationShock";
import { resolveGlobalResponse } from "@/lib/livingConflict/globalResponse";
import { isCampaignCrisis } from "@/lib/livingConflict/campaignCrisis";
import {
  processLivingConflictsTurn,
  type DeferConflictSideEffect,
} from "@/lib/livingConflict/processTurn";
import {
  livingVietnamAsLegacyState,
  retireLegacyVietnamCrises,
} from "@/lib/livingConflict/vietnamCompat";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { crisisInteractionsCollection } from "@/lib/db/repositories/crisisInteractions";
import { logger } from "@/lib/observability/logger";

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
  {
    pauseOpenings = false,
    deferSideEffect,
  }: {
    pauseOpenings?: boolean;
    deferSideEffect?: DeferConflictSideEffect;
  } = {}
): Promise<number> {
  // Penalty reversal follows aid finalization. The year and feature flag are independent.
  const [gameStateRead, aidSweep] = await Promise.allSettled([
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, livingConflictsEnabled: 1 } }
    ),
    (async () => {
      await processCrisisAidResolutions(db, turn, deferSideEffect);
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
  const livingConflicts =
    !pauseOpenings && gameState?.livingConflictsEnabled !== false
      ? await processLivingConflictsTurn(db, turn, effectiveYear, deferSideEffect)
      : undefined;
  await retireLegacyVietnamCrises(db);
  // Fetch after living-conflict materialization so new response events receive
  // their start-turn effects, interaction, wire item, and notifications now.
  const [crises, vietnam] = await Promise.all([
    crisesCollection(db).find({ status: "active" }).toArray(),
    livingConflicts?.vietnam ?? livingVietnamAsLegacyState(db),
  ]);
  setVietnamEscalationLevel(normalizeVietnamLevel(vietnam.level));
  // The ladder decides how deep the superpowers are in; the front is what that
  // adds up to on the ground.
  if (!pauseOpenings) {
    await announceVietnamFront(await syncVietnamFront(db, vietnam, turn), deferSideEffect);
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
      ? statesCollection(db)
          .find({}, { projection: { _id: 1, countryId: 1 } })
          .toArray()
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
  const starting: Array<{ crisis: Crisis; targetStateIds: string[] }> = [];
  const batch = newCrisisEffectBatch();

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
      // effects are not scaled - they fire once, at onset.
      const tickScale = tickDecayFactor(turn, crisis.startTurn, effectiveDuration);
      const effectsToApply = crisis.effects
        .filter(
          (e) => e.effectType === "tick" || (e.effectType === "flat" && turn === crisis.startTurn)
        )
        .map((e) => (e.effectType === "tick" ? { ...e, value: e.value * tickScale } : e));

      if (effectsToApply.length > 0 && targetStateIds.length > 0) {
        collectCrisisTurnEffects(
          batch,
          crisis,
          effectsToApply,
          targetStateIds,
          countryByState,
          statesByCountry,
          turn
        );
      }
    }

    if (turn === crisis.startTurn && !isCampaignCrisis(crisis)) {
      starting.push({ crisis, targetStateIds });
    }

    // Expiry check: durationTurns null = indefinite; use effectiveDuration
    if (!crisis.v2 && effectiveDuration !== null && turn >= crisis.startTurn + effectiveDuration) {
      toResolve.push(crisis);
    }
  }

  await writeCrisisEffectBatch(db, batch);
  for (const { crisis, targetStateIds } of starting) {
    await announceCrisisStart(db, crisis, targetStateIds, deferSideEffect);
    if (crisis.interactionDefinition) await createCrisisInteraction(db, crisis);
  }

  const [expiredInteractions] = await Promise.all([
    getExpiredInteractions(db),
    finalizeResolvedCrises(db, toResolve, turn, {
      year: effectiveYear,
      allStateIds,
      statesByCountry,
      deferSideEffect,
    }),
  ]);
  for (const interaction of expiredInteractions) {
    try {
      await autoResolveCrisisInteraction(db, interaction._id);
    } catch (error) {
      logger.error("crisisTurn", `auto-resolve of interaction ${interaction._id} failed`, error);
    }
  }

  return crises.length;
}

export interface FinalizeOptions {
  year?: number | null;
  allStateIds: string[];
  statesByCountry: Map<string, string[]>;
  deferSideEffect?: DeferConflictSideEffect;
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
        logger.error("crisisTurn", `global response for crisis ${crisis._id} failed`, error);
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
    const targetStateIds = resolveScope(crisis, options.allStateIds, options.statesByCountry);
    await publishCrisisSideEffect(options.deferSideEffect, "crisisTurn.end", async () => {
      if (crisis.wireMessageOnEnd) {
        await logWireEvent("crisis_end", crisis.wireMessageOnEnd, {
          href: `/world/crises/${crisis._id.toString()}`,
        });
      }
      await notifyAffectedPlayers(db, crisis, targetStateIds, "crisis_end");
    });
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

export type CrisisEffectTarget = Pick<Crisis, "_id" | "scope" | "countryIds">;

/** Applies a turn's metric, approval, margin, inflation, GDP and stat effects to a crisis's scope. */
export async function applyCrisisTurnEffects(
  db: Db,
  crisis: CrisisEffectTarget,
  effects: CrisisEffect[],
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  turn: number
): Promise<void> {
  const batch = newCrisisEffectBatch();
  collectCrisisTurnEffects(
    batch,
    crisis,
    effects,
    targetStateIds,
    countryByState,
    statesByCountry,
    turn
  );
  await writeCrisisEffectBatch(db, batch);
}

type ApprovalRow = Document & { _id: string };

function newCrisisEffectBatch() {
  return {
    board: new Map<string, BoardDelta[]>(),
    macro: [] as UpdateManyModel<StateMetrics>[],
    inflationByCountry: new Map<string, number>(),
    approvals: [] as UpdateManyModel<ApprovalRow>[],
    approvalCountries: new Set<string>(),
    sectors: [] as UpdateManyModel<Document>[],
    states: [] as UpdateManyModel<State>[],
    stats: [] as StatChange[],
  };
}

type CrisisEffectBatch = ReturnType<typeof newCrisisEffectBatch>;

function collectCrisisTurnEffects(
  batch: CrisisEffectBatch,
  crisis: CrisisEffectTarget,
  effects: CrisisEffect[],
  targetStateIds: string[],
  countryByState: Map<string, string>,
  statesByCountry: Map<string, string[]>,
  turn: number
): void {
  collectMetricEffects(
    batch,
    targetStateIds,
    effects.filter((e) => e.targetType === "metric")
  );
  const approvalDelta = effects
    .filter((e) => e.targetType === "approval" && !isTargetedApprovalGroup(e.metricCategory))
    .reduce((sum, e) => sum + e.value, 0);
  const inflationDelta = effects
    .filter((e) => e.targetType === "inflation")
    .reduce((sum, e) => sum + e.value, 0);
  const countries =
    crisis.scope === "global"
      ? [...statesByCountry.keys()]
      : crisis.scope === "country"
        ? crisis.countryIds
        : [...new Set(targetStateIds.flatMap((id) => countryByState.get(id) ?? []))];
  if (approvalDelta !== 0 && countries.length) {
    for (const country of countries) batch.approvalCountries.add(country);
    batch.approvals.push({
      filter: { _id: { $in: countries } },
      update: {
        $set: {
          [`nationalCrisisApproval.authored_${crisis._id.toHexString()}`]: [
            { delta: approvalDelta, startsAtTurn: turn, expiresAtTurn: turn + 1 },
          ],
        },
      },
    });
  }
  if (inflationDelta !== 0 && countries.length) {
    for (const country of countries) {
      batch.inflationByCountry.set(
        country,
        (batch.inflationByCountry.get(country) ?? 0) + inflationDelta
      );
    }
  }
  const gdpLoss = gdpLossUpdate(
    targetStateIds,
    effects.filter((e) => e.targetType === "gdpLoss")
  );
  if (gdpLoss) batch.states.push(gdpLoss);
  batch.sectors.push(
    ...profitMarginUpdates(
      targetStateIds,
      effects.filter((e) => e.targetType === "profitMargin")
    )
  );
  const statChange = collectStatChange(
    crisis,
    targetStateIds,
    effects.filter((e) => e.targetType === "stat")
  );
  if (statChange) batch.stats.push(statChange);
}

async function writeOrderedUpdates<T extends Document>(
  collection: () => Collection<T>,
  updates: UpdateManyModel<T>[]
): Promise<void> {
  if (!updates.length) return;
  const target = collection();
  if (updates.length === 1) {
    const [{ filter, update }] = updates;
    await target.updateMany(filter, update);
  } else {
    await target.bulkWrite(
      updates.map((updateMany) => ({ updateMany })),
      { ordered: true }
    );
  }
}

async function writeCrisisEffectBatch(db: Db, batch: CrisisEffectBatch): Promise<void> {
  const budgetUpdates: UpdateManyModel<Document>[] = [];
  if (batch.inflationByCountry.size > 0) {
    const countriesByDelta = new Map<number, string[]>();
    for (const [country, rawDelta] of batch.inflationByCountry) {
      const clamped = clampCrisisTurnInflationDelta(rawDelta);
      if (clamped === 0) continue;
      const list = countriesByDelta.get(clamped);
      if (list) list.push(country);
      else countriesByDelta.set(clamped, [country]);
    }
    const now = new Date();
    for (const [delta, countries] of countriesByDelta) {
      budgetUpdates.push({
        filter: { countryId: { $in: countries } },
        update: {
          $inc: { "economicFactors.inflationRate": delta },
          $set: { "economicFactors.lastUpdated": now },
        },
      });
    }
  }
  const writeApprovals = async () => {
    if (!batch.approvals.length) return;
    await ensureGovernmentApproval(db, [...batch.approvalCountries]);
    await writeOrderedUpdates(
      () => governmentApprovalsCollection<ApprovalRow>(db),
      batch.approvals
    );
  };
  await Promise.all([
    applyBoardValueDeltasByRegion(db, batch.board),
    writeOrderedUpdates(() => macroMetricsCollection(db), batch.macro),
    writeOrderedUpdates(() => federalBudgetCollection<Document>(db), budgetUpdates),
    writeApprovals(),
    writeOrderedUpdates(() => corporateSectorsCollection<Document>(db), batch.sectors),
    writeOrderedUpdates(() => statesCollection(db), batch.states),
    applyStatChanges(db, batch.stats),
  ]);
}

async function publishCrisisSideEffect(
  defer: DeferConflictSideEffect | undefined,
  label: string,
  work: () => Promise<void>
): Promise<void> {
  if (defer) defer(label, work);
  else await work();
}

/** Wire copy for a change in the Vietnam front's lifecycle. Silent on no change. */
async function announceVietnamFront(
  action: Awaited<ReturnType<typeof syncVietnamFront>>,
  deferSideEffect?: DeferConflictSideEffect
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
  await publishCrisisSideEffect(deferSideEffect, "crisisTurn.vietnamFront", () =>
    logWireEvent(action === "ended" ? "crisis_end" : "crisis_start", message)
  );
}

/**
 * Linear ramp-down for per-turn (`tick`) effects: 1.0 at onset → 0 at expiry, so
 * a crisis's drag fades smoothly over its life (at the midpoint it is at 50%).
 * Indefinite crises (`duration` null/≤0) never fade - they hold full strength.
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
function gdpLossUpdate(
  targetStateIds: string[],
  effects: CrisisEffect[]
): UpdateManyModel<State> | undefined {
  if (effects.length === 0 || targetStateIds.length === 0) return;

  let factor = 1;
  for (const effect of effects) {
    const fraction = Math.max(0, Math.min(0.95, Math.abs(effect.value)));
    factor *= 1 - fraction;
  }
  if (factor >= 1) return;

  return {
    filter: { _id: { $in: targetStateIds } },
    update: { $mul: { gdp: factor } },
  };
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
  const states = await statesCollection(db)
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
  targetStateIds?: string[],
  deferSideEffect?: DeferConflictSideEffect
): Promise<void> {
  await publishCrisisSideEffect(deferSideEffect, "crisisTurn.start", async () => {
    const stateIds = targetStateIds ?? (await resolveCrisisTargetStateIds(db, crisis));
    await logWireEvent("crisis_start", crisis.wireMessageOnStart, {
      href: `/world/crises/${crisis._id.toString()}`,
    });
    await notifyAffectedPlayers(db, crisis, stateIds, "crisis_start");
  });
}

async function notifyAffectedPlayers(
  db: Db,
  crisis: Crisis,
  targetStateIds: string[],
  type: "crisis_start" | "crisis_end"
): Promise<void> {
  // Only notify players who hold an office or lead a corporation in the affected
  // area; passive residents do not need per-crisis inbox spam.
  const characters = await charactersCollection(db)
    .find({
      active: { $ne: false },
      $or: [
        { homeState: { $in: targetStateIds } },
        { "currentOffice.stateId": { $in: targetStateIds } },
      ],
    })
    .project<{ _id: ObjectId; userId?: ObjectId; currentOffice?: unknown }>({
      _id: 1,
      userId: 1,
      currentOffice: 1,
    })
    .toArray();

  const officeHolders = characters.filter((c) => Boolean(c.currentOffice));
  let recipientChars = officeHolders;
  if (type === "crisis_start" && characters.length > officeHolders.length) {
    try {
      const candidateIds = characters.filter((c) => !c.currentOffice).map((c) => c._id);
      const ceoIds = new Set<string>();
      if (candidateIds.length > 0) {
        const sectors = await corporateSectorsCollection(db)
          .find({ stateId: { $in: targetStateIds } }, { projection: { corporationId: 1 } })
          .toArray();
        const corpIds = sectors
          .map((s) => s.corporationId)
          .filter((id): id is ObjectId => Boolean(id));
        if (corpIds.length > 0) {
          const { corporationsCollection } = await import("@/lib/db/repositories/corporations");
          const corps = await corporationsCollection(db)
            .find(
              { _id: { $in: corpIds }, ceoId: { $in: candidateIds }, ceoVacant: { $ne: true } },
              { projection: { ceoId: 1 } }
            )
            .toArray();
          for (const corp of corps) {
            if (corp.ceoId) ceoIds.add(corp.ceoId.toString());
          }
        }
      }
      recipientChars = characters.filter(
        (c) => Boolean(c.currentOffice) || ceoIds.has(c._id.toString())
      );
    } catch {
      recipientChars = officeHolders;
    }
  }

  const userIds = [...new Set(recipientChars.map((c) => c.userId?.toString()).filter(Boolean))];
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

function collectMetricEffects(
  batch: CrisisEffectBatch,
  targetStateIds: string[],
  effects: CrisisEffect[]
): void {
  if (effects.length === 0) return;

  // Accumulate all metric deltas per path, then apply them as ONE aggregation-
  // pipeline update clamped to the metric's bounds (S8: the old bare `$inc`
  // could push a metric arbitrarily far out of range and the excursion
  // persisted forever). Bound source: metricDefinitions minValue/maxValue with
  // the same `?? 0` / `?? 100` defaults processStateMetrics uses for its own
  // clamp - crisis effects can target ANY stateMetrics field (not just engine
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

  if (Object.keys(macroDeltas).length > 0) {
    batch.macro.push({
      filter: { _id: { $in: targetStateIds } },
      update: [{ $set: clampedSet(macroDeltas) }],
    });
  }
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
  if (boardDeltas.length > 0) {
    // Apply each delta in crisis order so every step retains its own clamp.
    for (const id of new Set(targetStateIds)) {
      const deltas = batch.board.get(id) ?? [];
      deltas.push(...boardDeltas);
      batch.board.set(id, deltas);
    }
  }
}

function profitMarginUpdates(
  targetStateIds: string[],
  effects: CrisisEffect[]
): UpdateManyModel<Document>[] {
  const updates: UpdateManyModel<Document>[] = [];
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
  return updates;
}

type CharacterStatsRow = {
  _id: ObjectId;
  currentOffice?: { countryId?: string; stateId?: string };
  stats?: Record<string, number>;
};

interface StatChange {
  scope: Crisis["scope"];
  ids: ReadonlySet<string>;
  drops: Record<string, number>;
}

function collectStatChange(
  crisis: CrisisEffectTarget,
  targetStateIds: string[],
  effects: CrisisEffect[]
): StatChange | undefined {
  const drops: Record<string, number> = {};
  for (const effect of effects) {
    if (!effect.statKey) continue;
    drops[effect.statKey] = (drops[effect.statKey] ?? 0) + Math.abs(effect.value);
  }
  if (!Object.keys(drops).length) return;
  return {
    scope: crisis.scope,
    ids: new Set(crisis.scope === "country" ? crisis.countryIds : targetStateIds),
    drops,
  };
}

async function applyStatChanges(db: Db, changes: readonly StatChange[]): Promise<void> {
  if (!changes.length) return;
  const filter = changes.some(({ scope }) => scope === "global")
    ? { retiredAt: null }
    : {
        retiredAt: null,
        $or: changes.map(({ scope, ids }) => ({
          [scope === "country" ? "currentOffice.countryId" : "currentOffice.stateId"]: {
            $in: [...ids],
          },
        })),
      };
  const collection = charactersCollection<CharacterStatsRow>(db);
  const chars = await collection
    .find(filter, {
      projection: { _id: 1, stats: 1, "currentOffice.countryId": 1, "currentOffice.stateId": 1 },
    })
    .toArray();
  const ops = [];
  for (const char of chars) {
    if (!char.stats) continue;
    const stats = { ...char.stats };
    let affected = false;
    for (const { scope, ids, drops } of changes) {
      const id = scope === "country" ? char.currentOffice?.countryId : char.currentOffice?.stateId;
      if (scope !== "global" && (!id || !ids.has(id))) continue;
      affected = true;
      for (const [key, drop] of Object.entries(drops)) {
        if (stats[key] != null) stats[key] = Math.min(10, Math.max(1, stats[key] - drop));
      }
    }
    if (affected)
      ops.push({
        updateOne: {
          filter: { _id: char._id },
          update: { $set: { stats, updatedAt: new Date() } },
        },
      });
  }
  if (ops.length) await collection.bulkWrite(ops);
}

export function applyProfitMarginEffectsForTest(
  db: Db,
  targetStateIds: string[],
  effects: CrisisEffect[]
): Promise<void> {
  return writeOrderedUpdates(
    () => corporateSectorsCollection<Document>(db),
    profitMarginUpdates(targetStateIds, effects)
  );
}
