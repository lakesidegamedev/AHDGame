import { describe, expect, it } from "vitest";
import {
  CRISIS_COOLDOWN_TURNS,
  CRISIS_RESPONSE_TURNS,
  QUESTION_MAX_STEP,
  TURNS_BEFORE_CRISIS,
  advanceQuestion,
  questionZone,
  type QuestionState,
} from "./ladder";
import {
  NATIONAL_QUESTIONS_1953,
  openingQuestion,
  questionEffects,
  traitsAfterSettlement,
} from "./questions1953";

const at = (position: number, over: Partial<QuestionState> = {}): QuestionState => ({
  position,
  turnsAtEnd: 0,
  crisis: null,
  quietUntilTurn: 0,
  ...over,
});
const inCrisis = at(90, { crisis: { side: "right", openedTurn: 100 } });

describe("the question's ladder", () => {
  it("moves by a bounded step, whatever happened that turn", () => {
    expect(advanceQuestion(at(0), { turn: 1, pull: 50 }).state.position).toBe(QUESTION_MAX_STEP);
    expect(advanceQuestion(at(100), { turn: 1, pull: 50 }).state.position).toBe(100);
  });

  it("opens a crisis only after a long stay at one end", () => {
    let state = at(90);
    for (let turn = 1; turn < TURNS_BEFORE_CRISIS; turn++) {
      const next = advanceQuestion(state, { turn, pull: 0 });
      expect(next.event).toBeNull();
      state = next.state;
    }
    expect(advanceQuestion(state, { turn: TURNS_BEFORE_CRISIS, pull: 0 }).event).toEqual({
      kind: "crisis_opened",
      side: "right",
    });
  });

  it("starts the count again after stepping back from the end", () => {
    const stepped = advanceQuestion(at(80, { turnsAtEnd: 20 }), { turn: 1, pull: -2 });
    expect(stepped.state.turnsAtEnd).toBe(0);
  });

  it("settles a crisis that is answered, and leaves time before the next", () => {
    const { state, event } = advanceQuestion(inCrisis, { turn: 110, pull: 0, answer: "settled" });
    expect(event).toEqual({ kind: "crisis_settled", side: "right" });
    expect(questionZone(state.position)).toBe("committed");
    expect(state.quietUntilTurn).toBe(110 + CRISIS_COOLDOWN_TURNS);
  });

  it("brings the government down only when the crisis is failed or ignored", () => {
    const deadline = 100 + CRISIS_RESPONSE_TURNS;
    expect(advanceQuestion(inCrisis, { turn: deadline - 1, pull: 0 }).event).toBeNull();
    const fall = { kind: "government_falls", side: "right" };
    expect(advanceQuestion(inCrisis, { turn: deadline, pull: 0 }).event).toEqual(fall);
    expect(advanceQuestion(inCrisis, { turn: 101, pull: 0, answer: "failed" }).event).toEqual(fall);
  });
});

describe.each(Object.entries(NATIONAL_QUESTIONS_1953))("the question of %s", (_id, def) => {
  const traitIds = def.traits.map((trait) => trait.id);

  it("gives both sides a case, a benefit and a cost", () => {
    for (const side of [def.left, def.right]) {
      expect(side.argument.length).toBeGreaterThan(0);
      const values = Object.values(side.effects);
      expect(values.some((value) => value > 0)).toBe(true);
      expect(values.some((value) => value < 0)).toBe(true);
    }
    expect(def.basis.length).toBeGreaterThan(0);
  });

  it("only refers to traits it defines, and says how each one changes", () => {
    expect(new Set(traitIds).size).toBe(traitIds.length);
    for (const id of [...def.startingTraits, def.left.settlesInto, def.right.settlesInto])
      expect(traitIds).toContain(id);
    for (const trait of def.traits) expect(trait.changedBy.length).toBeGreaterThan(0);
  });

  it("has events of its own that can pull either way", () => {
    expect(def.events.length).toBeGreaterThanOrEqual(2);
    for (const event of def.events)
      expect(event.choices.map((choice) => choice.toward).sort()).toEqual(["left", "right"]);
  });

  it("opens short of the extremes, with no effect at the center", () => {
    expect(questionZone(openingQuestion(def).position)).not.toBe("extreme");
    expect(questionEffects(def, 0)).toEqual({});
    expect(questionEffects(def, -100)).toEqual(def.left.effects);
  });

  it("replaces one settlement with the other", () => {
    const left = traitsAfterSettlement(def, def.startingTraits, "left");
    const right = traitsAfterSettlement(def, left, "right");
    expect(right).toContain(def.right.settlesInto);
    expect(right).not.toContain(def.left.settlesInto);
  });
});
