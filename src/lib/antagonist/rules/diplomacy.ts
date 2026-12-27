/**
 * Pure, portable rules for Evil Keir bilateral diplomacy, persistent strategic
 * goals, player ambition summaries, AI-to-AI coordination notes, and emerging
 * 2027 theater visibility. Zero database, clock, RNG, env, or network access.
 */

export const STRATEGIC_GOAL_KINDS = [
  "counter_ambition",
  "build_coalition",
  "secure_supply",
  "deter",
  "ease_sanctions",
  "coordinate_partner",
] as const;

export type StrategicGoalKind = (typeof STRATEGIC_GOAL_KINDS)[number];

export const STRATEGIC_GOAL_STATUSES = ["active", "achieved", "abandoned"] as const;

export type StrategicGoalStatus = (typeof STRATEGIC_GOAL_STATUSES)[number];

export const DIPLOMATIC_NOTE_KINDS = [
  "proposal",
  "un_coordination",
  "warning",
  "deal_offer",
  "assurance",
  "counter_ambition",
] as const;

export type DiplomaticNoteKind = (typeof DIPLOMATIC_NOTE_KINDS)[number];

export const MAX_STRATEGIC_GOALS_PER_COUNTRY = 6;
export const MAX_DIPLOMATIC_NOTES_IN_INBOX = 12;
export const MAX_DIPLOMATIC_NOTES_IN_OUTBOX = 8;
export const DEFAULT_DIPLOMATIC_NOTE_TTL_TURNS = 24;
export const MAX_DIPLOMATIC_NOTE_TTL_TURNS = 72;
export const MAX_BILATERAL_POSTURES = 16;

export const EMERGING_2027_THEATER_KEYS = [
  "pacific_strait_crisis",
  "russia_ukraine_security",
  "critical_minerals_squeeze",
  "arctic_opening",
  "infrastructure_cyberattack",
  "grid_cascade",
  "election_integrity_crisis",
] as const;

export type Emerging2027TheaterKey = (typeof EMERGING_2027_THEATER_KEYS)[number];

export interface AntagonistStrategicGoal {
  id: string;
  targetCountryId: string;
  kind: StrategicGoalKind;
  priority: number;
  status: StrategicGoalStatus;
  note: string;
  createdTurn: number;
  updatedTurn: number;
}

export interface UpsertStrategicGoalInput {
  targetCountryId: string;
  kind: StrategicGoalKind;
  priority: number;
  status: StrategicGoalStatus;
  note: string;
}

export interface AntagonistDiplomaticNote {
  id: string;
  fromCountryId: string;
  toCountryId: string;
  kind: DiplomaticNoteKind;
  subject: string;
  message: string;
  createdTurn: number;
  expiresTurn: number;
  relatedOrganizationId?: string;
  relatedConflictId?: string;
}

export interface AlignmentDistributionSnapshot {
  entityId: string;
  eraKey: string;
  shares: Record<string, number | undefined>;
  nonAligned: number;
}

export interface BilateralPostureSummary {
  targetCountryId: string;
  stance: "allied" | "cooperative" | "neutral" | "strained" | "adversarial" | "at_war";
  score: number;
  alignmentSimilarity: number | null;
  activeEmbargoDirection: "none" | "outbound" | "inbound" | "mutual";
  activeTariffOutRate: number;
  activeTariffInRate: number;
  conflictRelation: "none" | "same_side" | "opposed";
  orgStatements: Array<"endorse" | "condemn">;
  activeGoalKinds: StrategicGoalKind[];
}

