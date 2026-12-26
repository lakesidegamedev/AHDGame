import { advanceArabRegionalTurn, reconcileArabTerrorismSpillover } from "./arabRegional";
import { advancePandemicState, pandemicOpeningYear, PANDEMIC_KEY } from "./rules/pandemic";
import {
  applyRussiaUkraineResolution,
  findRussiaUkraineResolution,
} from "./rules/russiaUkraineOutcome";
import { advanceRussiaUkraineCouplingTurn } from "./warEconomyLoader";
import type { Db } from "mongodb";
import { hasRequiredBelligerents } from "./rules/participants";
import { openingWindowOpen } from "./rules/openingWindow";
import type {
  ConflictActor,
  ConflictRole,
  FiredEvent,
  LivingConflictDef,
  LivingConflictState,
} from "./types";
import {
  applyCommitment,
  applyTrackDeltas,
  emptyConflictState,
  evaluateConflictTransitions,
  normalizeConflictState,
  openConflict,
  phaseFor,
  scheduledPressureDeltas,
  selectEvents,
  settleExpiredConflict,
  tickConflict,
} from "./engine";
import { advanceCampaignTurn, normalizeCampaignState, type CampaignDriftDomain } from "./campaign";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";

const CIVILIAN_CAMPAIGN_KEYS = new Set([
  "infrastructure_cyberattack",
  "election_integrity_crisis",
  "global_financial_crisis",
]);
const WAVE_PEAK_PHASES = new Set(["peak", "backlash", "outage"]);
const WAVE_ACTIVE_PHASES = new Set([
  "onset",
  "displacement",
  "intrusion",
  "recovery",
  "restoration",
]);
const WAVE_RESTING_PHASES = new Set(["rested", "reformed", "absorbed", "entrenched", "restored"]);

function campaignDriftDomain(def: LivingConflictDef): CampaignDriftDomain {
  if (def.key === "climate_migration_surge") return "climate";
  if (def.type === "disaster" || CIVILIAN_CAMPAIGN_KEYS.has(def.key)) return "civilian";
  return "military";
}

/**
 * The DB-facing turn driver for living conflicts. Loads a conflict's state, opens
 * it when the world enters its window, ticks it, lets its own momentum
 * (naturalPressure) climb the phases, and returns the events that fired this turn
 * with the nations each one reaches. Player commitments and responses are applied
 * elsewhere (from crisis option actions), the same way the Vietnam ladder works.
 *
 * NOT yet wired into the turn loop: it runs only where the caller invokes it
 * behind `livingConflictsEnabled`, which ships off. Kept a thin orchestration
 * over the pure engine so its logic is testable with a fake db.
 */

/** Who is playing which role in a given conflict, assembled by the caller. */
export interface ConflictParticipants {
  belligerents: string[];
  backerA?: string;
  backerB?: string;
  strategicPartners?: string[];
  neighbors: string[];
  blocMembers: string[];
  bystanders?: string[];
  representedActors?: ConflictActor[];
}

/** Every nation named in the conflict, for "all"-affecting events. */
export function allParticipants(p: ConflictParticipants): string[] {
  const set = new Set<string>([
    ...p.belligerents,
    ...(p.strategicPartners ?? []),
    ...p.neighbors,
    ...p.blocMembers,
    ...(p.bystanders ?? []),
  ]);
  if (p.backerA) set.add(p.backerA);
  if (p.backerB) set.add(p.backerB);
  return [...set];
}

/** The nations that hold any of the given roles. */
export function nationsForRoles(p: ConflictParticipants, roles: ConflictRole[] | "all"): string[] {
  if (roles === "all") return allParticipants(p);
  const out = new Set<string>();
  for (const role of roles) {
    if (role === "belligerent") p.belligerents.forEach((n) => out.add(n));
    else if (role === "strategic_partner") (p.strategicPartners ?? []).forEach((n) => out.add(n));
    else if (role === "neighbor") p.neighbors.forEach((n) => out.add(n));
    else if (role === "bloc") p.blocMembers.forEach((n) => out.add(n));
    else if (role === "bystander") (p.bystanders ?? []).forEach((n) => out.add(n));
    else if (role === "backer_a" && p.backerA) out.add(p.backerA);
    else if (role === "backer_b" && p.backerB) out.add(p.backerB);
  }
  return [...out];
}

