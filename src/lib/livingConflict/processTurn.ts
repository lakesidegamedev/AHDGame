import { loadFinancialExposure } from "./financialExposure";
import { PANDEMIC_KEY, pandemicParticipants } from "./rules/pandemic";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type {
  Crisis,
  CrisisDecisionNode,
  CrisisTemplate,
  GlobalResponseRole,
} from "@/lib/db/types/crisis";
import { createCrisisFromTemplate } from "@/lib/crises/createCrisisFromTemplate";
import { applyTensionEvent } from "@/lib/coldwar/tension";
import { logWireEvent } from "@/lib/wireEvent";
import { listNuclearPrograms } from "@/lib/db/collections/nuclearPrograms";
import { getMacroCountriesCollection } from "@/lib/db/collections/macroCountries";
import { ACTIVE_MACRO_COUNTRY_FILTER } from "@/lib/world/macro/retirement";
import { getConflictsCollection } from "@/lib/db/collections/conflicts";
import { nuclearStandoffPossible } from "@/lib/military/nuclearProgram";
import { allLivingConflictDefs } from "./registry";
import { loadConflictState, saveConflictState } from "./driver";
import { emptyConflictState } from "./engine";
import type { LivingConflictState } from "./types";
import { normalizeCampaignState } from "./campaign";
import { migrateLegacyVietnamState } from "./vietnamCompat";
import { vietnamWorldPressure } from "./worldPressure";
import { resolveConflictParticipants } from "./engine";
import { reconcileNorthernIrelandGovernance } from "@/lib/countries/uk/northernIreland/service";
import { reconcileNorthernIrelandRatification } from "./northernIrelandRatification";
import {
  allParticipants,
  driveConflictTurn,
  nationsForRoles,
  type ConflictParticipants,
  type DrivenEvent,
} from "./driver";
import { GLOBAL_FINANCIAL_CRISIS_KEY, loadFinancialCrisisSignal } from "./financialCrisisPressure";
import { isFutureConflictFamily, planFutureConflictTurn } from "./futureConflicts";
import type { WaveSignalCache } from "./waveSignalLoader";
import { severeConflictLoad, type SevereMembership } from "./rules/futureConflicts";
import { MIN_INTERACTIVE_RESPONSE_TURNS, resolveCrisisDuration } from "@/lib/crises/crisisDuration";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { syncCampaignCrises, type CampaignTurnState } from "./campaignCrisis";
import { mergeSevereLoads, severeLoadByCountry } from "@/lib/crises/rules/severeLoad";
import { statesCollection } from "@/lib/db/repositories/states";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { referendumsCollection } from "@/lib/db/repositories/referendums";
import { coldWarTensionCollection } from "@/lib/db/repositories/coldWarTension";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import type { VietnamEscalationState } from "@/lib/crises/vietnamEscalation";

export type DeferConflictSideEffect = (label: string, work: () => Promise<void>) => void;

function roleMapForEvent(
  def: ReturnType<typeof allLivingConflictDefs>[number],
  participants: ConflictParticipants,
  driven: DrivenEvent
): Record<string, GlobalResponseRole> {
  const playable = new Set(Object.keys(COUNTRY_CONFIGS));
  const affected = new Set(driven.affectedNations);
  const roleByCountry: Record<string, GlobalResponseRole> = {};
  for (const countryId of allParticipants(participants)) {
    if (!playable.has(countryId) || !affected.has(countryId)) continue;
    const role = def.roleResolver({ countryId, ...participants });
    if (!driven.fired.event.response?.decisionTrees[role]) continue;
    roleByCountry[countryId] = role;
  }
  return roleByCountry;
}

function responseNode(driven: DrivenEvent): CrisisDecisionNode {
  const response = driven.fired.event.response!;
  const effectiveWindowTurns = Math.max(MIN_INTERACTIVE_RESPONSE_TURNS, response.windowTurns);
  const optionsByRole = Object.fromEntries(
    Object.entries(response.decisionTrees).map(([role, node]) => [role, node?.options ?? []])
  );
  return {
    nodeId: `${driven.fired.event.key}_global_response`,
    type: "choice",
    title: driven.fired.event.headline,
    description: driven.fired.event.body,
    options: [],
    optionsByRole,
    requiredRoles: ["headOfState"],
    timeLimitMinutes: effectiveWindowTurns * 60,
  };
}

