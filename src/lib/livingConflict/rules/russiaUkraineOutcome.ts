import type { GlobalResponseOutcome } from "@/lib/db/types/crisis";
import type {
  CampaignConsequencesDelta,
  CampaignStage,
} from "@/lib/db/types/livingConflictCampaign";
import { applyCampaignOutcome } from "../campaign";
import type {
  ConflictTrackCondition,
  ConflictTransition,
  LivingConflictDef,
  LivingConflictState,
  LivingConflictStatus,
} from "../types";

export type RussiaUkraineResolutionKey =
  | "nato_spillover"
  | "negotiated_settlement"
  | "russian_exhaustion"
  | "coerced_partition"
  | "frozen_contact_line";

export interface RussiaUkraineResolutionSpec {
  key: RussiaUkraineResolutionKey;
  label: string;
  priority: number;
  fromPhase: string;
  toPhase: string;
  toStatus: LivingConflictStatus;
  conditions: ConflictTrackCondition[];
  trackDeltas: Record<string, number>;
  intensityDelta: number;
  tensionDelta: number;
  campaignDelta: CampaignConsequencesDelta;
  nextCampaignStage: CampaignStage;
  wireMessage: string;
}

/**
 * Five distinct broad-war exits with explicit priority ordering.
 * NATO spillover fires first when red lines are breached (and guards against
 * re-firing via natoSpillover max: 0). Negotiations outrank exhaustion, which
 * outranks coerced partition and a frozen contact line.
 */
export const RUSSIA_UKRAINE_RESOLUTIONS: readonly RussiaUkraineResolutionSpec[] = [
  {
    key: "nato_spillover",
    label: "NATO spillover escalation",
    priority: 110,
    fromPhase: "broad_war",
    toPhase: "broad_war",
    toStatus: "active",
    conditions: [
      { track: "escalationRisk", min: 90 },
      { track: "coercivePressure", min: 75 },
      { track: "natoSpillover", max: 0 },
    ],
    trackDeltas: {
      natoSpillover: 100,
      sanctionsPressure: 20,
      westernAid: 20,
      allianceCohesion: 15,
      deterrence: 10,
      displacement: 12,
      warWeariness: 10,
    },
    intensityDelta: 18,
    tensionDelta: 18,
    campaignDelta: {
      regionalSpillover: 25,
      casualties: 10,
      civilianStrain: 12,
      refugees: 10,
    },
    nextCampaignStage: "operations",
    wireMessage:
      "Escalation in Ukraine breaches NATO red lines, widening security pressure across Europe.",
  },
  {
    key: "negotiated_settlement",
    label: "Negotiated settlement",
    priority: 100,
    fromPhase: "broad_war",
    toPhase: "armistice_reconstruction",
    toStatus: "settled",
    conditions: [
      { track: "settlementMomentum", min: 72 },
      { track: "warWeariness", min: 55 },
      { track: "escalationRisk", max: 60 },
    ],
    trackDeltas: {
      sanctionsPressure: -25,
      reconstruction: 20,
      escalationRisk: -25,
      coercivePressure: -20,
      warWeariness: -15,
      displacement: -10,
      directIntervention: -100,
      natoSpillover: -100,
    },
    intensityDelta: -25,
    tensionDelta: -12,
    campaignDelta: {
      settlementMomentum: 25,
      civilianStrain: -12,
      regionalSpillover: -10,
    },
    nextCampaignStage: "aftermath",
    wireMessage:
      "Reciprocal security guarantees and diplomatic momentum secure a negotiated settlement in Ukraine.",
  },
  {
    key: "russian_exhaustion",
    label: "Russian fiscal and military exhaustion",
    priority: 95,
    fromPhase: "broad_war",
    toPhase: "armistice_reconstruction",
    toStatus: "settled",
    conditions: [
      { track: "warWeariness", min: 80 },
      { track: "sanctionsPressure", min: 70 },
      { track: "westernAid", min: 65 },
      { track: "russianEconomicStrain", min: 65 },
    ],
    trackDeltas: {
      territorialControl: 18,
      coercivePressure: -30,
      directIntervention: -100,
      escalationRisk: -20,
      reconstruction: 15,
      sanctionsPressure: -10,
      settlementMomentum: 20,
      natoSpillover: -100,
    },
    intensityDelta: -22,
    tensionDelta: -8,
    campaignDelta: {
      settlementMomentum: 20,
      civilianStrain: -8,
      regionalSpillover: -8,
    },
    nextCampaignStage: "aftermath",
    wireMessage:
      "Sustained sanctions, Western assistance, and fiscal exhaustion force Russian concessions and withdrawal talks.",
  },
  {
    key: "coerced_partition",
    label: "Coerced partition",
    priority: 90,
    fromPhase: "broad_war",
    toPhase: "armistice_reconstruction",
    toStatus: "ceasefire",
    conditions: [
      { track: "westernAid", max: 25 },
      { track: "allianceCohesion", max: 30 },
      { track: "coercivePressure", min: 72 },
      { track: "territorialControl", max: 35 },
      // Keep escalationRisk + 12 strictly below renewed_war (82) to prevent a 2-turn loop.
      { track: "escalationRisk", max: 69 },
    ],
    trackDeltas: {
      territorialControl: -15,
      escalationRisk: 12,
      displacement: 15,
      allianceCohesion: -10,
      deterrence: -10,
      sanctionsPressure: -5,
      settlementMomentum: -15,
    },
    intensityDelta: -8,
    tensionDelta: 14,
    campaignDelta: {
      regionalSpillover: 15,
      refugees: 14,
      civilianStrain: 10,
    },
    nextCampaignStage: "settlement",
    wireMessage:
      "Collapsing Western support allows Moscow to lock in territorial gains, spiking European tension and rearmament pressure.",
  },
  {
    key: "frozen_contact_line",
    label: "Frozen contact line",
    priority: 80,
    fromPhase: "broad_war",
    toPhase: "armistice_reconstruction",
    toStatus: "ceasefire",
    conditions: [
      { track: "warWeariness", min: 75 },
      { track: "settlementMomentum", min: 48 },
      { track: "escalationRisk", max: 68 },
    ],
    trackDeltas: {
      escalationRisk: -8,
      coercivePressure: -8,
      reconstruction: 8,
      warWeariness: -8,
      directIntervention: -50,
      natoSpillover: -50,
    },
    intensityDelta: -14,
    tensionDelta: -2,
    campaignDelta: {
      settlementMomentum: 10,
      civilianStrain: -5,
    },
    nextCampaignStage: "settlement",
    wireMessage:
      "Exhausted fronts harden into a frozen contact line, pausing active fighting while partial sanctions and relapse risks remain.",
  },
];