function normalizeStoredConflictState(doc: LivingConflictState): LivingConflictState {
  return { ...doc, campaign: normalizeCampaignState(doc.campaign) };
}

export async function loadConflictState(db: Db, defKey: string): Promise<LivingConflictState> {
  const doc = await livingConflictsCollection<LivingConflictState>(db).findOne({ defKey });
  return doc ? normalizeStoredConflictState(doc) : emptyConflictState(defKey);
}

export async function loadConflictStates(
  db: Db,
  defKeys: readonly string[]
): Promise<Map<string, LivingConflictState>> {
  if (defKeys.length === 0) return new Map();
  const docs = await livingConflictsCollection<LivingConflictState>(db)
    .find({ defKey: { $in: [...new Set(defKeys)] } })
    .toArray();
  return new Map(docs.map((doc) => [doc.defKey, normalizeStoredConflictState(doc)]));
}

export async function saveConflictState(db: Db, state: LivingConflictState): Promise<void> {
  await livingConflictsCollection<LivingConflictState>(db).updateOne(
    { defKey: state.defKey },
    { $set: { ...state, updatedAt: new Date() } },
    { upsert: true }
  );
}

export interface DrivenEvent {
  fired: FiredEvent;
  affectedNations: string[];
}

export interface ConflictResolutionEffect {
  key: string;
  label: string;
  tensionDelta: number;
  wireMessage: string;
}

export interface DriveResult {
  state: LivingConflictState;
  events: DrivenEvent[];
  resolutionEffect?: ConflictResolutionEffect;
}

/**
 * Advance one conflict by one turn. Pure over its inputs apart from the two DB
 * calls (load/save), so the sequencing is testable against a fake db.
 */
