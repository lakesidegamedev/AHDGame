/**
 * The National Question: one long-running dilemma per country, held as a
 * position between two sides. Effects grow away from the center, staying at an
 * end opens a national crisis, and failing that crisis brings the government
 * down. Pure: callers supply the turn and what happened in the country.
 */

export const QUESTION_LIMIT = 100;
/** The most the position can move in one turn, however much happened. */
export const QUESTION_MAX_STEP = 2;
const LEANING_FROM = 20;
const COMMITTED_FROM = 50;
export const EXTREME_FROM = 80;
/** Turns in a row at one end before a national crisis opens. */
export const TURNS_BEFORE_CRISIS = 24;
/** Turns the government has to answer. Silence counts as failure. */
export const CRISIS_RESPONSE_TURNS = 48;
/** Turns before another crisis can open. */
export const CRISIS_COOLDOWN_TURNS = 96;

export type QuestionSide = "left" | "right";
export type QuestionZone = "balanced" | "leaning" | "committed" | "extreme";
/** Settling keeps the course for good; stepping back returns to the center. */
export type CrisisAnswer = "settled" | "stepped_back" | "failed";

export interface QuestionState {
  /** From -100 (all the way left) to 100 (all the way right). */
  position: number;
  /** Turns in a row spent at the current end. */
  turnsAtEnd: number;
  crisis: { side: QuestionSide; openedTurn: number } | null;
  quietUntilTurn: number;
}

export type QuestionEvent =
  | { kind: "crisis_opened"; side: QuestionSide }
  | { kind: "crisis_settled"; side: QuestionSide }
  | { kind: "crisis_defused"; side: QuestionSide }
  | { kind: "government_falls"; side: QuestionSide };

export function questionSide(position: number): QuestionSide | null {
  return position < 0 ? "left" : position > 0 ? "right" : null;
}

export function questionZone(position: number): QuestionZone {
  const distance = Math.abs(position);
  if (distance >= EXTREME_FROM) return "extreme";
  if (distance >= COMMITTED_FROM) return "committed";
  return distance >= LEANING_FROM ? "leaning" : "balanced";
}

/** Share of a side's full effects felt in each zone. */
export const ZONE_STRENGTH: Readonly<Record<QuestionZone, number>> = {
  balanced: 0,
  leaning: 0.35,
  committed: 0.7,
  extreme: 1,
};

const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

/** Where the position comes to rest once a crisis has ended. */
function afterCrisis(side: QuestionSide, answer: CrisisAnswer, turn: number): QuestionState {
  const distance = answer === "settled" ? COMMITTED_FROM : answer === "failed" ? LEANING_FROM : 0;
  return {
    position: distance === 0 ? 0 : side === "left" ? -distance : distance,
    turnsAtEnd: 0,
    crisis: null,
    quietUntilTurn: turn + CRISIS_COOLDOWN_TURNS,
  };
}

const EVENT_OF = {
  settled: "crisis_settled",
  stepped_back: "crisis_defused",
  failed: "government_falls",
} as const satisfies Record<CrisisAnswer, QuestionEvent["kind"]>;

/** One turn of the question. `pull` is the sum of everything that moved it. */
export function advanceQuestion(
  state: QuestionState,
  input: { turn: number; pull: number; answer?: CrisisAnswer }
): { state: QuestionState; event: QuestionEvent | null } {
  const { turn, answer } = input;
  if (state.crisis) {
    const { side, openedTurn } = state.crisis;
    const result = answer ?? (turn - openedTurn >= CRISIS_RESPONSE_TURNS ? "failed" : null);
    if (!result) return { state, event: null };
    return {
      state: afterCrisis(side, result, turn),
      event: { kind: EVENT_OF[result], side },
    };
  }
  const pull = Number.isFinite(input.pull) ? input.pull : 0;
  const position = clamp(state.position + clamp(pull, QUESTION_MAX_STEP), QUESTION_LIMIT);
  const side = questionSide(position);
  const atEnd = questionZone(position) === "extreme";
  const stayed = atEnd && side === questionSide(state.position);
  const turnsAtEnd = atEnd ? (stayed ? state.turnsAtEnd : 0) + 1 : 0;
  if (side && turnsAtEnd >= TURNS_BEFORE_CRISIS && turn >= state.quietUntilTurn) {
    return {
      state: { ...state, position, turnsAtEnd, crisis: { side, openedTurn: turn } },
      event: { kind: "crisis_opened", side },
    };
  }
  return { state: { ...state, position, turnsAtEnd }, event: null };
}
