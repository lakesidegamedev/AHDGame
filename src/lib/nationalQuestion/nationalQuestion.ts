/** Runs every country's national question for a turn, and records its leader's answers. */
import type { Db } from "mongodb";
import type { CountryId, GovernmentType } from "@/lib/constants/countries";
import { writeNationalQuestionApproval } from "@/lib/approval/nationalCrisisApproval";
import { invalidateCachedCountryState } from "@/lib/countryState/cache";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import type { StoredNationalQuestion } from "@/lib/db/types/nationalQuestion";
import { resolveGameYear } from "@/lib/era/era";
import { logWireEvent } from "@/lib/wireEvent";
import { applyOnce, applyStandingConfidence, bringDownGovernment } from "./consequences";
import { readQuestionInputs, type QuestionReading } from "./reading";
import { NATIONAL_QUESTIONS } from "./rules/catalog";
import {
  keepUpWithTheTimes,
  lawAtLevel,
  type NationalEffects,
  type NationalQuestionState,
  type QuestionChapterDef,
} from "./rules/chapters";
import {
  SETTLE_APPROVAL,
  answerCrisis,
  answerEvent,
  automaticCrisisAnswer,
  automaticEventSide,
  openNextEvent,
} from "./rules/decisions";
import { advanceQuestion, type QuestionEvent, type QuestionSide } from "./rules/ladder";
import { netPull, questionMovers, standingEffects } from "./rules/movers";

interface TurnOutcome {
  chapter: QuestionChapterDef;
  state: NationalQuestionState;
  once: NationalEffects[];
  event: QuestionEvent | null;
}

/** One country's turn, from what was stored to what should be. */
export function stepQuestion(
  chapters: readonly QuestionChapterDef[],
  stored: NationalQuestionState | null,
  now: { turn: number; year: number; governmentType: GovernmentType; approval: number },
  reading: QuestionReading
): TurnOutcome | null {
  const { turn, year, approval } = now;
  const onePartyState = now.governmentType === "onePartyState";
  let state = keepUpWithTheTimes(chapters, stored, { year, onePartyState, turn });
  const chapter = chapters.find((candidate) => candidate.id === state?.chapterId);
  if (!state || !chapter) return null;

  const ended = chapter.conditions.filter(
    (trait) =>
      trait.endsWhen && lawAtLevel(trait.endsWhen, reading.lawLevels.get(trait.endsWhen.lawId))
  );
  state = {
    ...state,
    endedTraits: ended.map((trait) => trait.id),
    approvalTotal: state.approvalTotal + approval,
    approvalTurns: state.approvalTurns + 1,
  };

  const once: NationalEffects[] = [];
  const aiLed = Boolean(reading.leader?.nppId && !reading.leader.characterId);
  const side = automaticEventSide(state, turn, aiLed);
  if (side) {
    const answered = answerEvent(chapter, state, side, turn);
    state = answered.state;
    once.push(answered.effects);
  }
  const answer = automaticCrisisAnswer(state, turn, { aiLed, approval });
  if (answer) {
    const answered = answerCrisis(chapter, state, answer, turn);
    return {
      chapter,
      state: answered.state,
      once: [...once, answered.effects],
      event: answered.event,
    };
  }
  const pull = netPull(questionMovers(chapter, reading), state.position);
  const moved = advanceQuestion(state, { turn, pull });
  const fell = state.fell || moved.event?.kind === "government_falls";
  state = openNextEvent(chapter, { ...state, ...moved.state, fell }, turn);
  return { chapter, state, once, event: moved.event };
}

function headline(name: string, chapter: QuestionChapterDef, event: QuestionEvent): string {
  const side = chapter[event.side];
  switch (event.kind) {
    case "crisis_opened":
      return `National crisis in ${name}: ${chapter.title}`;
    case "crisis_settled":
      return `${name} settles its crisis: ${side.settlesInto.name}`;
    case "crisis_defused":
      return `${name} steps back from its crisis over ${side.toward}`;
    case "government_falls":
      return `${name}'s government loses the country over ${side.toward}`;
  }
}

async function carryOut(
  db: Db,
  country: { id: CountryId; name: string; governmentType: GovernmentType },
  outcome: Pick<TurnOutcome, "chapter" | "once" | "event">,
  turn: number
): Promise<void> {
  for (const effects of outcome.once) await applyOnce(db, country.id, effects);
  const { event, chapter } = outcome;
  if (!event) return;
  if (event.kind === "government_falls")
    await bringDownGovernment(db, country.id, country.governmentType, turn);
  await logWireEvent(
    event.kind === "crisis_opened" ? "crisis_start" : "crisis_outcome",
    headline(country.name, chapter, event),
    { href: `/country/${country.id.toLowerCase()}` }
  );
}

const QUESTION_COUNTRIES = Object.keys(NATIONAL_QUESTIONS) as CountryId[];

