import type {
  RefugeeReceptionSpec,
  RefugeeReceptionOrder,
  RefugeeReceptionResult,
} from "@/lib/livingConflict/rules/refugeeReception";
import type {
  ConflictCivilianLossSpec,
  ConflictCivilianLossOrder,
  ConflictCivilianLossResult,
} from "@/lib/livingConflict/rules/civilianLoss";
import type { CapacityDestructionSpec, CapacityDestructionSummary } from "./conflictCapacity";
import { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CommodityType } from "@/lib/constants/commodities";
import type {
  CampaignCapabilitySnapshot,
  CampaignCommitment,
  CampaignConsequencesDelta,
  CampaignRequirement,
  CampaignResponseVisibility,
  CampaignStage,
  CampaignWindowSnapshot,
} from "./livingConflictCampaign";
import type { CrisisInstance } from "@/lib/crises/v2/types";

export interface CrisisEffect {
  effectType: "flat" | "tick" | "decay";
  /**
   * `gdpLoss` is a one-time, real output hit: `value` is the FRACTION of the
   * affected region's GDP destroyed (e.g. 0.03 = 3%), applied once at startTurn
   * as a multiplicative reduction to `state.gdp`. Distinct from `metric` →
   * `economic.gdpGrowth`, which is an ongoing drag on the growth RATE. Use
   * `gdpLoss` for physical-destruction disasters, the growth-rate path for
   * persistent economic crises.
   */
  targetType: "metric" | "approval" | "profitMargin" | "inflation" | "gdpLoss" | "stat";
  /** For stat effects: which stat key to target (charisma, debate, energy, etc.) */
  statKey?: string;
  metricCategory: string | null;
  metricField: string | null;
  sectorType: string | null;
  strategyId: string | null;
  value: number;
  label: string;
  /**
   * How a `profitMargin` effect bites under the plants market tier.
   *
   * - `"physical"`: the event stops real output (blackout, port shutdown,
   *   plant halt, input shortage). `value` (pp of margin) is re-read as a
   *   production haircut: `productionFactor *= 1 - |value|/100`.
   * - `"financial"`: a price, credit, or sentiment shock. Stays a margin hit;
   *   tonnage unchanged.
   *
   * Absent = `"financial"`. Load-bearing: effects are snapshotted at spawn,
   * so already-live crises carry no flag and must keep margin-only behavior.
   * Ignored below the plants tier.
   */
  physicality?: "physical" | "financial";
}

/**
 * A real-subsystem action a crisis decision option can invoke, in addition to
 * its flat `effects`. Where `effects` only nudge metrics/approval, an `action`
 * reaches into an actual game subsystem — files a bill, issues a taking, spawns
 * a court case — so a crisis choice has genuine, contestable consequences that
 * tie into the rest of the mechanics (ROTDM).
 *
 * Handlers live in `src/lib/crises/optionActions.ts` and are dispatched by
 * `submitCrisisDecision` AFTER the option's `effects` apply and BEFORE the tree
 * navigates. A handler that throws does not roll back already-applied effects;
 * keep handlers side-effect-safe and idempotent where practical. This is the
 * reusable hook every future crisis builds on — add a new `kind` + handler, not
 * a new bespoke crisis engine.
 */
