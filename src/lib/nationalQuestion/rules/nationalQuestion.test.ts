import { describe, expect, it } from "vitest";
import { resolveCabinetRoster } from "@/lib/cabinet/rosterEra";
import { getAllCabinetMechanics } from "@/lib/constants/cabinetMechanics";
import { getCabinetPositions } from "@/lib/constants/cabinetPositions";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { getBasePolicies } from "@/lib/seeds/reference/basePolicies";
import { legislationTypes } from "@/lib/seeds/reference/legislationTypes";
import { NATIONAL_QUESTIONS } from "./catalog";
import {
  chapterFor,
  chapterVerdict,
  heldTraits,
  keepUpWithTheTimes,
  openChapter,
  openingAfter,
  questionEffects,
  settleChapter,
  type NationalQuestionState,
  type QuestionChapterDef,
} from "./chapters";
import { ITALY_CHAPTERS } from "@/lib/countries/it/nationalQuestion";
import { POLAND_CHAPTERS } from "@/lib/countries/pl/nationalQuestion";
import {
  EVENT_RESPONSE_TURNS,
  answerCrisis,
  answerEvent,
  automaticCrisisAnswer,
  automaticEventSide,
  openNextEvent,
} from "./decisions";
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
  netPull,
  questionMovers,
  standingEffects,
  turnsToCrisis,
  type CountryReading,
} from "./movers";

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

  it("returns to the center when the government steps back", () => {
    const { state, event } = advanceQuestion(inCrisis, {
      turn: 110,
      pull: 0,
      answer: "stepped_back",
    });
    expect(event).toEqual({ kind: "crisis_defused", side: "right" });
    expect(state.position).toBe(0);
  });

  it("brings the government down only when the crisis is failed or ignored", () => {
    const deadline = 100 + CRISIS_RESPONSE_TURNS;
    expect(advanceQuestion(inCrisis, { turn: deadline - 1, pull: 0 }).event).toBeNull();
    const fall = { kind: "government_falls", side: "right" };
    expect(advanceQuestion(inCrisis, { turn: deadline, pull: 0 }).event).toEqual(fall);
    expect(advanceQuestion(inCrisis, { turn: 101, pull: 0, answer: "failed" }).event).toEqual(fall);
  });
});

const elected = (year: number, turn = 1) => ({ year, onePartyState: false, turn });
const begin = (chapters: readonly QuestionChapterDef[], year: number): NationalQuestionState => {
  const state = keepUpWithTheTimes(chapters, null, elected(year));
  if (!state) throw new Error(`no chapter for ${year}`);
  return state;
};
const [firstItalian, secondItalian, thirdItalian] = ITALY_CHAPTERS;
const italy = (over: Partial<NationalQuestionState> = {}): NationalQuestionState => ({
  ...openChapter(ITALY_CHAPTERS, firstItalian, null, { turn: 1, year: 1953 }),
  ...over,
});

