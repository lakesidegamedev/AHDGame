import type { ArabRegionalState } from "./rules/arabOrigins";
import type {
  CrisisEffect,
  CrisisDecisionNode,
  GlobalResponseOutcome,
  GlobalResponseRole,
} from "@/lib/db/types/crisis";
import type { CampaignStage, LivingCampaignState } from "@/lib/db/types/livingConflictCampaign";

/**
 * The living-conflict engine.
 *
 * A living conflict is one persistent, phased event (a proxy war, a pandemic, a
 * long disaster) rather than a pile of one-off crises. It owns a single state
 * document; its phase advances slowly along a historical arc; within a phase it
 * emits many lightweight events; and every nation sees the decision tree and
 * effects for its ROLE in the conflict, not a copy authored per country.
 *
 * The Vietnam escalation ladder was the prototype for this (a singleton state
 * machine with year-gated rungs and derived dials). This generalises it so a
 * pandemic or any future conflict is authored as a definition, not bespoke code.
 *
 * Everything in `engine.ts` is pure and DB-free so the whole thing is testable
 * as a state machine. The DB layer and the turn driver sit on top.
 */

/**
 * A nation's standing relative to a conflict. The decision tree it is offered
 * and the effects it takes are both keyed off this, so one phase definition
 * serves every nation without per-country authoring.
 *
 *  - `belligerent`   — a direct combatant (or, for a pandemic, a nation in the
 *                      thick of it).
 *  - `backer_a` / `backer_b` — a great power backing one side.
 *  - `neighbor`      — bordering / heavily exposed but not a principal.
 *  - `bloc`          — aligned to a side by alliance but not exposed.
 *  - `bystander`     — everyone else, who can still act diplomatically.
 */
export type ConflictRole = GlobalResponseRole;

/** What kind of living conflict this is. Drives framing and default surfaces. */
export type LivingConflictType = "proxy_war" | "pandemic" | "disaster" | "geopolitical";

/** Durable lifecycle independent of a conflict's authored phase. */
export type LivingConflictStatus =
  "dormant" | "active" | "ceasefire" | "negotiating" | "settled" | "closed";

/** Bounds and legacy-safe initial value for one authored progress track. */
export interface ConflictTrackDefinition {
  initial: number;
  min?: number;
  max?: number;
}

/** Every condition on a transition must match before it may fire. */
export interface ConflictTrackCondition {
  track: string;
  min?: number;
  max?: number;
}

/** Declarative forward, backward, settlement, or closure transition. */
export interface ConflictTransition {
  key: string;
  fromPhase: string;
  toPhase: string;
  priority?: number;
  earliestYear?: number;
  latestYear?: number;
  fromStatus?: LivingConflictStatus;
  toStatus?: LivingConflictStatus;
  conditions: ConflictTrackCondition[];
}

/** Deterministic historical pressure without a forced historical outcome. */
export interface ScheduledConflictPressure {
  key: string;
  fromYear?: number;
  untilYear?: number;
  everyTurns?: number;
  phaseKeys?: string[];
  trackDeltas: Record<string, number>;
}

/** How loud an event is, which decides how far it broadcasts. */
export type EventSeverity = "minor" | "major" | "critical";

/** Where a published event lands. Sinks register against these channels. */
export type BroadcastChannel =
  "wire_global" | "wire_national" | "discord_global" | "discord_national";

/**
 * A per-role bundle of effects. Absent role = no effect for that role, which is
 * the common case (a bystander usually takes nothing from a distant war).
 */
export type RoleEffects = Partial<Record<ConflictRole, CrisisEffect[]>>;

/** A per-role decision tree root. A role with no entry gets no decision. */
export type RoleDecisionTrees = Partial<Record<ConflictRole, CrisisDecisionNode>>;

export interface EventResponseDefinition {
  /** Number of hourly turns leaders have to answer. */
  windowTurns: number;
  /** One menu per relationship to the event. Absent roles do not answer. */
  decisionTrees: RoleDecisionTrees;
  defaultOptionIdByRole: Partial<Record<ConflictRole, string>>;
  outcomes: GlobalResponseOutcome[];
  defaultOutcomeId: string;
}

/** A sequential multi-actor negotiation. Unlike a global response, this keeps
 * the authored nodes intact so each stage can name its country and office. */
export interface ConflictNegotiationDefinition {
  windowTurns: number;
  decisionTree: CrisisDecisionNode[];
}

/**
 * How a procedural event decides to fire. Declarative and deterministic: the
 * engine evaluates these against live state and the turn number, never a clock
 * or RNG, so a replayed turn emits exactly the same events.
 */