export type CrisisOptionAction =
  /** Head of government seizes the target sector by emergency executive taking
   *  (the `method: "executive"` nationalize path). Solvent player corps are
   *  rejected upstream, which is what forces the court fight or the bill. */
  | { kind: "executiveNationalize"; sectorType: string }
  /** Block all trade with one country for a number of turns. */
  | { kind: "tradeBoycott"; targetCountryId: string; durationTurns: number }
  /** Spawn a Supreme Court docket case reviewing an executive taking. If the
   *  sitting bench's economic lean diverges from the taking, the ruling reverts
   *  it. This is the bridge that makes an executive order contestable. */
  | { kind: "scotusChallenge"; axis: "economic" | "social"; revertLabel: string }
  /** Introduce an emergency nationalization bill straight into active voting
   *  (the crisis-aid fast path: no NPI/action cost, short window). Passage is
   *  the authorization — fair-value taking, no court risk, but needs the votes. */
  | { kind: "emergencyNationalizeBill"; sectorType: string; sectorCarveFraction?: number }
  /** Open (or offer) government-brokered bargaining for the struck sector.
   *  Pre-nationalization this is mediation; post-nationalization the SOE is the
   *  employer and it is a direct negotiation. */
  | { kind: "openBargaining"; sectorType: string }
  /** Settle the dispute by conceding a wage floor across the struck sector,
   *  ending the strike immediately at an inflationary cost. */
  | { kind: "settleWageFloor"; sectorType: string }
  /** Roll a chance to spawn another crisis from a template, in a country
   *  chosen from a named pool. Used for cascades (tolerating unrest lets it
   *  spread to a neighboring Warsaw Pact satellite) and delayed backlash
   *  (a genuine reform movement provokes a hardliner crisis in the same
   *  country). `chance` is evaluated once, at option-resolution time. */
  | {
      kind: "spawnFollowUpCrisis";
      templateKey: string;
      countryPool: "warsawPactSatellites" | "sameCountry";
      /** Exclude the crisis's own country from the pool (only meaningful for
       *  "warsawPactSatellites" — a cascade should land somewhere else). */
      excludeCurrentCountry?: boolean;
      /** 0-1 probability the follow-up actually spawns. */
      chance: number;
    }
  /** Introduce a provision-less, direct-to-active concession/legislation bill
   *  (the crisis-aid fast path: no NPI/action cost, 24h window). Used for
   *  concession options — civil rights and voting protections, a draft/troop
   *  review, federal housing and jobs investment — that need a real,
   *  contestable vote in Congress rather than a flat approval nudge. */
  | { kind: "concessionBill"; title: string; summary: string; category: string }
  /** Commit money and materiel to this superpower's side of the Vietnam ladder.
   *  Spends a rung-scaled share of GDP through the aid scaling and treasury
   *  path, raises that side's committed support, and can climb a rung. The side
   *  is derived from the responding country, so one option serves both leaders. */
  | { kind: "vietnamSupport" }
  /** Pull back from the Vietnam ladder: drain this side's committed support and,
   *  once it is spent, climb down a rung. Costs approval with hawks. */
  | { kind: "vietnamDeescalate" }
  /** The executive's answer to a wildcat general strike called against an
   *  enacted union ban. Each response reaches a different subsystem: `army` and
   *  `negotiate` (on a successful roll) resolve the crisis document itself,
   *  `rideOut` rewrites the crisis's remaining effects, and `backDown` repeals
   *  the ban through the same primitive the legislature uses. `negotiate` is the
   *  one action in the game that can decline to resolve its interaction, so its
   *  option loops back to its own node for another attempt. Handlers live in
   *  `src/lib/crises/unionBanStrike.ts`. */
  | {
      kind: "unionBanStrikeResponse";
      response: "army" | "negotiate" | "rideOut" | "backDown";
    }
  /** A government's response to a recurring high-tension wartime emergency.
   *  These options alter the real mitigation, sector-demand, treasury, approval,
   *  and democratic-health systems rather than resolving as random events. */
  | {
      kind: "warEmergencyResponse";
      response:
        | "panic_ration"
        | "panic_calm"
        | "panic_release"
        | "bank_guarantee"
        | "bank_holiday"
        | "bank_stand_by"
        | "civil_defense_fund"
        | "civil_defense_drills"
        | "civil_defense_dismiss"
        | "protests_address"
        | "protests_march"
        | "protests_crackdown";
    }
  /** Apply a financial-crisis choice through balanced treasury and bank settlement. */
  | {
      kind: "financialCrisisResponse";
      response:
        | "recapitalize"
        | "guarantee"
        | "resolve"
        | "stimulus"
        | "austerity"
        | "restructure"
        | "sovereign_support";
    }
  /** Move a negotiated living conflict through its persistent tracks and
   * lifecycle. The definition owns track bounds and valid phase keys. */
  | {
      kind: "livingConflictTrajectory";
      conflictKey: string;
      trackDeltas?: Record<string, number>;
      nextConflictPhase?: string;
      nextConflictStatus?:
        "dormant" | "active" | "ceasefire" | "negotiating" | "settled" | "closed";
      regionalEffects?: {
        regionId: string;
        independenceDesireDelta?: number;
        devolutionSatisfactionDelta?: number;
      };
    }
  /** Introduce a real national ratification bill and record the resulting
   * movement in a negotiated living conflict. Passage remains contestable. */
  | {
      kind: "livingConflictRatificationBill";
      conflictKey: string;
      title: string;
      summary: string;
      category: string;
      trackDeltas?: Record<string, number>;
    };