describe("chapters through the eras", () => {
  it("changes the question when its years have passed", () => {
    const early = begin(ITALY_CHAPTERS, 1953);
    expect(early.chapterId).toBe(firstItalian.id);
    const lastYear = secondItalian.fromYear - 1;
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, early, elected(lastYear))).toBe(early);
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, early, elected(lastYear + 1))?.chapterId).toBe(
      secondItalian.id
    );
  });

  it("finishes an open crisis before moving on", () => {
    const busy = italy({ crisis: { side: "left", openedTurn: 5 } });
    expect(keepUpWithTheTimes(ITALY_CHAPTERS, busy, elected(1990))).toBe(busy);
  });

  it("carries a settlement through the next chapter and then lets it fade", () => {
    const traitId = firstItalian.left.settlesInto.id;
    const names = (state: NationalQuestionState) =>
      heldTraits(ITALY_CHAPTERS, state).map((trait) => trait.id);
    const next = openChapter(
      ITALY_CHAPTERS,
      secondItalian,
      settleChapter(firstItalian, italy(), "left"),
      {
        turn: 2,
        year: 1964,
      }
    );
    expect(names(next)).toContain(traitId);
    expect(names(next)).not.toContain(firstItalian.conditions[0]!.id);
    expect(
      names(openChapter(ITALY_CHAPTERS, thirdItalian, next, { turn: 3, year: 1979 }))
    ).not.toContain(traitId);
  });

  it("replaces one settlement of a chapter with the other", () => {
    const left = settleChapter(firstItalian, italy(), "left");
    const right = settleChapter(firstItalian, left, "right");
    expect(right.settlements).toEqual([
      { traitId: firstItalian.right.settlesInto.id, chapterId: firstItalian.id },
    ]);
  });

  const after = (over: Partial<NationalQuestionState>) =>
    openChapter(ITALY_CHAPTERS, secondItalian, italy(over), { turn: 2, year: 1964 });
  const popular = { approvalTotal: 600, approvalTurns: 10 };
  const disliked = { approvalTotal: 200, approvalTurns: 10 };

  it("asks the next question according to the side taken and how it went", () => {
    const { left, right } = secondItalian.after!;
    expect(openingAfter(secondItalian, after({ position: -60, ...popular }).history)).toBe(
      left.good
    );
    expect(openingAfter(secondItalian, after({ position: -60, ...disliked }).history)).toBe(
      left.bad
    );
    const angry = after({ position: 60, ...disliked });
    expect(openingAfter(secondItalian, angry.history)).toBe(right.bad);
    expect(angry.position).toBe(right.bad.opening);
    expect(heldTraits(ITALY_CHAPTERS, angry)).toContain(right.bad.leaves);
  });

  it("keeps the plain question after a mixed result or no clear side", () => {
    const mixed = after({ position: -60, approvalTotal: 420, approvalTurns: 10 });
    expect(openingAfter(secondItalian, mixed.history)).toBeNull();
    expect(openingAfter(secondItalian, after({ position: 5, ...popular }).history)).toBeNull();
    expect(mixed.position).toBe(secondItalian.opening);
  });

  it("ends badly when the government fell, unless a side was settled afterwards", () => {
    const fallen = italy({ fell: true, ...popular });
    expect(chapterVerdict(fallen)).toBe("bad");
    expect(chapterVerdict(settleChapter(firstItalian, fallen, "left"))).toBe("good");
  });

  it("records every finished chapter with the side it was settled on", () => {
    const settled = settleChapter(firstItalian, italy({ position: 30, ...popular }), "left");
    const second = openChapter(ITALY_CHAPTERS, secondItalian, settled, { turn: 2, year: 1964 });
    const third = openChapter(ITALY_CHAPTERS, thirdItalian, second, { turn: 3, year: 1979 });
    expect(third.history).toEqual([
      expect.objectContaining({ chapterId: firstItalian.id, side: "left", settled: true }),
      expect.objectContaining({ chapterId: secondItalian.id, fromYear: 1964, toYear: 1979 }),
    ]);
  });

  it("follows the country's actual government, not the real calendar", () => {
    expect(chapterFor(POLAND_CHAPTERS, 1995, true)?.government).toBe("one_party");
    expect(chapterFor(POLAND_CHAPTERS, 1960, false)?.government).toBe("elected");
  });

  it("drops a condition once its law has ended it", () => {
    const [condition] = firstItalian.conditions;
    const ended = italy({ endedTraits: [condition!.id] });
    expect(heldTraits(ITALY_CHAPTERS, ended)).not.toContain(condition);
  });
});

