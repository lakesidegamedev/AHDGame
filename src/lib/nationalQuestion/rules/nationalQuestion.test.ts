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
import { NATIONAL_QUESTIONS } from "./catalog";
import {
  chapterFor,
  heldTraits,
  keepUpWithTheTimes,
  openChapter,
  questionEffects,
  settleChapter,
  type NationalQuestionState,
  type QuestionChapterDef,
} from "./chapters";
import { ITALY_CHAPTERS } from "./countries/italy";
import { POLAND_CHAPTERS } from "./countries/poland";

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

const elected = (year: number) => ({ year, onePartyState: false });
const begin = (chapters: readonly QuestionChapterDef[], year: number): NationalQuestionState => {
  const state = keepUpWithTheTimes(chapters, null, elected(year));
  if (!state) throw new Error(`no chapter for ${year}`);
  return state;
};

describe("chapters through the eras", () => {
  it("changes the question when its years have passed", () => {
    const early = begin(ITALY_CHAPTERS, 1953);
    expect(early.chapterId).toBe("it_center");
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, early, elected(1957))).toBe(early);
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, early, elected(1958))?.chapterId).toBe("it_opening");
  });

  it("finishes an open crisis before moving on", () => {
    const early = begin(ITALY_CHAPTERS, 1953);
    const busy = { ...early, crisis: { side: "left" as const, openedTurn: 5 } };
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, busy, elected(1970))).toBe(busy);
  });

  it("lets a settlement shape the next chapter and then fade", () => {
    const [center, opening, strain] = ITALY_CHAPTERS;
    const settled = settleChapter(center, openChapter(center, null), "left");
    const next = openChapter(opening, settled);
    expect(next.position).toBeLessThan(openChapter(opening, null).position);
    const names = (state: NationalQuestionState) =>
      heldTraits(ITALY_CHAPTERS, state).map((trait) => trait.id);
    expect(names(next)).toContain("it_reform_center");
    expect(names(next)).not.toContain("it_divided_south");
    expect(names(openChapter(strain, next))).not.toContain("it_reform_center");
  });

  it("replaces one settlement of a chapter with the other", () => {
    const [center] = ITALY_CHAPTERS;
    const left = settleChapter(center, openChapter(center, null), "left");
    const right = settleChapter(center, left, "right");
    expect(right.settlements).toEqual([{ traitId: "it_order_center", chapterId: "it_center" }]);
  });

  it("follows the country's actual government, not the real calendar", () => {
    expect(chapterFor(POLAND_CHAPTERS, 1995, true)?.id).toBe("pl_party_union");
    expect(chapterFor(POLAND_CHAPTERS, 1960, false)?.id).toBe("pl_market_road");
  });
});

describe.each(Object.entries(NATIONAL_QUESTIONS))("the chapters of %s", (_id, chapters) => {
  const settlements = (chapter: QuestionChapterDef) => [
    chapter.left.settlesInto,
    chapter.right.settlesInto,
  ];

  it("has a chapter for every year under any government", () => {
    for (const onePartyState of [true, false])
      for (let year = 1950; year <= 2099; year++)
        expect(chapterFor(chapters, year, onePartyState)).not.toBeNull();
  });

  it("never reuses a chapter, trait or event", () => {
    const ids = chapters.flatMap((chapter) => [
      chapter.id,
      ...[...settlements(chapter), ...chapter.conditions, ...chapter.events].map(({ id }) => id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only inherits from settlements that exist", () => {
    const known = chapters.flatMap(settlements).map((trait) => trait.id);
    for (const chapter of chapters)
      for (const id of Object.keys(chapter.legacy ?? {})) expect(known).toContain(id);
  });

  it.each(chapters.map((chapter) => [chapter.id, chapter] as const))(
    "%s is balanced and complete",
    (_chapterId, chapter) => {
      for (const side of [chapter.left, chapter.right]) {
        const values = Object.values(side.effects);
        expect(values.some((value) => value > 0)).toBe(true);
        expect(values.some((value) => value < 0)).toBe(true);
      }
      expect(chapter.basis.length).toBeGreaterThan(0);
      expect(chapter.conditions.length).toBeGreaterThanOrEqual(2);
      expect(chapter.events.length).toBeGreaterThanOrEqual(2);
      for (const event of chapter.events)
        expect(event.choices.map((choice) => choice.toward).sort()).toEqual(["left", "right"]);
      expect(questionZone(openChapter(chapter, null).position)).not.toBe("extreme");
      expect(questionEffects(chapter, 0)).toEqual({});
      expect(questionEffects(chapter, -100)).toEqual(chapter.left.effects);
    }
  );
});