export function russiaUkraineResolutionTransitions(): ConflictTransition[] {
  return RUSSIA_UKRAINE_RESOLUTIONS.map((spec) => ({
    key: spec.key,
    fromPhase: spec.fromPhase,
    toPhase: spec.toPhase,
    toStatus: spec.toStatus,
    priority: spec.priority,
    conditions: spec.conditions,
  }));
}

export function findRussiaUkraineResolution(
  key: string | null | undefined
): RussiaUkraineResolutionSpec | null {
  if (!key) return null;
  return RUSSIA_UKRAINE_RESOLUTIONS.find((spec) => spec.key === key) ?? null;
}

function clampTrackValue(def: LivingConflictDef, key: string, value: number): number {
  const bounds = def.tracks?.[key];
  const min = bounds?.min ?? 0;
  const max = bounds?.max ?? 100;
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampIntensity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/** Pure state transition for a named broad-war resolution path. */
export function applyRussiaUkraineResolution(
  def: LivingConflictDef,
  state: LivingConflictState,
  resolution: RussiaUkraineResolutionSpec,
  resolutionTurn: number
): LivingConflictState {
  const tracks = { ...(state.tracks ?? {}) };
  for (const [key, delta] of Object.entries(resolution.trackDeltas)) {
    const base = tracks[key] ?? def.tracks?.[key]?.initial ?? 0;
    tracks[key] = clampTrackValue(def, key, base + delta);
  }
  const campaign = applyCampaignOutcome(state.campaign, {
    resolutionId: `russia_ukraine_resolution:${resolution.key}:${resolutionTurn}`,
    outcomeId: resolution.key,
    delta: resolution.campaignDelta,
    nextStage: resolution.nextCampaignStage,
  }).state;
  const targetPhase = def.phases.find((phase) => phase.key === resolution.toPhase);
  return {
    ...state,
    phaseLevel: targetPhase?.level ?? state.phaseLevel,
    phaseTurns: targetPhase && targetPhase.level !== state.phaseLevel ? 0 : state.phaseTurns,
    status: resolution.toStatus,
    intensity: clampIntensity(state.intensity + resolution.intensityDelta),
    tracks,
    campaign,
    resolutionPath: resolution.key,
  };
}

const OPERATIONS_OUTCOMES = new Set([
  "proxy_conflict",
  "limited_incursion",
  "broad_invasion",
  "energy_cyber_escalation",
  "attrition_offensive",
  "ceasefire_relapse_crisis",
]);

const AFTERMATH_OUTCOMES = new Set(["guaranteed_reconstruction", "staged_sanctions_unwind"]);

const SETTLEMENT_OUTCOMES = new Set([
  "negotiated_neutrality",
  "deterrence_holds",
  "ceasefire_framework",
  "armed_containment",
  "fragile_freeze",
]);

function addDelta(tracks: Record<string, number>, key: string, delta: number): void {
  if (delta === 0) return;
  tracks[key] = (tracks[key] ?? 0) + delta;
}

/** National relief, assistance, and China leverage still apply when another outcome wins the headline. */
export function russiaUkraineOutcome(
  state: LivingConflictState,
  selected: GlobalResponseOutcome,
  outcomes: readonly GlobalResponseOutcome[],
  scores: Readonly<Record<string, number>>
): GlobalResponseOutcome {
  const base =
    selected.outcomeId === "broad_invasion" && state.phaseLevel < 4
      ? (outcomes.find((outcome) => outcome.outcomeId === "limited_incursion") ?? selected)
      : selected;
  const finite = (axis: string, cap: number) =>
    Number.isFinite(scores[axis]) ? Math.max(0, Math.min(cap, scores[axis])) : 0;
  const relief = finite("aid", 12);
  const militaryAid = finite("militaryAid", 12);
  const sanctions = finite("sanctions", 12);
  const chinaLifeline = finite("chinaLifeline", 10);
  const sanctionsOffset = finite("sanctionsOffset", 8);
  const chinaMediation = finite("chinaMediation", 10);
  const pacificHedge = finite("pacificHedge", 8);
  const westernFatigue = finite("westernFatigue", 10);
  const attritionPressure = finite("attritionPressure", 10);
  const energyWeaponization = finite("energyWeaponization", 8);
  const cyberStrike = finite("cyberStrike", 8);
  const sanctionsUnwind = state.phaseLevel === 6 ? finite("sanctionsUnwind", 10) : 0;
  const reconstructionScore = state.phaseLevel === 6 ? finite("reconstruction", 12) : 0;
  const relapsePressure = state.phaseLevel === 6 ? finite("relapsePressure", 10) : 0;

  const tracks = { ...base.trackDeltas };
  addDelta(tracks, "displacement", -relief / 2);
  addDelta(tracks, "reconstruction", state.phaseLevel === 6 ? relief : 0);
  addDelta(tracks, "westernAid", militaryAid);
  addDelta(tracks, "sanctionsPressure", sanctions);

  if (chinaLifeline > 0 || sanctionsOffset > 0) {
    const offset = Math.min(6, sanctionsOffset * 0.75);
    addDelta(tracks, "sanctionsPressure", -offset);
    addDelta(tracks, "warWeariness", -chinaLifeline * 0.4);
    addDelta(tracks, "coercivePressure", chinaLifeline * 0.5);
    addDelta(tracks, "escalationRisk", chinaLifeline * 0.4);
  }
  if (chinaMediation > 0) {
    addDelta(tracks, "settlementMomentum", chinaMediation * 1.2);
    addDelta(tracks, "escalationRisk", -chinaMediation * 0.4);
  }
  if (pacificHedge > 0) {
    addDelta(tracks, "escalationRisk", -pacificHedge * 0.25);
  }
  if (westernFatigue > 0) {
    addDelta(tracks, "westernAid", -westernFatigue * 0.8);
    addDelta(tracks, "allianceCohesion", -westernFatigue * 0.8);
  }
  if (attritionPressure > 0) {
    addDelta(tracks, "warWeariness", attritionPressure * 0.5);
  }
  if (energyWeaponization > 0 || cyberStrike > 0) {
    const asymmetric = energyWeaponization + cyberStrike;
    addDelta(tracks, "infrastructureDamage", asymmetric * 0.5);
    addDelta(tracks, "escalationRisk", asymmetric * 0.35);
  }
  if (sanctionsUnwind > 0) {
    addDelta(tracks, "sanctionsPressure", -sanctionsUnwind * 1.2);
    addDelta(tracks, "reconstruction", sanctionsUnwind * 0.6);
  }
  if (reconstructionScore > 0) {
    addDelta(tracks, "reconstruction", reconstructionScore);
    addDelta(tracks, "displacement", -reconstructionScore * 0.4);
  }
  if (relapsePressure > 0) {
    addDelta(tracks, "escalationRisk", relapsePressure * 1.2);
    addDelta(tracks, "coercivePressure", relapsePressure * 0.8);
  }

  const baseTension = base.tensionDelta ?? 0;
  const chinaTensionBump = chinaLifeline > 0 ? 2 : 0;
  const tensionDelta =
    base.tensionDelta !== undefined || chinaTensionBump > 0
      ? baseTension + chinaTensionBump
      : undefined;

  const nextCampaignStage: CampaignStage = OPERATIONS_OUTCOMES.has(base.outcomeId)
    ? "operations"
    : AFTERMATH_OUTCOMES.has(base.outcomeId)
      ? "aftermath"
      : SETTLEMENT_OUTCOMES.has(base.outcomeId)
        ? state.phaseLevel === 6
          ? "aftermath"
          : "settlement"
        : state.phaseLevel === 3 || state.phaseLevel === 5
          ? "operations"
          : "posture";

  return {
    ...base,
    nextCampaignStage,
    ...(tensionDelta !== undefined ? { tensionDelta } : {}),
    trackDeltas: tracks,
    campaignDelta: {
      ...base.campaignDelta,
      civilianStrain: (base.campaignDelta?.civilianStrain ?? 0) - relief / 2,
    },
  };
}