export async function advanceNationalQuestions(
  db: Db,
  turn: number,
  year: number,
  nameOf: (id: CountryId) => string
): Promise<{ advanced: number }> {
  const states = getCountryStateCollection(db);
  const [rows, approvals] = await Promise.all([
    states
      .find(
        { _id: { $in: QUESTION_COUNTRIES } },
        { projection: { governmentType: 1, nationalQuestion: 1 } }
      )
      .toArray(),
    governmentApprovalsCollection(db)
      .find({ _id: { $in: QUESTION_COUNTRIES } }, { projection: { approvalRating: 1 } })
      .toArray(),
  ]);
  const ratings = new Map(approvals.map((row) => [row._id, row.approvalRating]));
  const governed = rows.filter((row) => ratings.has(row._id));
  const readings = await readQuestionInputs(
    db,
    governed.map((row) => ({ id: row._id, governmentType: row.governmentType })),
    year
  );
  const steps = governed.flatMap((row) => {
    const stored = row.nationalQuestion ?? null;
    const reading = readings.get(row._id);
    const chapters = NATIONAL_QUESTIONS[row._id];
    // A country nobody has led yet has no government to face the question.
    if (!reading || !chapters || stored?.turn === turn || (!stored && !reading.leader)) return [];
    const { governmentType } = row;
    const now = { turn, year, governmentType, approval: ratings.get(row._id) ?? 0 };
    const outcome = stepQuestion(chapters, stored, now, reading);
    if (!outcome) return [];
    const next: StoredNationalQuestion = {
      ...outcome.state,
      turn,
      revision: (stored?.revision ?? 0) + 1,
    };
    return [{ id: row._id, governmentType, chapters, outcome, next, before: stored?.revision }];
  });
  if (steps.length === 0) return { advanced: 0 };

  // Claimed first, so a repeated turn or a leader's answer in the same moment cannot pay out twice.
  await states.bulkWrite(
    steps.map(({ id, next, before }) => ({
      updateOne: {
        filter: { _id: id, "nationalQuestion.revision": before ?? { $exists: false } },
        update: { $set: { nationalQuestion: next } },
      },
    })),
    { ordered: false }
  );
  const claimed = await states
    .find(
      { _id: { $in: steps.map((step) => step.id) }, "nationalQuestion.turn": turn },
      { projection: { _id: 1 } }
    )
    .toArray();
  const won = new Set(claimed.map((row) => row._id));
  await Promise.all(
    steps
      .filter((step) => won.has(step.id))
      .map(async ({ id, governmentType, chapters, outcome, next }) => {
        invalidateCachedCountryState(db, id);
        const standing = standingEffects(chapters, next);
        await writeNationalQuestionApproval(db, id, turn + 1, standing.approval);
        await applyStandingConfidence(db, id, standing.investorConfidence);
        await carryOut(db, { id, name: nameOf(id), governmentType }, outcome, turn);
      })
  );
  return { advanced: won.size };
}

export type QuestionDecision =
  | { kind: "event"; eventId: string; side: QuestionSide }
  | { kind: "crisis"; answer: "settled" | "stepped_back" };

export type DecisionRefusal = "nothing_to_decide" | "low_approval" | "changed";

/** The head of government's answer, applied at once. */
export async function decideNationalQuestion(
  db: Db,
  countryId: CountryId,
  name: string,
  decision: QuestionDecision
): Promise<DecisionRefusal | null> {
  const states = getCountryStateCollection(db);
  const [row, world, approval] = await Promise.all([
    states.findOne({ _id: countryId }, { projection: { governmentType: 1, nationalQuestion: 1 } }),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    governmentApprovalsCollection(db).findOne(
      { _id: countryId },
      { projection: { approvalRating: 1 } }
    ),
  ]);
  const stored = row?.nationalQuestion;
  const chapter = NATIONAL_QUESTIONS[countryId]?.find((item) => item.id === stored?.chapterId);
  if (!row || !stored || !chapter) return "nothing_to_decide";
  const turn = world?.currentTurn ?? stored.turn;

  let result: {
    state: NationalQuestionState;
    effects: NationalEffects;
    event?: QuestionEvent | null;
  };
  if (decision.kind === "event") {
    if (stored.event?.id !== decision.eventId) return "nothing_to_decide";
    result = answerEvent(chapter, stored, decision.side, turn);
  } else {
    if (!stored.crisis) return "nothing_to_decide";
    if (decision.answer === "settled" && (approval?.approvalRating ?? 0) < SETTLE_APPROVAL)
      return "low_approval";
    result = answerCrisis(chapter, stored, decision.answer, turn);
  }
  const next: StoredNationalQuestion = {
    ...result.state,
    turn: stored.turn,
    revision: stored.revision + 1,
  };
  const claim = await states.updateOne(
    { _id: countryId, "nationalQuestion.revision": stored.revision },
    { $set: { nationalQuestion: next } }
  );
  if (claim.matchedCount !== 1) return "changed";
  invalidateCachedCountryState(db, countryId);
  await carryOut(
    db,
    { id: countryId, name, governmentType: row.governmentType },
    { chapter, once: [result.effects], event: result.event ?? null },
    turn
  );
  return null;
}

/** The world's year, which decides the chapter a country is in. */
export async function questionYear(db: Db): Promise<number | null> {
  const world = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentYear: 1, currentTurn: 1, startingYear: 1 } }
  );
  return world ? resolveGameYear(world) : null;
}