export interface CrisisDecisionOption {
  optionId: string;
  label: string;
  description: string;
  /**
   * Turns cut from the crisis when this option is chosen, on top of any
   * collective-aid reduction. The do-nothing option carries none.
   *
   * Any option whose description promises a shorter crisis MUST set this.
   * Applied by `calculateDecisionDurationReduction`, which reads the options
   * named in the interaction's `resolutionPath`. Floored so a crisis always lasts
   * at least one turn.
   *
   * CAUTION when adding one to a node with a `timeLimitMinutes`:
   * `autoResolveCrisisInteraction` falls back to the `"decline"` option, or to
   * `options[0]` when there is none, and pushes it onto the resolution path, so
   * the reduction is granted to a government that never answered. Order the
   * options so the fallback is the do-nothing one if you give such a node a
   * deadline.
   */
  durationReductionTurns?: number;
  effects: CrisisEffect[];
  nextNodeId: string | null;
  requiredBudget?: number;
  requiredApproval?: number;
  collectiveContribution?: number;
  /** Optional real-subsystem action fired when this option is chosen. See
   *  {@link CrisisOptionAction}. Absent = effects-only (legacy behaviour). */
  action?: CrisisOptionAction;
  /**
   * Contributions to a shared global-response tally. Axes are authored by the
   * event (for example `escalation`, `restraint`, `aid`, or `mediation`) and
   * summed once when the response window closes.
   */
  responseScores?: Record<string, number>;
  /** Spend this share of the responding country's GDP from its treasury. */
  treasuryCostPctGdp?: number;
  /** Conserved civilian admissions and recurring services, authorized by this choice. */
  refugeeReception?: RefugeeReceptionSpec;
  /** Live national capacity and campaign-stage requirements, enforced server-side. */
  campaignRequirement?: CampaignRequirement;
  /** Persistent contribution to the campaign, beyond this option's immediate effects. */
  campaignCommitment?: CampaignCommitment;
  /** Covert choices are redacted from other governments unless later exposed. */
  responseVisibility?: CampaignResponseVisibility;
}

/** A government's relationship to a shared world event. */
export type GlobalResponseRole =
  "belligerent" | "backer_a" | "backer_b" | "strategic_partner" | "neighbor" | "bloc" | "bystander";