export interface EventTrigger {
  /** Fires only at or above this intensity (0..100). */
  minIntensity?: number;
  /** Fires only at or below this intensity. */
  maxIntensity?: number;
  /** Fires on phase entry, in addition to everyTurns when both are set. */
  onPhaseEnter?: boolean;
  /** Fires every N turns the conflict has run (deterministic cadence). */
  everyTurns?: number;
  /** Every named-track condition must hold for either timing path. */
  trackConditions?: ConflictTrackCondition[];
  /** Restrict this beat to campaign stages. Omitted keeps legacy behavior. */
  campaignStages?: CampaignStage[];
}

/** One beat inside a phase. Lightweight data, not a crisis document. */
export interface ConflictEvent {
  key: string;
  kind: "authored" | "procedural" | "reactive";
  severity: EventSeverity;
  /** Roles this event concerns; drives who it broadcasts to. */
  affects: ConflictRole[] | "all";
  /** Procedural/authored trigger. Reactive events are fired by a response, not this. */
  trigger?: EventTrigger;
  headline: string;
  body: string;
  /** Effects applied to each affected nation by its role, when the event fires. */
  effects?: RoleEffects;
  /** Optional shared response window materialized as an interactive crisis. */
  response?: EventResponseDefinition;
  /** Optional ordered negotiation materialized as an interactive crisis. */
  negotiation?: ConflictNegotiationDefinition;
}

/** One rung/stage of the conflict. Advancing swaps the tree, effects and events. */
export interface ConflictPhase {
  level: number;
  key: string;
  label: string;
  summary: string;
  /**
   * Earliest in-game year this phase may be reached. Pressure alone cannot climb
   * past a phase before its year, so an aggressive world tracks the historical
   * arc's ceiling rather than outrunning it. Omit on phase 1 (never gated).
   */
  earliestYear?: number;
  /** Minimum turns spent on the previous phase before this one may be entered. */
  minDwellTurns?: number;
  /** Commitment pressure a side must accumulate to advance INTO the next phase. */
  advancePressure: number;
  /**
   * Pressure the conflict generates on its own each turn, added to side "a".
   * A pandemic or wildfire has momentum a proxy war does not: contagion climbs
   * without anyone choosing it. Zero (default) means the phase only advances on
   * committed support, which is the proxy-war case.
   */
  naturalPressure?: number;
  /** Global readiness this phase pulls toward (5 calm .. 1 imminent), if any. */
  defcon?: number;
  /** The decision each role is offered while the conflict sits on this phase. */
  decisionTrees: RoleDecisionTrees;
  /** Per-turn effects each role takes while on this phase. */
  passiveEffects?: RoleEffects;
  /** The event pool for this phase. */
  events: ConflictEvent[];
}

/** Context a role resolver reads to classify a nation. */
export interface RoleContext {
  countryId: string;
  /** Nations that are principals (combatants / epicentres). */
  belligerents: string[];
  /** Great-power backer of side A / side B, if any. */
  backerA?: string;
  backerB?: string;
  /** Major powers with distinct strategic leverage outside the main alliance blocs. */
  strategicPartners?: string[];
  /** Nations bordering or otherwise directly exposed. */
  neighbors: string[];
  /** Nations aligned by bloc to either side. */
  blocMembers: string[];
}

/** A local faction retains its identity even without a playable government. */
export interface ConflictActorDefinition {
  id: string;
  name: string;
  representsCountryId: string;
  countryCandidates: string[];
  regionIds: string[];
}

export interface ConflictActor {
  id: string;
  name: string;
  representsCountryId: string;
  countryId?: string;
  regionIds: string[];
}

/**
 * An authored preset disposition that may open outside the calendar window,
 * for example a federation that survives into the 2027 world as an explicit
 * counterfactual rather than a replay of its historical window.
 */
export interface PresetOpeningWindow {
  preset: "2027-default";
  disposition: NonNullable<LivingConflictState["openingDisposition"]>;
  fromYear: number;
  untilYear: number;
}