export interface BilateralPostureInputs {
  selfCountryId: string;
  alignments: readonly AlignmentDistributionSnapshot[];
  embargoes: ReadonlyArray<{ sourceCountry: string; targetCountry: string }>;
  tariffs: ReadonlyArray<{
    countryId: string;
    targetOriginCountryId?: string | null;
    rate: number;
  }>;
  conflicts: ReadonlyArray<{
    sideA: readonly string[];
    sideB: readonly string[];
  }>;
  orgStatements: ReadonlyArray<{
    proposingCountryId: string;
    subjectCountryId: string;
    stance: "endorse" | "condemn";
  }>;
  strategicGoals: readonly AntagonistStrategicGoal[];
  recentNotePeers: readonly string[];
  playerCountryIds: readonly string[];
}

export interface PlayerAmbitionSummary {
  countryId: string;
  recentBills: Array<{ id: string; title: string; status: string; category: string | null }>;
  activeWarIds: string[];
  outboundTariffTargets: string[];
  outboundEmbargoTargets: string[];
  pendingOrgProposals: Array<{ id: string; organizationId: string; type: string }>;
}

export interface AiCoordinationSummary {
  inboundNotes: AntagonistDiplomaticNote[];
  outboundNotes: AntagonistDiplomaticNote[];
  partnerTargets: string[];
  rivalTargets: string[];
}

export interface EmergingTheaterBrief {
  defKey: string;
  status: string;
  phaseLevel: number;
  intensity: number;
  tracks: Record<string, number>;
  watchlisted: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, places = 2): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