export interface CrisisDecisionNode {
  nodeId: string;
  // Decisions are always made by selecting a predefined option (multiple choice).
  // Free-text input is intentionally not supported.
  type: "choice" | "collective" | "terminal" | "aid";
  title: string;
  description: string;
  options?: CrisisDecisionOption[];
  /**
   * Role-specific choices for a global-response event. `options` remains the
   * fallback and keeps ordinary crisis nodes unchanged. The interaction route
   * exposes only the responding country's menu.
   */
  optionsByRole?: Partial<Record<GlobalResponseRole, CrisisDecisionOption[]>>;
  collectiveTarget?: number;
  collectiveCurrency?: string;
  /** Aid nodes only: slider cap as a fraction of the sender's GDP (default AID_MAX_PCT_GDP). */
  aidMaxPctGdp?: number;
  /** Aid nodes only: slider default as a fraction of the sender's GDP (default AID_DEFAULT_PCT_GDP). */
  aidDefaultPctGdp?: number;
  nextNodeId?: string;
  outcomeEffects?: CrisisEffect[];
  outcomeMessage?: string;
  requiredRoles: (
    | "headOfState"
    | "cabinet"
    | "stateGovernor"
    | "partyLeader"
    | "centralBankChair"
    | "financeMinister"
    | "any"
  )[];
  /** Optional national allow-list for sequential cross-government negotiations. */
  requiredCountryIds?: string[];
  /** Optional regional allow-list, used with stateGovernor for devolved executives. */
  requiredRegionIds?: string[];
  /**
   * Optional allow-list applied when `partyLeader` is required. Abbreviations
   * are used because authored conflict definitions cannot depend on per-world
   * Mongo ObjectIds.
   */
  requiredPartyAbbreviations?: string[];
  /** Canonical cabinet position IDs, applied to the cabinet responder role. */
  requiredCabinetPositionIds?: string[];
  timeLimitMinutes: number | null;
}

/** One head of state's response to a multi-responder (global) crisis. Each
 *  affected country's leader may record exactly one, and the chosen option's
 *  effects are applied scoped to that leader's own country. */
export interface CrisisLeaderResponse {
  countryId: string;
  characterId: ObjectId;
  characterName: string;
  /** The decision node answered (multi-responder crises stay on one node). */
  nodeId: string;
  optionId: string;
  /** Denormalized option label so the display needs no tree lookup. */
  optionLabel: string;
  /** Relationship to the event at the time of the response. */
  responseRole?: GlobalResponseRole;
  /** Snapshots keep the public ledger legible after authoring changes. */
  effects?: CrisisEffect[];
  responseScores?: Record<string, number>;
  capabilitySnapshot?: CampaignCapabilitySnapshot;
  campaignCommitment?: CampaignCommitment;
  visibility?: CampaignResponseVisibility;
  revealedAt?: Date;
  respondedAt: Date;
  refugeeReceptionOrder?: RefugeeReceptionOrder;
  refugeeReceptionResult?: RefugeeReceptionResult;
}

export interface GlobalResponseOutcomeCondition {
  axis: string;
  min?: number;
  max?: number;
}

export interface CrisisTradeSanction {
  participationAxis: string;
  targetRole: GlobalResponseRole;
  commodity: CommodityType;
  durationTurns: number;
}

export interface GlobalResponseOutcome {
  outcomeId: string;
  label: string;
  description: string;
  /** First matching outcome wins, highest priority first. */
  priority: number;
  conditions: GlobalResponseOutcomeCondition[];
  /** Applied once to every country assigned the named role. */
  effectsByRole?: Partial<Record<GlobalResponseRole, CrisisEffect[]>>;
  /** Persistent living-conflict trajectory changes applied at resolution. */
  intensityDelta?: number;
  pressureDelta?: Partial<Record<"a" | "b", number>>;
  /** Named negotiated-crisis progress changes applied at resolution. */
  trackDeltas?: Record<string, number>;
  /** Optional explicit phase jump for ceasefires, breakdowns, and settlements. */
  nextConflictPhase?: string;
  /** Optional durable lifecycle change independent of campaign stage. */
  nextConflictStatus?: "dormant" | "active" | "ceasefire" | "negotiating" | "settled" | "closed";
  /** Persistent campaign damage, settlement progress, and stage transition. */
  campaignDelta?: CampaignConsequencesDelta;
  nextCampaignStage?: CampaignStage;
  /** Discrete change to the shared Cold War tension ledger. */
  tensionDelta?: number;
  /** Enforceable trade restriction for governments that explicitly participated. */
  tradeSanction?: CrisisTradeSanction;
  /** Explicit resident deaths, independent of campaign risk scores. */
  civilianLoss?: ConflictCivilianLossSpec;
  /** Physical destruction of named regions' capital stock, repaired through the sovereign's budget. */
  capacityDestruction?: CapacityDestructionSpec;
  wireMessage: string;
}