function eventTemplate(driven: DrivenEvent, countryIds: string[]): CrisisTemplate {
  const event = driven.fired.event;
  const rawWindowTurns = event.response?.windowTurns ?? event.negotiation?.windowTurns ?? 1;
  const windowTurns =
    event.response || event.negotiation
      ? Math.max(MIN_INTERACTIVE_RESPONSE_TURNS, rawWindowTurns)
      : rawWindowTurns;
  return {
    name: event.headline,
    description: event.body,
    scope: "country",
    countryIds,
    regionIds: [],
    durationTurns: windowTurns,
    durationByScope: { country: windowTurns },
    effects: [],
    wireMessageOnStart: event.headline,
    // The headline keeps its own capitals; lowercasing it mangled names
    // ("european security", "russia-ukraine").
    wireMessageOnEnd: `The international response window has closed: ${event.headline}.`,
    autoGenerated: true,
    interactionDefinition: event.response
      ? { decisionTree: [responseNode(driven)], autoResolveOnExpiry: true }
      : event.negotiation
        ? { decisionTree: event.negotiation.decisionTree, autoResolveOnExpiry: true }
        : undefined,
  };
}

type ActiveWindow = Pick<Crisis, "startTurn" | "durationTurns">;
interface ActiveConflictWindows {
  global: Map<string, ActiveWindow>;
  negotiation: Map<string, ActiveWindow>;
}

function setLatestWindow(map: Map<string, ActiveWindow>, key: string, window: ActiveWindow) {
  if ((map.get(key)?.startTurn ?? -Infinity) < window.startTurn) map.set(key, window);
}

export async function materializeLivingConflictEvent(
  db: Db,
  def: ReturnType<typeof allLivingConflictDefs>[number],
  participants: ConflictParticipants,
  driven: DrivenEvent,
  currentTurn: number,
  conflictState?: LivingConflictState,
  deferSideEffect?: DeferConflictSideEffect,
  windows?: ActiveConflictWindows
): Promise<{ opened: boolean; blockedByActiveWindow: boolean }> {
  const existing = await crisesCollection(db).findOne(
    { livingConflictEventId: driven.fired.id },
    { projection: { _id: 1 } }
  );
  if (existing) return { opened: false, blockedByActiveWindow: false };
  const activeGlobalWindow = windows
    ? windows.global.get(def.key)
    : await crisesCollection(db).findOne(
        { "globalResponse.conflictKey": def.key, status: "active" },
        { projection: { _id: 1, startTurn: 1, durationTurns: 1 }, sort: { startTurn: -1 } }
      );
  const activeNegotiationWindow = driven.fired.event.negotiation
    ? windows
      ? windows.negotiation.get(def.key)
      : await crisesCollection(db).findOne(
          { livingConflictEventId: { $regex: `^${def.key}:` }, status: "active" },
          { projection: { _id: 1, startTurn: 1, durationTurns: 1 }, sort: { startTurn: -1 } }
        )
    : null;
  const activeWindow = activeGlobalWindow ?? activeNegotiationWindow;
  // Crisis lifecycle closure happens later in the same turn. Do not let a
  // response whose authored duration ends now suppress the next cadence event.
  const activeWindowExpiresAfterThisTurn =
    activeWindow &&
    (activeWindow.durationTurns === null ||
      currentTurn < activeWindow.startTurn + activeWindow.durationTurns);
  if (activeWindowExpiresAfterThisTurn) {
    return { opened: false, blockedByActiveWindow: true };
  }

  const { response, negotiation } = driven.fired.event;
  if (!response && !negotiation) {
    const announce = () => logWireEvent("crisis_start", driven.fired.event.headline);
    if (deferSideEffect) deferSideEffect("livingConflict.wire", announce);
    else await announce();
    return { opened: true, blockedByActiveWindow: false };
  }
  const roleByCountry = response ? roleMapForEvent(def, participants, driven) : {};
  const countryIds = response
    ? Object.keys(roleByCountry)
    : [...new Set(negotiation!.decisionTree.flatMap((node) => node.requiredCountryIds ?? []))];
  if (countryIds.length === 0) return { opened: false, blockedByActiveWindow: false };
  const campaign = normalizeCampaignState(
    conflictState ? conflictState.campaign : (await loadConflictState(db, def.key)).campaign
  );
  const template = eventTemplate(driven, countryIds);
  if (participants.representedActors?.length) {
    template.description += ` Local parties: ${participants.representedActors
      .map(
        (actor) =>
          `${actor.name}${actor.countryId ? ` (${actor.countryId})` : " (represented conflict actor)"}`
      )
      .join(", ")}.`;
  }

  await createCrisisFromTemplate(db, {
    template,
    scope: "country",
    countryIds,
    regionIds: [],
    currentTurn,
    autoSource: "condition",
    livingConflictEventId: driven.fired.id,
    globalResponse: response
      ? {
          conflictKey: def.key,
          eventKey: driven.fired.event.key,
          roleByCountry,
          defaultOptionIdByRole: response.defaultOptionIdByRole,
          outcomes: response.outcomes,
          defaultOutcomeId: response.defaultOutcomeId,
          campaign: {
            stage: campaign.stage,
            cycle: campaign.cycle,
            consequences: { ...campaign.consequences },
          },
        }
      : undefined,
  });
  if (windows) {
    const authoredDuration = template.durationTurns ?? null;
    const window = {
      startTurn: currentTurn,
      durationTurns: resolveCrisisDuration(authoredDuration, {
        interactive: Boolean(response || negotiation),
      }),
    };
    if (response) setLatestWindow(windows.global, def.key, window);
    setLatestWindow(windows.negotiation, def.key, window);
  }
  return { opened: true, blockedByActiveWindow: false };
}