export async function driveConflictTurn(
  db: Db,
  def: LivingConflictDef,
  participants: ConflictParticipants,
  turn: number,
  year: number | null | undefined,
  externalPressure = 0,
  openingTrackDeltas: Record<string, number> = {},
  observedTrackValues: Record<string, number> = {},
  preloadedState?: LivingConflictState,
  persist = true
): Promise<DriveResult> {
  let state = normalizeConflictState(def, preloadedState ?? (await loadConflictState(db, def.key)));
  if (state.lastProcessedTurn === turn) return { state, events: [] };
  if (state.status === "closed") return { state, events: [] };
  const sunset = settleExpiredConflict(def, state, year);
  if (sunset.expired) {
    state = { ...sunset.state, lastProcessedTurn: turn };
    if (persist) await saveConflictState(db, state);
    return { state, events: [] };
  }
  if (participants.representedActors)
    state = { ...state, representedActors: participants.representedActors };
  if (def.key === "russia_ukraine_security" && participants.belligerents[0]) {
    state = {
      ...state,
      representedActors: [
        {
          id: "ukrainian-sovereign-authority",
          name: "Affected sovereign authority",
          representsCountryId: "UKR",
          countryId: participants.belligerents[0],
          regionIds: [],
        },
      ],
    };
  }
  const wasOpen = state.hasOpened;

  if (!state.hasOpened) {
    if (
      def.key === PANDEMIC_KEY &&
      typeof year === "number" &&
      year < pandemicOpeningYear(participants)
    )
      return { state, events: [] };
    if (!openingWindowOpen(def, state, year) || !hasRequiredBelligerents(def, participants)) {
      return { state, events: [] };
    }
    if (def.minimumOpeningPressure !== undefined && externalPressure < def.minimumOpeningPressure) {
      return { state, events: [] };
    }
    state = openConflict(state, typeof year === "number" ? year : null);
    if (Object.keys(openingTrackDeltas).length > 0) {
      state = applyTrackDeltas(def, state, openingTrackDeltas);
    }
  } else if (state.emitPhaseEntryNextTurn) {
    state = {
      ...state,
      phaseTurns: 0,
      totalTurns: state.totalTurns + 1,
      emitPhaseEntryNextTurn: false,
      updatedAt: new Date(),
    };
  } else {
    state = tickConflict(state);
    const phase = phaseFor(def, state.phaseLevel);
    const natural = (phase?.naturalPressure ?? 0) + Math.max(0, externalPressure);
    if (natural > 0) {
      state = applyCommitment(
        def,
        state,
        "a",
        natural,
        typeof year === "number" ? year : undefined
      );
    }
  }

  if (wasOpen && state.hasOpened) {
    const campaign = normalizeCampaignState(state.campaign);
    state = {
      ...state,
      campaign:
        def.key === PANDEMIC_KEY
          ? { ...campaign, stageTurns: campaign.stageTurns + 1 }
          : advanceCampaignTurn(campaign, campaignDriftDomain(def)),
    };
  }

  // Authoritative observations replace their prior values each turn. They
  // cannot accumulate solely because the driver runs again.
  if (Object.keys(observedTrackValues).length > 0) {
    state = applyTrackDeltas(
      def,
      state,
      Object.fromEntries(
        Object.entries(observedTrackValues).map(([key, value]) => [
          key,
          value - (state.tracks?.[key] ?? def.tracks?.[key]?.initial ?? 0),
        ])
      )
    );
  }

  const trackDeltas = scheduledPressureDeltas(
    def,
    state,
    typeof year === "number" ? year : undefined
  );
  if (Object.keys(trackDeltas).length > 0) {
    state = applyTrackDeltas(def, state, trackDeltas);
  }
  if (def.key === PANDEMIC_KEY) {
    state = advancePandemicState({
      ...state,
      pandemicOriginCountryId: state.pandemicOriginCountryId ?? participants.belligerents[0],
    });
  }
  state = await advanceRussiaUkraineCouplingTurn(db, def, state, participants, turn);
  let resolutionEffect: ConflictResolutionEffect | undefined;
  if (def.key !== "arab_uprisings" || !state.arabRegional) {
    const transition = evaluateConflictTransitions(
      def,
      state,
      typeof year === "number" ? year : undefined
    );
    state = transition.state;
    if (def.key === "russia_ukraine_security") {
      const resolution = findRussiaUkraineResolution(transition.appliedTransitionKey);
      if (resolution) {
        state = {
          ...applyRussiaUkraineResolution(def, state, resolution, turn),
          updatedAt: new Date(),
        };
        resolutionEffect = {
          key: resolution.key,
          label: resolution.label,
          tensionDelta: resolution.tensionDelta,
          wireMessage: resolution.wireMessage,
        };
      }
    }
  }

  if (def.minimumOpeningPressure !== undefined && state.hasOpened) {
    const phaseKey = phaseFor(def, state.phaseLevel)?.key;
    if (state.status === "settled" || (phaseKey && WAVE_RESTING_PHASES.has(phaseKey))) {
      state = { ...state, intensity: 0 };
    } else if (phaseKey && WAVE_PEAK_PHASES.has(phaseKey)) {
      state = { ...state, intensity: Math.max(state.intensity, 65) };
    } else if (phaseKey && WAVE_ACTIVE_PHASES.has(phaseKey)) {
      const floor = phaseKey === "recovery" || phaseKey === "restoration" ? 25 : 40;
      state = { ...state, intensity: Math.max(state.intensity, floor) };
    }
  }

  state = await advanceArabRegionalTurn(db, state, turn);
  state = await reconcileArabTerrorismSpillover(db, state, turn);
  const fired = selectEvents(def, state, turn);
  const events: DrivenEvent[] = fired.map((f) => ({
    fired: f,
    affectedNations: nationsForRoles(participants, f.event.affects),
  }));

  state = { ...state, lastProcessedTurn: turn };
  if (persist) await saveConflictState(db, state);
  return resolutionEffect ? { state, events, resolutionEffect } : { state, events };
}