export interface GlobalResponseDefinition {
  conflictKey: string;
  eventKey: string;
  /** Snapshotted role map. Only listed countries may answer. */
  roleByCountry: Record<string, GlobalResponseRole>;
  /** Deterministic expiry choice for an eligible government that sends no order. */
  defaultOptionIdByRole: Partial<Record<GlobalResponseRole, string>>;
  outcomes: GlobalResponseOutcome[];
  defaultOutcomeId: string;
  campaign?: CampaignWindowSnapshot;
}

export interface ResolvedGlobalResponse {
  outcomeId: string;
  label: string;
  description: string;
  scores: Record<string, number>;
  respondedCountries: number;
  eligibleCountries: number;
  campaignStageBefore?: CampaignStage;
  campaignStageAfter?: CampaignStage;
  civilianLossOrder?: ConflictCivilianLossOrder;
  civilianLossResult?: ConflictCivilianLossResult;
  /** Regions whose capital stock this outcome destroyed, and what was skipped. */
  capacityDestruction?: CapacityDestructionSummary;
  resolvedAt: Date;
}

export interface CrisisInteraction {
  _id: ObjectId;
  crisisId: ObjectId;
  decisionTree: CrisisDecisionNode[];
  currentNodeId: string | null;
  collectiveTarget: number | null;
  collectiveCurrent: number;
  contributors: Array<{
    countryId: string;
    amount: number;
    characterId: ObjectId;
    contributedAt: Date;
  }>;
  /**
   * Multi-responder (global) crises only: one entry per country whose leader has
   * responded. Each leader picks for their own nation, so the interaction stays
   * open on its single choice node collecting responses rather than resolving on
   * the first decision. Absent/empty for single-responder (country/region)
   * crises, which still resolve on the first leader's choice.
   */
  leaderResponses?: CrisisLeaderResponse[];
  globalResponseOutcome?: ResolvedGlobalResponse;
  /** Durable response outbox; claiming a leader's choice writes these atomically. */
  populationOrderEpochId?: string;
  populationOrdersPending?: boolean;
  /** Outcome CAS owns this separate outbox so response completion cannot clear it. */
  civilianLossEpochId?: string;
  civilianLossPending?: boolean;
  decisionDeadline: Date | null;
  autoResolveOnExpiry: boolean;
  resolvedAt: Date | null;
  resolutionPath: string[];
  resolutionOutcome: "success" | "partial" | "failure" | "auto" | "completed" | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Membership of a chained crisis family: several templates that are rungs of one
 * escalating event rather than independent crises.
 *
 * When a crisis carrying a chain expires, `processCrisisChain` asks the family's
 * registered level resolver where the underlying state now sits and spawns the
 * template whose `rung` matches. That indirection is the point: the chain is not
 * a fixed "A then B then C" list, so a family can climb, hold or climb back down
 * according to what players actually did, and a family that has fallen to level
 * 0 simply stops.
 */
export interface CrisisChain {
  /** Family id, e.g. "vietnam". Shared by every rung of the same event. */
  family: string;
  /** This template's position on the family's ladder. 1 = the opening event. */
  rung: number;
}

export interface Crisis {
  _id: ObjectId;
  name: string;
  description: string;
  /** Unique hero image URL for this crisis (copied from template at creation time). */
  heroImage?: string;
  scope: "global" | "country" | "region";
  countryIds: string[];
  regionIds: string[];
  status: "active" | "resolved";
  startTurn: number;
  endTurn: number | null;
  durationTurns: number | null;
  /** Last turn a mass underground drive prolonged a union-ban general strike. */
  lastUndergroundExtensionTurn?: number;
  effects: CrisisEffect[];
  wireMessageOnStart: string;
  wireMessageOnEnd: string | null;
  createdBy: ObjectId | null;
  createdAt: Date;
  resolvedAt: Date | null;
  /** True when generated by any automatic spawner (disaster or economic/political). */
  autoGenerated?: boolean;
  /**
   * The `ALL_CRISIS_TEMPLATES` key this crisis was created from, when created from a template. A chained family needs to know which rung just ended to decide what follows. Absent on hand-authored and pre-existing crises, which never chain.
   */
  templateKey?: string;
  /** Chained-family membership, copied from the template. See {@link CrisisChain}. */
  chain?: CrisisChain;
  /** Which automatic spawner produced this crisis, so the disaster and
   *  economic/political systems don't block each other's "one active" guards.
   *  Absent on manually-created crises. */
  autoSource?: "disaster" | "condition" | "random";
  /**
   * A positive event (trade offer, hosting bid, accord) delivered through the
   * crisis machinery. Copied from the template. Opportunities never count
   * toward the severe-crisis stacking limit and are never deferred by it.
   */
  opportunity?: boolean;
  /** Bounded automatic weather-disaster treasury charge, reconciled by crisis ID. */
  autoDisasterFiscalCost?: number;
  autoDisasterFiscalPaidLocal?: number;
  autoDisasterFiscalCurrency?: import("@/lib/constants/currencyCodes").CurrencyCode;
  /** Unpaid local-currency fiscal loss, retained until funded rather than silently waived. */
  autoDisasterFiscalUnfundedCost?: number;
  // NEW: interaction definition
  interactionDefinition?: {
    decisionTree: CrisisDecisionNode[];
    autoResolveOnExpiry: boolean;
  };
  /** Shared, role-aware response and aggregate-outcome rules for this event. */
  globalResponse?: GlobalResponseDefinition;
  /** Deterministic living-conflict event id used to suppress replay duplicates. */
  livingConflictEventId?: string;
  /** Crisis v2 stage, severity and accountability state. Absent on crises that predate v2. */
  v2?: CrisisInstance;
  /** Last turn any scar of this crisis is still in force; the scar passes read crises by it. */
  scarsHealUntil?: number;
  /**
   * What a v2 crisis currently does to plant output, rewritten each turn the
   * crisis runs. `routedTurn` is the turn the cuts were computed for.
   */
  v2Output?: CrisisV2Output;
  /** Population orders raised by Crisis v2 effects; the demographics phase consumes them. */
  populationOrders?: CrisisPopulationOrders;
}

export interface CrisisPopulationOrders {
  epochId: string;
  /** True while any order below is still pending, so the phase reads only live crises. */
  pending: boolean;
  civilianLoss: ConflictCivilianLossOrder[];
  reception: RefugeeReceptionOrder[];
}

export interface CrisisV2Output {
  routedTurn: number;
  /** Physical output cuts in margin points (<= 0); `null` sector = every sector. */
  productionCuts: { sectorType: string | null; points: number }[];
}

/**
 * A lever use waiting to be counted by the Crisis v2 turn phase. The phase
 * consumes a row by stamping `appliedTurn`; rows with a null stamp are pending.
 */
export interface CrisisLeverUse {
  attribution?: import("@/lib/crises/v2/types").AccountabilityAttribution;
  _id: ObjectId;
  crisisId: ObjectId;
  leverId: string;
  holderId: string;
  /** Share of full effect, 0..1. Absent = 1. */
  intensity?: number;
  submittedTurn: number;
  appliedTurn: number | null;
  /**
   * `pending` from the moment the pull claims its unique slot until its cost has
   * landed; the turn phase skips pending rows. Absent on rows written before
   * costs existed, which count as charged.
   */
  chargeState?: "pending" | "charged";
  /** Cost actually debited, after scaling by intensity. */
  cost?: import("@/lib/crises/v2/types").LeverCost;
  /** Country the holder acted for, so stance consequences land on their own nation. */
  countryId?: string;
  /** Corporation whose cash paid, for corporate levers. */
  corporationId?: ObjectId;
  /** Emergency bill that authorised the use, for legislature levers. */
  billId?: ObjectId;
  createdAt: Date;
}

/**
 * A lever use waiting to be counted by the Crisis v2 turn phase. The phase
 * consumes a row by stamping `appliedTurn`; rows with a null stamp are pending.
 */
export interface CrisisLeverUse {
  _id: ObjectId;
  crisisId: ObjectId;
  leverId: string;
  holderId: string;
  /** Share of full effect, 0..1. Absent = 1. */
  intensity?: number;
  submittedTurn: number;
  appliedTurn: number | null;
  createdAt: Date;
}

/**
 * A lever use waiting to be counted by the Crisis v2 turn phase. The phase
 * consumes a row by stamping `appliedTurn`; rows with a null stamp are pending.
 */
export interface CrisisLeverUse {
  _id: ObjectId;
  crisisId: ObjectId;
  leverId: string;
  holderId: string;
  /** Share of full effect, 0..1. Absent = 1. */
  intensity?: number;
  submittedTurn: number;
  appliedTurn: number | null;
  /**
   * `pending` from the moment the pull claims its unique slot until its cost has
   * landed; the turn phase skips pending rows. Absent on rows written before
   * costs existed, which count as charged.
   */
  chargeState?: "pending" | "charged";
  /** Cost actually debited, after scaling by intensity. */
  cost?: import("@/lib/crises/v2/types").LeverCost;
  /** Corporation whose cash paid, for corporate levers. */
  corporationId?: ObjectId;
  /** Emergency bill that authorised the use, for legislature levers. */
  billId?: ObjectId;
  createdAt: Date;
}

/** One row per (auto-crisis template, scope key) tracking the last turn it
 *  spawned, so the spawner can enforce per-template cooldowns. `scopeKey` is a
 *  countryId for national/regional crises or "GLOBAL" for world-scoped ones. */
export interface CrisisAutoCooldown {
  _id: string; // `${templateKey}:${scopeKey}`
  templateKey: string;
  scopeKey: string;
  lastSpawnTurn: number;
  /**
   * Hysteresis latch for condition-tier triggers. Set false on spawn; set true
   * again only once the trigger condition has CLEARED by its `clearMargin`. A
   * disarmed template cannot re-spawn even after its cooldown expires. Absent
   * on legacy rows, which are read as armed.
   */
  armed?: boolean;
  /** Retired deferral marker; the next spawn clears it from rows that still carry one. */
  deferredTurn?: number;
  updatedAt: Date;
}

/** Geographic hazard categories used to gate regional disasters realistically
 *  (no hurricanes in landlocked regions, tornadoes only on plains, etc.). A
 *  region's tags are curated in `src/lib/crises/regionHazards.ts`. */
export type HazardTag =
  | "coastal"
  | "seismic"
  | "tornado"
  | "volcanic"
  | "flood"
  | "wintry"
  | "wildfire"
  | "arid"
  /** Long hot summers: climate pressure adds cooling demand here. */
  | "hot";

/** Geographic eligibility for an auto-spawned crisis. */
export interface CrisisGeo {
  /** Allow-list of countries. Undefined = every enabled country. */
  countries?: CountryId[];
  /** Deny-list, applied after the allow-list. */
  excludeCountries?: CountryId[];
  /** Region must carry ALL of these hazard tags (regional disasters only). */
  requiresRegionTags?: HazardTag[];
}

/** National metrics the condition-trigger engine can read. */
export type TriggerMetric =
  | "gdpGrowth"
  | "inflationRate"
  | "unemploymentRate"
  | "approval"
  | "powerGridReliability"
  | "fxDepreciation"
  /** Share of settled funded capacity in plants losing money; recorded by the market adjustment signal. */
  | "lossShare";

export interface TriggerClause {
  metric: TriggerMetric;
  op: "lt" | "gt";
  threshold: number;
  /** Require the clause to hold for N consecutive turns (history-based). */
  consecutiveTurns?: number;
  /** For `fxDepreciation`: percentage drop measured over this many turns. */
  windowTurns?: number;
  /**
   * Hysteresis band, in the clause's own units. The clause FIRES at `threshold`
   * but only RE-ARMS once the metric is back past `threshold` by this much on
   * the healthy side. Without it a crisis whose own effects depress its trigger
   * metric re-fires forever on every cooldown expiry, because the metric it
   * damaged never climbs back over the same line it fell through. Default 0
   * (no hysteresis) for clauses that do not need it.
   */
  clearMargin?: number;
}

/** Declarative trigger condition: every clause must hold (logical AND). */
export interface TriggerCondition {
  all: TriggerClause[];
}

/** Automatic trigger configuration for economic/political crises.
 *  - `condition`: country-scoped, fires when national metrics cross thresholds.
 *  - `random`: country- or world-scoped, fires on a deterministic per-turn roll. */
export type CrisisAutoTrigger =
  | { kind: "condition"; cooldownTurns: number; condition: TriggerCondition }
  | { kind: "random"; cooldownTurns: number; scope: "country" | "global"; spawnChance: number };

/** Crisis template metadata. Templates may specify a different default duration
 *  for each scope they can target. The runtime Crisis document still stores a
 *  single `durationTurns`; the template's scope-aware default is resolved at
 *  creation time. */
export interface CrisisTemplate extends Omit<
  Crisis,
  "_id" | "createdBy" | "createdAt" | "resolvedAt" | "startTurn" | "endTurn" | "status"
> {
  /** Per-scope default durations. When a scope is absent, callers fall back to
   *  `durationTurns`. */
  durationByScope?: Partial<Record<Crisis["scope"], number>>;
  /** Chained-family membership. See {@link CrisisChain}. Absent = a standalone
   *  crisis that neither follows from nor leads to another. */
  chain?: CrisisChain;
  /** Eligible for the regional auto-disaster spawn pool. Despite the name this
   *  also covers infrastructure disasters (bridge collapse, port closure) that
   *  spawn region-scoped alongside natural disasters. */
  naturalDisaster?: boolean;
  /** Geographic eligibility for auto-spawning (region tags + country gating). */
  geo?: CrisisGeo;
  /** Automatic economic/political trigger (Tiers A/B/C). Mutually exclusive with
   *  `naturalDisaster` in practice — disasters use the regional spawner instead. */
  autoTrigger?: CrisisAutoTrigger;
  /** Per-template cooldown (turns) for the regional disaster pool, so the same
   *  disaster type does not repeat in a country too soon. Defaults applied by the
   *  spawner when absent. */
  disasterCooldownTurns?: number;
  /**
   * First in-game year this template may auto-spawn, inclusive. Absent means
   * "always has existed".
   *
   * Replaces the previous `notForEras: string[]`, which listed seed PRESETS.
   * A preset never changes, so that gate was permanent: a 1991-seeded world
   * that had advanced to 2008 still blocked the cyber, tech-bubble and
   * disinformation templates forever, decades after they became apt. Resolving
   * against `gameState.currentYear` instead makes the window open as the world
   * reaches it — the whole point of the era program.
   *
   * Admin can still create any template manually; this only gates auto-spawn.
   */
  fromYear?: number;
  /**
   * Last in-game year this template may auto-spawn, inclusive. Absent means
   * "still current". For framings that stop applying rather than start.
   */
  untilYear?: number;
}