describe("what moves the question", () => {
  const [law] = firstItalian.laws;
  const [minister] = firstItalian.ministers;
  const reading = (level: number, setting?: string): CountryReading => ({
    lawLevels: new Map([[law!.lawId, level]]),
    ministerSettings: new Map(setting ? [[minister!.positionId, setting]] : []),
    treaties: [],
  });

  it("is pulled by laws and by ministers in office", () => {
    const movers = questionMovers(firstItalian, reading(4, minister!.right.setting));
    expect(movers.map(({ kind, side }) => [kind, side])).toEqual([
      ["law", "left"],
      ["minister", "right"],
    ]);
    expect(netPull(movers, 0)).toBe(-0.2);
  });

  it("slides back to the center when nothing pulls", () => {
    expect(questionMovers(firstItalian, reading(2))).toEqual([]);
    expect(netPull([], 30)).toBe(-0.1);
    expect(netPull([], -0.05)).toBe(0.05);
    expect(netPull([], 0)).toBe(0);
  });

  it("forecasts the turn a crisis really opens", () => {
    const pull = -0.7;
    const forecast = turnsToCrisis(italy({ position: -70 }), pull);
    let state = at(-70);
    let turn = 0;
    while (!state.crisis && turn < 500)
      state = advanceQuestion(state, { turn: ++turn, pull }).state;
    expect(Math.abs((forecast ?? 0) - turn)).toBeLessThanOrEqual(1);
  });

  it("forecasts nothing while the country is moving back", () => {
    expect(turnsToCrisis(italy({ position: -70 }), 0.4)).toBeNull();
    expect(turnsToCrisis(italy(), 0)).toBeNull();
  });
});

describe("events and crises", () => {
  it("opens each event in turn and moves toward the choice made", () => {
    const waiting = italy();
    expect(openNextEvent(firstItalian, waiting, waiting.nextEventTurn - 1)).toBe(waiting);
    const opened = openNextEvent(firstItalian, waiting, waiting.nextEventTurn);
    expect(opened.event?.id).toBe(firstItalian.events[0]!.id);
    const { state, effects } = answerEvent(firstItalian, opened, "left", 20);
    expect(state.position).toBeLessThan(0);
    expect(effects).toEqual(firstItalian.events[0]!.left.effects);
    expect(openNextEvent(firstItalian, state, state.nextEventTurn).event?.id).toBe(
      firstItalian.events[1]!.id
    );
  });

  it("steers an AI-led country to the center and lets an ignored event follow the lean", () => {
    const state = italy({ position: 40, event: { id: "any", openedTurn: 10 } });
    expect(automaticEventSide(state, 11, true)).toBeNull();
    expect(automaticEventSide(state, 14, true)).toBe("left");
    expect(automaticEventSide(state, 14, false)).toBeNull();
    expect(automaticEventSide(state, 10 + EVENT_RESPONSE_TURNS, false)).toBe("right");
  });

  it("never answers a crisis for a player", () => {
    const state = italy({ position: 90, crisis: { side: "right", openedTurn: 10 } });
    const answer = (aiLed: boolean, approval: number) =>
      automaticCrisisAnswer(state, 30, { aiLed, approval });
    expect(answer(false, 90)).toBeNull();
    expect(answer(true, 60)).toBe("settled");
    expect(answer(true, 30)).toBe("stepped_back");
    expect(answer(true, 10)).toBeNull();
  });

  it("makes a settled crisis permanent and charges for stepping back", () => {
    const state = italy({ position: 90, crisis: { side: "right", openedTurn: 10 } });
    expect(answerCrisis(firstItalian, state, "settled", 12).state.settlements).toHaveLength(1);
    const back = answerCrisis(firstItalian, state, "stepped_back", 12);
    expect(back.state.settlements).toEqual([]);
    expect(back.effects.approval).toBeLessThan(0);
  });

  it("adds the position and every trait held into one total", () => {
    const calm = standingEffects(ITALY_CHAPTERS, italy());
    const end = standingEffects(ITALY_CHAPTERS, italy({ position: -100 }));
    expect(end.approval - calm.approval).toBeCloseTo(firstItalian.left.effects.approval ?? 0);
  });
});

const openings = ({ after }: QuestionChapterDef) =>
  after ? [after.left.good, after.left.bad, after.right.good, after.right.bad] : [];