export interface LivingConflictTurnResult {
  conflictsProcessed: number;
  eventsOpened: number;
  vietnam: VietnamEscalationState;
}

/** Advance and materialize every 1.3 living conflict for one turn. */
export async function processLivingConflictsTurn(
  db: Db,
  currentTurn: number,
  currentYear: number | null | undefined,
  deferSideEffect?: DeferConflictSideEffect
): Promise<LivingConflictTurnResult> {
  await migrateLegacyVietnamState(db);
  const defs = allLivingConflictDefs().filter((def) => def.autoOpen !== false);
  const availableCountries = Promise.all([
    statesCollection<{ countryId?: string }>(db)
      .find({}, { projection: { countryId: 1, _id: 0 } })
      .toArray(),
    getMacroCountriesCollection(db).then((collection) =>
      collection
        .find(ACTIVE_MACRO_COUNTRY_FILTER, { projection: { entityId: 1, _id: 0 } })
        .toArray()
    ),
  ]).then(([countryRows, macroCountries]) => {
    const regional = new Set(
      countryRows.map((row) => row.countryId).filter((id): id is string => Boolean(id))
    );
    return {
      regionCountryIds: regional,
      availableCountryIds: new Set([
        ...regional,
        ...macroCountries.map((country) => country.entityId),
      ]),
    };
  });
  const [
    tension,
    activeWars,
    stateRows,
    reunified,
    nuclearPrograms,
    { regionCountryIds, availableCountryIds },
    financialSignal,
    financialExposure,
    activeCrises,
  ] = await Promise.all([
    coldWarTensionCollection<{ _id: string; value?: number }>(db).findOne({ _id: "current" }),
    getConflictsCollection(db).find({ status: "active" }).toArray(),
    livingConflictsCollection<LivingConflictState>(db).find({}).toArray(),
    defs.some((def) => def.key === "northern_ireland")
      ? referendumsCollection(db).findOne(
          {
            countryId: "UK",
            regionId: "NIR",
            kind: "reunification",
            targetCountryId: "IE",
            status: "completed",
          },
          { projection: { _id: 1 } }
        )
      : null,
    listNuclearPrograms(db),
    availableCountries,
    defs.some((def) => def.key === GLOBAL_FINANCIAL_CRISIS_KEY)
      ? loadFinancialCrisisSignal(db, currentTurn)
      : null,
    defs.some((def) => def.key === GLOBAL_FINANCIAL_CRISIS_KEY)
      ? availableCountries.then(({ availableCountryIds }) =>
          loadFinancialExposure(db, availableCountryIds)
        )
      : null,
    crisesCollection(db)
      .find(
        { status: "active" },
        {
          projection: {
            scope: 1,
            countryIds: 1,
            opportunity: 1,
            livingConflictEventId: 1,
            startTurn: 1,
            durationTurns: 1,
            "globalResponse.conflictKey": 1,
          },
        }
      )
      .toArray(),
  ]);
  const windows: ActiveConflictWindows = { global: new Map(), negotiation: new Map() };
  for (const crisis of activeCrises) {
    const globalKey = crisis.globalResponse?.conflictKey;
    if (globalKey) setLatestWindow(windows.global, globalKey, crisis);
    const conflictKey = crisis.livingConflictEventId?.split(":", 1)[0];
    if (conflictKey) setLatestWindow(windows.negotiation, conflictKey, crisis);
  }
  const statesByKey = new Map(stateRows.map((state) => [state.defKey, state]));
  const preloadedState = (key: string) => {
    const state = statesByKey.get(key);
    return state
      ? { ...state, campaign: normalizeCampaignState(state.campaign) }
      : emptyConflictState(key);
  };
  let vietnam = preloadedState("vietnam");
  const vietnamExternalPressure = vietnamWorldPressure(tension?.value ?? 0, activeWars);
  let eventsOpened = 0;
  let conflictsProcessed = 0;
  // Severe conflicts already holding each country this turn, in registry
  // order, so a later family can respect the stacking limit.
  const severe: SevereMembership[] = [];
  const crisisLoad = severeLoadByCountry(activeCrises, []);
  const waveSignalCache: WaveSignalCache = {};
  const campaigns = new Map<string, CampaignTurnState>();
  const dirtyStates = new Map<string, LivingConflictState>();
  const flushDirtyStates = async () => {
    if (dirtyStates.size === 0) return;
    const col = livingConflictsCollection<LivingConflictState>(db);
    if (typeof col.bulkWrite === "function") {
      const ops: AnyBulkWriteOperation<LivingConflictState>[] = [...dirtyStates.values()].map(
        (state) => ({
          updateOne: {
            filter: { defKey: state.defKey },
            update: { $set: { ...state, updatedAt: new Date() } },
            upsert: true,
          },
        })
      );
      await col.bulkWrite(ops, { ordered: false });
    } else {
      for (const state of dirtyStates.values()) {
        await saveConflictState(db, state);
      }
    }
    dirtyStates.clear();
  };
  const processDefinition = async (def: (typeof defs)[number]) => {
    if (def.key === "northern_ireland") {
      if (reunified) {
        const state = preloadedState(def.key);
        if (state.status !== "closed") {
          await saveConflictState(db, { ...state, status: "closed" });
        }
        return;
      }
    }
    if (def.key === "nuclear_incident") {
      const existing = preloadedState(def.key);
      if (!existing.hasOpened) {
        if (!nuclearStandoffPossible(nuclearPrograms)) return;
      }
    }
    conflictsProcessed++;
    let participants: ConflictParticipants = resolveConflictParticipants(def, availableCountryIds);
    if (def.key === PANDEMIC_KEY) {
      const previous = preloadedState(def.key);
      participants = pandemicParticipants(
        availableCountryIds,
        previous.openedYear ?? currentYear ?? 2018,
        previous.pandemicOriginCountryId ??
          (previous.hasOpened ? participants.belligerents[0] : undefined)
      );
    }
    let externalPressure =
      def.key === "vietnam" && typeof currentYear === "number" ? vietnamExternalPressure : 0;
    let openingTrackDeltas: Record<string, number> = {};
    let observedTrackValues: Record<string, number> = {};
    if (def.key === GLOBAL_FINANCIAL_CRISIS_KEY && financialSignal && financialExposure) {
      participants = financialExposure.participants;
      observedTrackValues = { euroSovereignExposure: financialExposure.euroExposure };
      externalPressure = financialSignal.pressure;
      openingTrackDeltas = financialSignal.openingTrackDeltas;
    }
    if (isFutureConflictFamily(def.key)) {
      const plan = await planFutureConflictTurn(db, def, {
        turn: currentTurn,
        year: currentYear,
        availableCountryIds,
        regionCountryIds,
        tension: tension?.value ?? 0,
        load: mergeSevereLoads(severeConflictLoad(severe, def.key), crisisLoad),
        signalCache: waveSignalCache,
      });
      participants = plan.participants;
      externalPressure = plan.externalPressure;
      observedTrackValues = plan.observedTrackValues;
    }
    const priorState = preloadedState(def.key);
    const result = await driveConflictTurn(
      db,
      def,
      participants,
      currentTurn,
      currentYear,
      externalPressure,
      openingTrackDeltas,
      observedTrackValues,
      priorState,
      def.key === "northern_ireland"
    );
    campaigns.set(def.key, { def, state: result.state, participants });
    if (result.resolutionEffect) {
      const effect = result.resolutionEffect;
      const announceResolution = async () => {
        if (effect.tensionDelta !== 0) {
          await applyTensionEvent(
            db,
            currentTurn,
            effect.tensionDelta > 0 ? "escalation" : "detente",
            effect.label,
            effect.tensionDelta,
            { eventId: `russia_ukraine:${effect.key}:${currentTurn}` }
          );
        }
        await logWireEvent("crisis_outcome", effect.wireMessage);
      };
      if (deferSideEffect) deferSideEffect("livingConflict.resolution", announceResolution);
      else await announceResolution();
    }
    if (result.state.hasOpened && result.state.status === "active") {
      severe.push({
        defKey: def.key,
        countryIds: nationsForRoles(participants, def.severeRoles ?? ["belligerent"]),
      });
    }
    if (def.key === "northern_ireland") {
      result.state = await reconcileNorthernIrelandRatification(
        db,
        def,
        result.state,
        currentYear ?? undefined,
        currentTurn
      );
      await reconcileNorthernIrelandGovernance(db, result.state, currentTurn);
    }
    let retryPhaseEntry = false;
    for (const event of result.events) {
      const materialized = await materializeLivingConflictEvent(
        db,
        def,
        participants,
        event,
        currentTurn,
        result.state,
        deferSideEffect,
        windows
      );
      if (materialized.opened) eventsOpened++;
      if (materialized.blockedByActiveWindow && event.fired.event.trigger?.onPhaseEnter) {
        retryPhaseEntry = true;
      }
    }
    if (retryPhaseEntry) {
      result.state = { ...result.state, emitPhaseEntryNextTurn: true };
      if (def.key === "northern_ireland") await saveConflictState(db, result.state);
    }
    if (
      def.key !== "northern_ireland" &&
      result.state.lastProcessedTurn === currentTurn &&
      priorState.lastProcessedTurn !== currentTurn
    ) {
      dirtyStates.set(def.key, result.state);
      if (def.key === "vietnam") vietnam = result.state;
    }
  };
  const nonFuture = defs.filter((def) => !isFutureConflictFamily(def.key));
  const terrorismIndex = nonFuture.findIndex((def) => def.key === "transnational_terrorism");
  if (terrorismIndex >= 0) {
    await runInLanes(nonFuture.slice(0, terrorismIndex), 8, processDefinition);
    await flushDirtyStates();
  }
  // Terrorism reads the Arab conflict as it stood at the start of the turn.
  // Its current turn's state and Arab's are both still staged in dirtyStates.
  await runInLanes(nonFuture.slice(Math.max(0, terrorismIndex)), 8, processDefinition);
  for (const def of defs) {
    if (isFutureConflictFamily(def.key)) await processDefinition(def);
  }
  await flushDirtyStates();
  const syncedCampaigns = defs.flatMap((def) => {
    const campaign = campaigns.get(def.key);
    return campaign ? [campaign] : [];
  });
  await syncCampaignCrises(db, currentTurn, syncedCampaigns);
  const endedConflictKeys = syncedCampaigns
    .filter(({ state }) => state.status === "settled" || state.status === "closed")
    .map(({ def }) => def.key);
  if (endedConflictKeys.length > 0) {
    try {
      await crisesCollection(db).updateMany(
        { status: "active", "globalResponse.conflictKey": { $in: endedConflictKeys } },
        { $set: { status: "resolved", endTurn: currentTurn, resolvedAt: new Date() } }
      );
    } catch {
      // Best-effort cleanup; expired response windows still close via processCrisisTurn.
    }
  }
  return {
    conflictsProcessed,
    eventsOpened,
    vietnam: {
      hasOpened: vietnam.hasOpened,
      level: vietnam.phaseLevel,
      westSupport: vietnam.pressure.a ?? 0,
      eastSupport: vietnam.pressure.b ?? 0,
      warTurns: vietnam.phaseLevel >= 4 ? vietnam.totalTurns : 0,
      westSpend: 0,
      eastSpend: 0,
      updatedAt: vietnam.updatedAt,
    },
  };
}