/** Upserts a goal by `(targetCountryId, kind)` while keeping the list bounded and sorted. */
export function upsertStrategicGoal(
  existing: readonly AntagonistStrategicGoal[],
  input: UpsertStrategicGoalInput,
  currentTurn: number,
  newId: string
): { goals: AntagonistStrategicGoal[]; saved: AntagonistStrategicGoal; replaced: boolean } {
  const targetCountryId = input.targetCountryId.trim().toUpperCase();
  const priority = clamp(Math.round(input.priority), 1, 5);
  const nextList = [...existing];
  const matchIdx = nextList.findIndex(
    (goal) => goal.targetCountryId === targetCountryId && goal.kind === input.kind
  );

  let saved: AntagonistStrategicGoal;
  let replaced = false;
  if (matchIdx >= 0) {
    const prev = nextList[matchIdx];
    saved = {
      ...prev,
      priority,
      status: input.status,
      note: input.note,
      updatedTurn: currentTurn,
    };
    nextList[matchIdx] = saved;
    replaced = true;
  } else {
    saved = {
      id: newId,
      targetCountryId,
      kind: input.kind,
      priority,
      status: input.status,
      note: input.note,
      createdTurn: currentTurn,
      updatedTurn: currentTurn,
    };
    nextList.push(saved);
  }

  nextList.sort((a, b) => {
    const aActive = a.status === "active" ? 1 : 0;
    const bActive = b.status === "active" ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    if (b.priority !== a.priority) return b.priority - a.priority;
    if (b.updatedTurn !== a.updatedTurn) return b.updatedTurn - a.updatedTurn;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const goals = nextList.slice(0, MAX_STRATEGIC_GOALS_PER_COUNTRY);
  return { goals, saved, replaced };
}

/** Computes 0..1 ideological/pole similarity between two alignment distributions. */
export function computeAlignmentSimilarity(
  source: AlignmentDistributionSnapshot | undefined,
  target: AlignmentDistributionSnapshot | undefined
): number | null {
  if (!source || !target || source.eraKey !== target.eraKey) return null;
  const poles = new Set([...Object.keys(source.shares), ...Object.keys(target.shares)]);
  let distance = Math.abs(source.nonAligned - target.nonAligned);
  for (const pole of poles) {
    distance += Math.abs((source.shares[pole] ?? 0) - (target.shares[pole] ?? 0));
  }
  return round(clamp(1 - distance / 200, 0, 1), 3);
}

/** Filters expired notes, orders newest first, and enforces a strict cap. */
export function filterActiveDiplomaticNotes(
  notes: readonly AntagonistDiplomaticNote[] | undefined,
  currentTurn: number,
  maxItems = MAX_DIPLOMATIC_NOTES_IN_INBOX
): AntagonistDiplomaticNote[] {
  if (!notes || notes.length === 0) return [];
  return notes
    .filter((note) => note.expiresTurn >= currentTurn)
    .sort((a, b) => {
      if (b.createdTurn !== a.createdTurn) return b.createdTurn - a.createdTurn;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, maxItems);
}

/** Appends a new note to a bounded inbox/outbox, purging expired entries first. */
export function appendDiplomaticNote(
  existing: readonly AntagonistDiplomaticNote[] | undefined,
  note: AntagonistDiplomaticNote,
  currentTurn: number,
  maxItems: number
): AntagonistDiplomaticNote[] {
  const live = (existing ?? []).filter((item) => item.expiresTurn >= currentTurn);
  return filterActiveDiplomaticNotes([note, ...live], currentTurn, maxItems);
}

function postureStance(
  score: number,
  conflictRelation: BilateralPostureSummary["conflictRelation"]
): BilateralPostureSummary["stance"] {
  if (conflictRelation === "opposed") return "at_war";
  if (score >= 45) return "allied";
  if (score >= 15) return "cooperative";
  if (score <= -45) return "adversarial";
  if (score <= -15) return "strained";
  return "neutral";
}

/**
 * Derives compact bilateral postures from existing game truth without creating
 * a duplicated relations table.
 */
export function deriveBilateralPostures(inputs: BilateralPostureInputs): BilateralPostureSummary[] {
  const self = inputs.selfCountryId;
  const alignmentById = new Map<string, AlignmentDistributionSnapshot>();
  for (const row of inputs.alignments) {
    alignmentById.set(row.entityId, row);
  }
  const selfAlignment = alignmentById.get(self);

  const candidates = new Set<string>();
  const addCandidate = (id: string | null | undefined) => {
    if (typeof id === "string" && id.length > 0 && id !== self) {
      candidates.add(id.toUpperCase());
    }
  };

  for (const embargo of inputs.embargoes) {
    addCandidate(embargo.sourceCountry);
    addCandidate(embargo.targetCountry);
  }
  for (const tariff of inputs.tariffs) {
    addCandidate(tariff.countryId);
    addCandidate(tariff.targetOriginCountryId);
  }
  for (const conflict of inputs.conflicts) {
    const inA = conflict.sideA.includes(self);
    const inB = conflict.sideB.includes(self);
    if (!inA && !inB) continue;
    for (const id of conflict.sideA) addCandidate(id);
    for (const id of conflict.sideB) addCandidate(id);
  }
  for (const stmt of inputs.orgStatements) {
    if (stmt.proposingCountryId === self) addCandidate(stmt.subjectCountryId);
    if (stmt.subjectCountryId === self) addCandidate(stmt.proposingCountryId);
  }
  for (const goal of inputs.strategicGoals) {
    if (goal.status === "active") addCandidate(goal.targetCountryId);
  }
  for (const peer of inputs.recentNotePeers) addCandidate(peer);
  for (const playerId of inputs.playerCountryIds) addCandidate(playerId);

  const summaries: BilateralPostureSummary[] = [];
  for (const target of candidates) {
    const similarity = computeAlignmentSimilarity(selfAlignment, alignmentById.get(target));
    const hasOutEmbargo = inputs.embargoes.some(
      (e) => e.sourceCountry === self && e.targetCountry === target
    );
    const hasInEmbargo = inputs.embargoes.some(
      (e) => e.sourceCountry === target && e.targetCountry === self
    );
    const activeEmbargoDirection: BilateralPostureSummary["activeEmbargoDirection"] =
      hasOutEmbargo && hasInEmbargo
        ? "mutual"
        : hasOutEmbargo
          ? "outbound"
          : hasInEmbargo
            ? "inbound"
            : "none";

    let activeTariffOutRate = 0;
    let activeTariffInRate = 0;
    for (const tariff of inputs.tariffs) {
      if (tariff.countryId === self && tariff.targetOriginCountryId === target) {
        activeTariffOutRate = Math.max(activeTariffOutRate, tariff.rate);
      }
      if (tariff.countryId === target && tariff.targetOriginCountryId === self) {
        activeTariffInRate = Math.max(activeTariffInRate, tariff.rate);
      }
    }

    let conflictRelation: BilateralPostureSummary["conflictRelation"] = "none";
    for (const conflict of inputs.conflicts) {
      const selfA = conflict.sideA.includes(self);
      const selfB = conflict.sideB.includes(self);
      const targetA = conflict.sideA.includes(target);
      const targetB = conflict.sideB.includes(target);
      if ((selfA && targetB) || (selfB && targetA)) {
        conflictRelation = "opposed";
        break;
      }
      if ((selfA && targetA) || (selfB && targetB)) {
        conflictRelation = "same_side";
      }
    }

    const orgStatements: Array<"endorse" | "condemn"> = [];
    for (const stmt of inputs.orgStatements) {
      const relevant =
        (stmt.proposingCountryId === self && stmt.subjectCountryId === target) ||
        (stmt.proposingCountryId === target && stmt.subjectCountryId === self);
      if (relevant) orgStatements.push(stmt.stance);
    }

    const activeGoalKinds = inputs.strategicGoals
      .filter((goal) => goal.status === "active" && goal.targetCountryId === target)
      .map((goal) => goal.kind);

    let score = similarity === null ? 0 : (similarity - 0.5) * 60;
    if (conflictRelation === "same_side") score += 40;
    if (conflictRelation === "opposed") score -= 70;
    if (activeEmbargoDirection === "mutual") score -= 45;
    else if (activeEmbargoDirection !== "none") score -= 28;
    if (activeTariffOutRate > 0) score -= Math.min(20, activeTariffOutRate * 0.5);
    if (activeTariffInRate > 0) score -= Math.min(20, activeTariffInRate * 0.5);
    for (const stance of orgStatements) {
      score += stance === "endorse" ? 12 : -18;
    }
    const clampedScore = Math.round(clamp(score, -100, 100));

    summaries.push({
      targetCountryId: target,
      stance: postureStance(clampedScore, conflictRelation),
      score: clampedScore,
      alignmentSimilarity: similarity,
      activeEmbargoDirection,
      activeTariffOutRate,
      activeTariffInRate,
      conflictRelation,
      orgStatements,
      activeGoalKinds,
    });
  }

  summaries.sort((a, b) => {
    const absDiff = Math.abs(b.score) - Math.abs(a.score);
    if (absDiff !== 0) return absDiff;
    return a.targetCountryId < b.targetCountryId
      ? -1
      : a.targetCountryId > b.targetCountryId
        ? 1
        : 0;
  });

  return summaries.slice(0, MAX_BILATERAL_POSTURES);
}

/** Groups active player-led country signals so Evil Keir can counter player ambitions. */
export function summarizePlayerAmbitions(inputs: {
  selfCountryId: string;
  playerCountryIds: readonly string[];
  bills: ReadonlyArray<{
    id: string;
    countryId: string;
    title: string;
    status: string;
    category: string | null;
  }>;
  conflicts: ReadonlyArray<{ id: string; sideA: readonly string[]; sideB: readonly string[] }>;
  tariffs: ReadonlyArray<{
    countryId: string;
    targetOriginCountryId?: string | null;
    rate: number;
  }>;
  embargoes: ReadonlyArray<{ sourceCountry: string; targetCountry: string }>;
  pendingOrgProposals: ReadonlyArray<{
    id: string;
    organizationId: string;
    proposingCountryId: string;
    type: string;
  }>;
}): PlayerAmbitionSummary[] {
  const uniquePlayers = [...new Set(inputs.playerCountryIds)]
    .filter((id) => id !== inputs.selfCountryId)
    .sort();
  return uniquePlayers.map((countryId) => ({
    countryId,
    recentBills: inputs.bills
      .filter((bill) => bill.countryId === countryId)
      .slice(0, 5)
      .map(({ id, title, status, category }) => ({ id, title, status, category })),
    activeWarIds: inputs.conflicts
      .filter((c) => c.sideA.includes(countryId) || c.sideB.includes(countryId))
      .map((c) => c.id),
    outboundTariffTargets: [
      ...new Set(
        inputs.tariffs
          .filter((t) => t.countryId === countryId && t.rate > 0 && t.targetOriginCountryId)
          .map((t) => t.targetOriginCountryId as string)
      ),
    ].sort(),
    outboundEmbargoTargets: [
      ...new Set(
        inputs.embargoes.filter((e) => e.sourceCountry === countryId).map((e) => e.targetCountry)
      ),
    ].sort(),
    pendingOrgProposals: inputs.pendingOrgProposals
      .filter((p) => p.proposingCountryId === countryId)
      .slice(0, 4)
      .map(({ id, organizationId, type }) => ({ id, organizationId, type })),
  }));
}

/** Builds a compact AI-to-AI coordination summary from notes and strategic goals. */
export function buildAiCoordinationSummary(inputs: {
  inboundNotes: readonly AntagonistDiplomaticNote[];
  outboundNotes: readonly AntagonistDiplomaticNote[];
  strategicGoals: readonly AntagonistStrategicGoal[];
  currentTurn: number;
}): AiCoordinationSummary {
  const partnerTargets = new Set<string>();
  const rivalTargets = new Set<string>();
  for (const goal of inputs.strategicGoals) {
    if (goal.status !== "active") continue;
    if (
      goal.kind === "build_coalition" ||
      goal.kind === "coordinate_partner" ||
      goal.kind === "ease_sanctions"
    ) {
      partnerTargets.add(goal.targetCountryId);
    } else if (goal.kind === "counter_ambition" || goal.kind === "deter") {
      rivalTargets.add(goal.targetCountryId);
    }
  }
  return {
    inboundNotes: filterActiveDiplomaticNotes(
      inputs.inboundNotes,
      inputs.currentTurn,
      MAX_DIPLOMATIC_NOTES_IN_INBOX
    ),
    outboundNotes: filterActiveDiplomaticNotes(
      inputs.outboundNotes,
      inputs.currentTurn,
      MAX_DIPLOMATIC_NOTES_IN_OUTBOX
    ),
    partnerTargets: [...partnerTargets].sort(),
    rivalTargets: [...rivalTargets].sort(),
  };
}

/** Builds compact emerging 2027 theater briefs for both active and watchlisted families. */
export function summarizeEmergingTheaters(
  rows: ReadonlyArray<{
    defKey: string;
    status?: string;
    phaseLevel: number;
    intensity: number;
    tracks?: Record<string, number>;
  }>
): EmergingTheaterBrief[] {
  const watchlist = new Set<string>(EMERGING_2027_THEATER_KEYS);
  const byKey = new Map(rows.map((row) => [row.defKey, row]));
  const result: EmergingTheaterBrief[] = [];

  for (const defKey of EMERGING_2027_THEATER_KEYS) {
    const row = byKey.get(defKey);
    if (!row) {
      result.push({
        defKey,
        status: "dormant",
        phaseLevel: 0,
        intensity: 0,
        tracks: {},
        watchlisted: true,
      });
      continue;
    }
    const tracks: Record<string, number> = {};
    for (const [k, v] of Object.entries(row.tracks ?? {})) {
      if (typeof v === "number" && Number.isFinite(v) && !k.startsWith("member:")) {
        tracks[k] = v;
      }
    }
    result.push({
      defKey,
      status: row.status ?? "active",
      phaseLevel: row.phaseLevel,
      intensity: row.intensity,
      tracks,
      watchlisted: watchlist.has(defKey),
    });
  }
  return result;
}