/** A full living-conflict definition. Authored once; drives every world. */
export interface LivingConflictDef {
  key: string;
  type: LivingConflictType;
  name: string;
  /** Era window; the conflict cannot open outside it. */
  fromYear?: number;
  untilYear?: number;
  /** Preset dispositions that may open outside the calendar window. */
  presetOpeningWindows?: PresetOpeningWindow[];
  /** False for conflicts that require an explicit trigger rather than a date. */
  autoOpen?: boolean;
  /**
   * Optional live-world pressure required before the conflict opens inside its
   * calendar window. Omitted preserves date-only opening for existing defs.
   */
  minimumOpeningPressure?: number;
  /**
   * Roles whose nations count this conflict against the severe-conflict
   * stacking limit while it is active. Omitted means belligerents only.
   */
  severeRoles?: ConflictRole[];
  /** The map anchor / host, for surfaces that need one. */
  hostCountry?: string;
  /** Authored world participants. The role resolver may reinterpret them. */
  participants: {
    belligerents: string[];
    backerA?: string;
    backerB?: string;
    strategicPartners?: string[];
    neighbors: string[];
    blocMembers: string[];
    bystanders: string[];
    representedActors?: ConflictActor[];
  };
  /** Ordered substitutes for historical participants absent from this world. */
  participantFallbacks?: Record<string, string[]>;
  /** Local parties to a conflict, independent of whether their state is playable. */
  actors?: ConflictActorDefinition[];
  /** Optional named progress tracks. Absent keeps legacy ladder behavior. */
  tracks?: Record<string, ConflictTrackDefinition>;
  /** Optional declarative phase transitions. Absent keeps legacy pressure behavior. */
  transitions?: ConflictTransition[];
  /** Calendar-bounded background pressure applied by the turn driver. */
  scheduledPressures?: ScheduledConflictPressure[];
  phases: ConflictPhase[];
  /** Classify a nation's role. Pure; reads only RoleContext. */
  roleResolver: (ctx: RoleContext) => ConflictRole;
}

/**
 * The live state of one conflict in one world. A singleton per def per world.
 * `pressure` is bucketed by side ("a" / "b"), mirroring the Vietnam ladder's
 * west/east support, so a two-sided war and a one-sided disaster share a shape.
 */
export interface LivingConflictState {
  /** Durable Yugoslav response trajectory identities; later outcomes do not erase replay fences. */
  appliedResponseOutcomeIds?: string[];
  /** Authored fresh-2027 disposition, distinct from the runtime lifecycle. */
  openingDisposition?: "inherited" | "settled" | "not_applicable" | "counterfactual";
  openingProvenance?: {
    preset: "2027-default";
    evidenceAsOf: string;
    sourceUrls: string[];
    /** Scores are authored game scales, not measurements or future outcomes. */
    scale: "modeled_continuity";
  };
  /** Independent origin trajectories and conserved regional hosting exposure. */
  arabRegional?: ArabRegionalState;
  defKey: string;
  hasOpened: boolean;
  /** Absent on legacy documents and normalized on read. */
  status?: LivingConflictStatus;
  phaseLevel: number;
  /** 0..100 running intensity, moved by events and phase. */
  intensity: number;
  openedYear: number | null;
  /** Stable origin selected from the countries present when a pandemic opens. */
  pandemicOriginCountryId?: string;
  /** Accumulated commitment pressure per side bucket ("a" | "b"). */
  pressure: Record<string, number>;
  /** Named negotiated-crisis tracks. Absent on legacy documents and normalized on read. */
  tracks?: Record<string, number>;
  /** Turns spent on the current phase (drives minDwellTurns). */
  /** Last public rejection applied to this peace process, saved with its consequences. */
  rejectedPeaceReferendumId?: string;
  /** Recent actor-free expiry receipts, persisted with the trajectory write. */
  fallbackResolutionIds?: string[];
  phaseTurns: number;
  /** Turns since the conflict opened (drives everyTurns cadences). */
  totalTurns: number;
  /** Turn claim preventing a replay from advancing clocks or pressure twice. */
  lastProcessedTurn?: number;
  /** Compatibility import asks the current phase to publish its entry beat. */
  emitPhaseEntryNextTurn?: boolean;
  /** Persistent multi-window campaign depth. Absent legacy rows normalize on read. */
  campaign?: LivingCampaignState;
  /** Most recent named resolution outcome reached by a multi-path conflict. */
  resolutionPath?: string;
  representedActors?: ConflictActor[];
  /**
   * Infrastructure-track points already charged as real capital destruction.
   * The potential-growth proxy charges only the remainder, so one outcome's
   * damage is never paid twice.
   */
  realizedInfrastructureDamage?: number;
  updatedAt: Date;
}

/** A resolved event ready to publish: the def event plus who and when. */
export interface FiredEvent {
  /** Stable, deterministic id: `${defKey}:${phaseKey}:${turn}:${eventKey}`. */
  id: string;
  defKey: string;
  phaseKey: string;
  turn: number;
  event: ConflictEvent;
}
