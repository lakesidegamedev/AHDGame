import { z } from "zod";

/** Default cadence for bulk background-nation AI policy reviews (12 turns = 12 hours). */
export const BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS = 12;

/** Default cap on how many background nations are packed into one LLM batch call. */
export const BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES = 16;

export const TRADE_EXPOSURE_MIN = 0.05;
export const TRADE_EXPOSURE_MAX = 0.95;
export const STABILITY_MIN = 0.2;
export const STABILITY_MAX = 0.98;
export const ALIGNMENT_TILT_MIN = -0.05;
export const ALIGNMENT_TILT_MAX = 0.05;
export const STABILITY_DELTA_MIN = -0.02;
export const STABILITY_DELTA_MAX = 0.02;

const TRADE_STANCE_EXPOSURE_STEP = {
  open: 0.02,
  balanced: 0,
  protectionist: -0.02,
} as const;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Replace em dashes, en dashes, and similar long dashes with ASCII hyphens. */
export function stripForbiddenDashes(text: string): string {
  return text
    .replaceAll(" \u2014 ", " - ")
    .replaceAll("\u2014", " - ")
    .replaceAll(" \u2015 ", " - ")
    .replaceAll("\u2015", " - ")
    .replaceAll(" \u2013 ", " - ")
    .replaceAll("\u2013", "-")
    .replaceAll("\u2012", "-")
    .replaceAll("\r", " ")
    .replaceAll("\n", " ")
    .replaceAll("\t", " ")
    .split(" ")
    .filter(Boolean)
    .join(" ")
    .trim();
}

export const backgroundBatchDecisionSchema = z.object({
  entityId: z
    .string()
    .trim()
    .min(1)
    .max(16)
    .transform((value) => value.toUpperCase()),
  tradeStance: z.enum(["open", "balanced", "protectionist"]),
  fiscalStance: z.enum(["expansionary", "neutral", "austerity"]),
  alignmentTilt: z.number().finite().min(ALIGNMENT_TILT_MIN).max(ALIGNMENT_TILT_MAX),
  stabilityDelta: z.number().finite().min(STABILITY_DELTA_MIN).max(STABILITY_DELTA_MAX),
  diplomaticHeadline: z
    .string()
    .trim()
    .min(1)
    .max(140)
    .transform((value) => stripForbiddenDashes(value).slice(0, 140)),
  rationale: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .transform((value) => stripForbiddenDashes(value).slice(0, 240)),
});

export type BackgroundBatchDecision = z.infer<typeof backgroundBatchDecisionSchema>;

export const backgroundBatchPayloadSchema = z.object({
  decisions: z.array(backgroundBatchDecisionSchema).min(1).max(32),
});

export type BackgroundBatchPayload = z.infer<typeof backgroundBatchPayloadSchema>;

export interface BackgroundBatchCurrentState {
  tradeExposure: number;
  stability: number;
}

export interface ClampedBackgroundBatchDecision {
  entityId: string;
  tradeStance: BackgroundBatchDecision["tradeStance"];
  fiscalStance: BackgroundBatchDecision["fiscalStance"];
  tradeExposure: number;
  stability: number;
  alignmentTilt: number;
  headline: string;
  rationale: string;
}

/** Pure guardrail clamping a single batch AI decision against current macro bounds. */
export function clampBackgroundBatchDecision(
  decision: BackgroundBatchDecision,
  current: BackgroundBatchCurrentState
): ClampedBackgroundBatchDecision {
  const safeTradeExposure = Number.isFinite(current.tradeExposure) ? current.tradeExposure : 0.4;
  const safeStability = Number.isFinite(current.stability) ? current.stability : 0.65;

  const tradeStep = TRADE_STANCE_EXPOSURE_STEP[decision.tradeStance];
  const tradeExposure = round4(
    clamp(safeTradeExposure + tradeStep, TRADE_EXPOSURE_MIN, TRADE_EXPOSURE_MAX)
  );
  const stabilityDelta = clamp(decision.stabilityDelta, STABILITY_DELTA_MIN, STABILITY_DELTA_MAX);
  const stability = round4(clamp(safeStability + stabilityDelta, STABILITY_MIN, STABILITY_MAX));
  const alignmentTilt = round4(
    clamp(decision.alignmentTilt, ALIGNMENT_TILT_MIN, ALIGNMENT_TILT_MAX)
  );

  return {
    entityId: decision.entityId.toUpperCase(),
    tradeStance: decision.tradeStance,
    fiscalStance: decision.fiscalStance,
    tradeExposure,
    stability,
    alignmentTilt,
    headline: stripForbiddenDashes(decision.diplomaticHeadline).slice(0, 140),
    rationale: stripForbiddenDashes(decision.rationale).slice(0, 240),
  };
}

export interface BackgroundBatchBrief {
  entityId: string;
  displayName: string;
  economicSystem: "market" | "planned";
  population: number;
  fiscalCapacity: number;
  stability: number;
  tradeExposure: number;
  lastBackgroundBatchTurn: number | null;
  growthPct?: number | null;
  inflationPct?: number | null;
  currentHeadline?: string | null;
}

/**
 * Pack 12-16 background nations into ONE compact prompt asking for strict JSON
 * matching `backgroundBatchPayloadSchema`.
 */
export function buildBackgroundBatchPrompt(briefs: readonly BackgroundBatchBrief[]): string {
  const compactRows = briefs.map((b) => ({
    id: b.entityId,
    name: b.displayName,
    sys: b.economicSystem,
    pop: Math.round(b.population),
    fisc: round4(b.fiscalCapacity),
    stab: round4(b.stability),
    trade: round4(b.tradeExposure),
    lastTurn: b.lastBackgroundBatchTurn,
    ...(typeof b.growthPct === "number" ? { g: round4(b.growthPct) } : {}),
    ...(typeof b.inflationPct === "number" ? { inf: round4(b.inflationPct) } : {}),
    ...(b.currentHeadline ? { prev: stripForbiddenDashes(b.currentHeadline).slice(0, 90) } : {}),
  }));

  return [
    "Review these sovereign background nations and return ONLY valid JSON with shape:",
    '{"decisions":[{"entityId":"CODE","tradeStance":"open|balanced|protectionist","fiscalStance":"expansionary|neutral|austerity","alignmentTilt":-0.05..0.05,"stabilityDelta":-0.02..0.02,"diplomaticHeadline":"<=140 chars plain ASCII","rationale":"<=240 chars plain ASCII"}]}',
    "Rules:",
    "- Emit exactly one decision per listed entityId.",
    "- Keep moves gradual and grounded in each country's stability, trade exposure, and fiscal capacity.",
    "- Do NOT use em dashes or en dashes; use plain ASCII hyphens only.",
    "- Negative alignmentTilt leans West/market-aligned; positive leans East/state-aligned; 0 stays neutral.",
    `Nations (${compactRows.length}):`,
    JSON.stringify(compactRows),
  ].join("\n");
}

/** True when enough turns have elapsed since the last background batch pass. */
export function isBackgroundBatchDue(
  currentTurn: number,
  lastBatchTurn: number | null | undefined,
  cadenceTurns = BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS
): boolean {
  if (!Number.isFinite(currentTurn)) return false;
  const safeCadence = Math.max(1, Math.round(cadenceTurns));
  if (lastBatchTurn === null || lastBatchTurn === undefined || !Number.isFinite(lastBatchTurn)) {
    return true;
  }
  return currentTurn - lastBatchTurn >= safeCadence;
}
