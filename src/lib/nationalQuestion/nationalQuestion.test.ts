import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { stepQuestion } from "./nationalQuestion";
import type { QuestionReading } from "./reading";
import { openChapter, type NationalQuestionState } from "./rules/chapters";
import { ITALY_CHAPTERS } from "@/lib/countries/it/nationalQuestion";
import { TURNS_BEFORE_CRISIS } from "./rules/ladder";

const [chapter] = ITALY_CHAPTERS;
const now = {
  turn: 100,
  year: 1953,
  governmentType: "parliamentaryRepublic" as const,
  approval: 60,
};
const player = { characterId: new ObjectId(), nppId: null, name: "Player" };
const politician = { characterId: null, nppId: new ObjectId(), name: "Politician" };
const reading = (over: Partial<QuestionReading> = {}): QuestionReading => ({
  lawLevels: new Map(),
  ministerSettings: new Map(),
  treaties: [],
  ministers: new Map(),
  leader: player,
  ...over,
});
const stored = (over: Partial<NationalQuestionState> = {}): NationalQuestionState => ({
  ...openChapter(ITALY_CHAPTERS, chapter, null, { turn: 90, year: 1953 }),
  ...over,
});

describe("a country's turn", () => {
  it("opens the chapter of its years", () => {
    expect(stepQuestion(ITALY_CHAPTERS, null, now, reading())?.state.chapterId).toBe(chapter.id);
  });

  it("moves toward the side its laws favor", () => {
    const lawLevels = new Map([[chapter.laws[0]!.lawId, 4]]);
    const outcome = stepQuestion(ITALY_CHAPTERS, stored(), now, reading({ lawLevels }));
    expect(outcome?.state.position).toBeLessThan(0);
  });

  it("ends a condition while its law stands, and brings it back if the law goes", () => {
    const condition = chapter.conditions.find((trait) => trait.endsWhen)!;
    const { lawId, atLeast, atMost } = condition.endsWhen!;
    const lawLevels = new Map([[lawId, atLeast ?? atMost ?? 0]]);
    const ended = stepQuestion(ITALY_CHAPTERS, stored(), now, reading({ lawLevels }))!.state;
    expect(ended.endedTraits).toEqual([condition.id]);
    expect(stepQuestion(ITALY_CHAPTERS, ended, now, reading())!.state.endedTraits).toEqual([]);
  });

  it("opens a crisis, waits for a player and brings the government down at the deadline", () => {
    let state = stored({ position: 95, turnsAtEnd: TURNS_BEFORE_CRISIS - 1 });
    const events: string[] = [];
    for (let turn = 100; turn < 160; turn++) {
      const outcome = stepQuestion(ITALY_CHAPTERS, state, { ...now, turn }, reading())!;
      state = outcome.state;
      if (outcome.event) events.push(`${outcome.event.kind}@${turn}`);
    }
    expect(events).toEqual(["crisis_opened@100", "government_falls@148"]);
    expect(state.fell).toBe(true);
    expect(state.approvalTurns).toBe(60);
  });

  it("lets an AI-led government settle its own crisis", () => {
    const state = stored({ position: 95, crisis: { side: "right", openedTurn: 90 } });
    const outcome = stepQuestion(ITALY_CHAPTERS, state, now, reading({ leader: politician }));
    expect(outcome?.event?.kind).toBe("crisis_settled");
    expect(outcome?.state.settlements).toHaveLength(1);
  });
});
