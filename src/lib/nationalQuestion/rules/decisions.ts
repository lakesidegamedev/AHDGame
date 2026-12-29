/** The country's events and crises: when they come, and what each answer does. */
import type {
  NationalEffects,
  NationalQuestionState,
  QuestionChapterDef,
  QuestionEventDef,
} from "./chapters";
import { settleChapter } from "./chapters";
import {
  QUESTION_LIMIT,
  advanceQuestion,
  questionSide,
  type CrisisAnswer,
  type QuestionEvent,
  type QuestionSide,
} from "./ladder";

const EVENT_MOVE = 4;
const TURNS_BETWEEN_EVENTS = 30;
/** Turns a government has to choose before the event settles itself. */
export const EVENT_RESPONSE_TURNS = 24;
/** Approval a government needs to make one side permanent. */
export const SETTLE_APPROVAL = 40;
const STEP_BACK_COST: NationalEffects = { approval: -5 };
/** Turns an AI-led government thinks before it answers. */
const AI_EVENT_TURNS = 4;
const AI_CRISIS_TURNS = 8;
/** An AI-led government this unpopular cannot answer a crisis at all. */
const AI_COLLAPSE_APPROVAL = 25;

export function openEventIn(
  chapter: QuestionChapterDef,
  state: NationalQuestionState
): QuestionEventDef | null {
  return chapter.events.find((event) => event.id === state.event?.id) ?? null;
}

/** Opens the chapter's next event in turn, once its time has come. */
export function openNextEvent(
  chapter: QuestionChapterDef,
  state: NationalQuestionState,
  turn: number
): NationalQuestionState {
  if (state.event || state.crisis || turn < state.nextEventTurn) return state;
  const last = chapter.events.findIndex((event) => event.id === state.lastEventId);
  const next = chapter.events[(last + 1) % chapter.events.length];
  return next ? { ...state, event: { id: next.id, openedTurn: turn } } : state;
}

export function answerEvent(
  chapter: QuestionChapterDef,
  state: NationalQuestionState,
  side: QuestionSide,
  turn: number
): { state: NationalQuestionState; effects: NationalEffects } {
  const event = openEventIn(chapter, state);
  const moved = state.position + (side === "left" ? -EVENT_MOVE : EVENT_MOVE);
  return {
    state: {
      ...state,
      position: Math.max(-QUESTION_LIMIT, Math.min(QUESTION_LIMIT, moved)),
      event: null,
      lastEventId: state.event?.id ?? state.lastEventId,
      nextEventTurn: turn + TURNS_BETWEEN_EVENTS,
    },
    effects: event?.[side].effects ?? {},
  };
}

export function answerCrisis(
  chapter: QuestionChapterDef,
  state: NationalQuestionState,
  answer: CrisisAnswer,
  turn: number
): { state: NationalQuestionState; effects: NationalEffects; event: QuestionEvent | null } {
  const side = state.crisis?.side;
  const result = advanceQuestion(state, { turn, pull: 0, answer });
  const next = { ...state, ...result.state };
  return {
    state: side && answer === "settled" ? settleChapter(chapter, next, side) : next,
    effects: answer === "stepped_back" ? STEP_BACK_COST : {},
    event: result.event,
  };
}

/**
 * The choice made when no player makes one. An AI-led government steers back
 * toward the center; an unanswered event goes the way the country already leans.
 */
export function automaticEventSide(
  state: NationalQuestionState,
  turn: number,
  aiLed: boolean
): QuestionSide | null {
  if (!state.event) return null;
  const waited = turn - state.event.openedTurn;
  const leaning = questionSide(state.position) ?? "left";
  if (aiLed && waited >= AI_EVENT_TURNS) return leaning === "left" ? "right" : "left";
  return waited >= EVENT_RESPONSE_TURNS ? leaning : null;
}

export function automaticCrisisAnswer(
  state: NationalQuestionState,
  turn: number,
  government: { aiLed: boolean; approval: number }
): CrisisAnswer | null {
  if (!state.crisis || !government.aiLed) return null;
  if (turn - state.crisis.openedTurn < AI_CRISIS_TURNS) return null;
  if (government.approval >= SETTLE_APPROVAL) return "settled";
  return government.approval >= AI_COLLAPSE_APPROVAL ? "stepped_back" : null;
}