const lawIds = new Set(legislationTypes.map((type) => type._id));
const presets = await Promise.all(
  (
    [
      ["1953-default", 1953],
      ["2027-default", 2027],
    ] as const
  ).map(async ([preset, year]) => ({
    year,
    levels: new Map(
      (await getBasePolicies(preset)).map((row) => [row.legislationTypeId, row.policyOptionIndex])
    ),
  }))
);

describe.each(Object.entries(NATIONAL_QUESTIONS))("the chapters of %s", (id, chapters) => {
  const countryId = id as CountryId;
  const seatsIn = (year: number) =>
    resolveCabinetRoster(getCabinetPositions(countryId), year).map((seat) => seat.id);

  it("has a chapter for every year under any government", () => {
    for (const onePartyState of [true, false])
      for (let year = 1950; year <= 2099; year++)
        expect(chapterFor(chapters, year, onePartyState)).not.toBeNull();
  });

  it("never reuses a chapter, trait or event", () => {
    const ids = chapters.flatMap((chapter) => [
      chapter.id,
      ...[
        chapter.left.settlesInto,
        chapter.right.settlesInto,
        ...chapter.conditions,
        ...chapter.events,
        ...openings(chapter).map((opening) => opening.leaves),
      ].map((item) => item.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("opens a new world calmly", () => {
    for (const { year, levels } of presets)
      for (const onePartyState of [true, false]) {
        const chapter = chapterFor(chapters, year, onePartyState)!;
        const lawLevels = new Map(
          chapter.laws.flatMap(({ lawId }) => {
            const level = levels.get(lawId) ?? getLaw(lawId)?.baselineLevel;
            return typeof level === "number" ? [[lawId, level] as const] : [];
          })
        );
        const movers = questionMovers(chapter, {
          lawLevels,
          ministerSettings: new Map(),
          treaties: [],
        });
        expect(Math.abs(netPull(movers, 0))).toBeLessThanOrEqual(0.4);
      }
  });

  it.each(chapters.map((chapter) => [chapter.id, chapter] as const))(
    "%s is balanced and complete",
    (_chapterId, chapter) => {
      for (const side of ["left", "right"] as const) {
        const values = Object.values(chapter[side].effects);
        expect(values.some((value) => value > 0)).toBe(true);
        expect(values.some((value) => value < 0)).toBe(true);
      }
      const ended = chapter.conditions.flatMap((trait) => trait.endsWhen?.lawId ?? []);
      for (const lawId of [...chapter.laws.map((law) => law.lawId), ...ended])
        expect(lawIds.has(lawId) || Boolean(getLaw(lawId)), lawId).toBe(true);
      for (const { positionId, left, right } of chapter.ministers) {
        for (const year of [Math.max(1953, chapter.fromYear), chapter.fromYear + 14])
          expect(seatsIn(year)).toContain(positionId);
        const settings = getAllCabinetMechanics(countryId)[positionId]?.tierSetting?.options.map(
          (option) => option.id
        );
        expect(settings).toEqual(expect.arrayContaining([left.setting, right.setting]));
      }
      expect(chapter.basis.length).toBeGreaterThan(0);
      expect(chapter.conditions.length).toBeGreaterThanOrEqual(2);
      expect(chapter.events.length).toBeGreaterThanOrEqual(2);
      expect(questionZone(chapter.opening)).not.toBe("extreme");
      for (const { opening, prompt } of openings(chapter)) {
        expect(["balanced", "leaning"]).toContain(questionZone(opening));
        expect(prompt.length).toBeLessThanOrEqual(150);
      }
      const answered = chapter.after && chapters.find(({ id }) => id === chapter.after?.chapterId);
      expect(chapter.after === undefined || answered!.fromYear < chapter.fromYear).toBe(true);
      expect(questionEffects(chapter, 0)).toEqual({});
      expect(questionEffects(chapter, -100)).toEqual(chapter.left.effects);
    }
  );
});
