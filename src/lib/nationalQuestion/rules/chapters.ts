/**
 * Chapters of the National Question. Each country faces a series of dilemmas,
 * one for each fifteen years; the year decides which one is live, and what the last
 * was settled into lasts through the next.
 *
 * Content rules: describe institutions, laws and circumstances, never a
 * people's character; give each side an honest case and a real cost; name no
 * real politician; fit the chapter's years; never state what the game decides
 * (majorities, debt, prices, wars, treaties) or a real outcome it may avoid;
 * `basis` records the history relied on.
 */
/** Treaty IDs pulled by European integration once 1.26.1 ships. */
export type EuropeanTreatyId =
  | "coal_steel"
  | "defence_community"
  | "political_community"
  | "economic_community"
  | "customs_union"
  | "monetary_system"
  | "single_market"
  | "common_currency"
  | "federal_constitution"
  | "mutual_assistance"
  | "joint_planning"
  | "economic_union"
  | "socialist_commonwealth";

export const EUROPEAN_TREATY_NAMES: Readonly<Record<EuropeanTreatyId, string>> = {
  coal_steel: "Coal and Steel Community",
  defence_community: "Defence Community",
  political_community: "Political Community",
  economic_community: "Economic Community",
  customs_union: "Customs Union",
  monetary_system: "Monetary System",
  single_market: "Single Market",
  common_currency: "Common Currency",
  federal_constitution: "Federal Constitution",
  mutual_assistance: "Mutual Assistance Treaties",
  joint_planning: "Joint Planning Agreement",
  economic_union: "Socialist Economic Union",
  socialist_commonwealth: "Socialist Commonwealth",
};
import {
  ZONE_STRENGTH,
  questionSide,
  questionZone,
  type QuestionSide,
  type QuestionState,
} from "./ladder";

export type NationalEffectKey = "approval" | "investorConfidence";
/** Points of government approval and of investor confidence. */
export type NationalEffects = Partial<Record<NationalEffectKey, number>>;

/** A level of a law, counted from 0 at its first option. Exactly one bound is set. */
interface LawLevel {
  atLeast?: number;
  atMost?: number;
}

export interface NationalTraitDef {
  id: string;
  name: string;
  description: string;
  effects: NationalEffects;
  /** The law that ends the trait early. */
  endsWhen?: LawLevel & { lawId: string; text: string };
}

export interface QuestionSideDef {
  name: string;
  /** Completes "Leaning toward ...". */
  toward: string;
  /** Felt in full only at the far end. */
  effects: NationalEffects;
  /** Trait gained when a crisis at this end is settled. Lasts through the next chapter. */
  settlesInto: NationalTraitDef;
}

/** A national law that pulls while it stands at one of these levels. */
export interface QuestionLawDef {
  lawId: string;
  name: string;
  left?: LawLevel & { text: string };
  right?: LawLevel & { text: string };
}

/** A minister whose own policy setting pulls. */
export interface QuestionMinisterDef {
  positionId: string;
  left: { setting: string; text: string };
  right: { setting: string; text: string };
}

export interface QuestionChoiceDef {
  label: string;
  effects: NationalEffects;
}

/** A country's own event. Each choice pulls the question its own way. */
export interface QuestionEventDef {
  id: string;
  title: string;
  description: string;
  left: QuestionChoiceDef;
  right: QuestionChoiceDef;
}

/** How the country did over a chapter's years. */
export type ChapterVerdict = "good" | "mixed" | "bad";

/** The question as it is asked after a chapter that went clearly well or badly. */
export interface QuestionOpeningDef {
  title: string;
  prompt: string;
  opening: number;
  /** What the last chapter left behind. */
  leaves: NationalTraitDef;
}

type OpeningsByVerdict = Record<Exclude<ChapterVerdict, "mixed">, QuestionOpeningDef>;

/** Openings that answer one earlier chapter, by the side it ended on and how it went. */
export type QuestionOpenings = { chapterId: string } & Record<QuestionSide, OpeningsByVerdict>;

export interface QuestionChapterDef {
  id: string;
  fromYear: number;
  /** Set when the dilemma only makes sense under one kind of government. */
  government?: "one_party" | "elected";
  title: string;
  prompt: string;
  opening: number;
  left: QuestionSideDef;
  right: QuestionSideDef;
  /** Treaties that pull toward a side while the country belongs to them. */
  treatyPull?: Partial<Record<EuropeanTreatyId, QuestionSide>>;
  laws: readonly QuestionLawDef[];
  ministers: readonly QuestionMinisterDef[];
  /** Circumstances of the time. They pass when the chapter does, or when their law ends them. */
  conditions: readonly NationalTraitDef[];
  events: readonly QuestionEventDef[];
  basis: string;
  /** Absent for a country's first chapter. A mixed or undecided one leads to the chapter's own prompt. */
  after?: QuestionOpenings;
}

/** A finished chapter. */
export interface ChapterOutcome {
  chapterId: string;
  fromYear: number;
  toYear: number;
  /** Null when the country stayed near the center. */
  side: QuestionSide | null;
  settled: boolean;
  verdict: ChapterVerdict;
}

export interface HeldSettlement {
  traitId: string;
  chapterId: string;
}

export interface NationalQuestionState extends QuestionState {
  chapterId: string;
  openedYear: number;
  /** Finished chapters, oldest first. */
  history: readonly ChapterOutcome[];
  /** Approval added up over the chapter so far, and the turns counted. */
  approvalTotal: number;
  approvalTurns: number;
  /** The last crisis brought the government down, and nothing was settled since. */
  fell: boolean;
  settlements: readonly HeldSettlement[];
  /** Conditions of this chapter a law has already ended. */
  endedTraits: readonly string[];
  event: { id: string; openedTurn: number } | null;
  lastEventId: string | null;
  nextEventTurn: number;
}

/** Average approval a chapter needs to end well, and below which it ends badly. */
export const GOOD_APPROVAL = 50;
export const BAD_APPROVAL = 35;

export function averageApproval(
  state: Pick<NationalQuestionState, "approvalTotal" | "approvalTurns">
): number | null {
  return state.approvalTurns > 0 ? state.approvalTotal / state.approvalTurns : null;
}

/** How the chapter would end if it closed now. */
export function chapterVerdict(
  state: Pick<NationalQuestionState, "approvalTotal" | "approvalTurns" | "fell">
): ChapterVerdict {
  const approval = averageApproval(state);
  if (state.fell || (approval !== null && approval < BAD_APPROVAL)) return "bad";
  return approval !== null && approval >= GOOD_APPROVAL ? "good" : "mixed";
}

function closeChapter(
  chapters: readonly QuestionChapterDef[],
  state: NationalQuestionState,
  toYear: number
): ChapterOutcome {
  const chapter = chapters.find((candidate) => candidate.id === state.chapterId);
  const settled = state.settlements.find((held) => held.chapterId === state.chapterId);
  const leaning = questionZone(state.position) === "balanced" ? null : questionSide(state.position);
  const settledSide = settled?.traitId === chapter?.left.settlesInto.id ? "left" : "right";
  return {
    chapterId: state.chapterId,
    fromYear: state.openedYear,
    toYear,
    side: settled ? settledSide : leaning,
    settled: Boolean(settled),
    verdict: chapterVerdict(state),
  };
}

/** How a chapter opens given what came before, or null for its own plain prompt. */
export function openingAfter(
  chapter: QuestionChapterDef,
  history: readonly ChapterOutcome[]
): QuestionOpeningDef | null {
  const last = history.at(-1);
  if (!last?.side || last.verdict === "mixed" || chapter.after?.chapterId !== last.chapterId)
    return null;
  return chapter.after[last.side][last.verdict];
}

/** Turns after a chapter opens before its first event. */
const FIRST_EVENT_TURNS = 12;

/** The latest chapter that has begun and fits the country's government. */
export function chapterFor(
  chapters: readonly QuestionChapterDef[],
  year: number,
  onePartyState: boolean
): QuestionChapterDef | null {
  const government = onePartyState ? "one_party" : "elected";
  const fitting = chapters.filter(
    (chapter) =>
      chapter.fromYear <= year && (!chapter.government || chapter.government === government)
  );
  return fitting.reduce<QuestionChapterDef | null>(
    (latest, chapter) => (!latest || chapter.fromYear > latest.fromYear ? chapter : latest),
    null
  );
}

/** Starts a chapter from how the last one ended, keeping only what that one was settled into. */
export function openChapter(
  chapters: readonly QuestionChapterDef[],
  chapter: QuestionChapterDef,
  previous: NationalQuestionState | null,
  now: { turn: number; year: number }
): NationalQuestionState {
  const history = previous ? [...previous.history, closeChapter(chapters, previous, now.year)] : [];
  const settlements = previous
    ? previous.settlements.filter((held) => held.chapterId === previous.chapterId)
    : [];
  return {
    chapterId: chapter.id,
    openedYear: now.year,
    history,
    approvalTotal: 0,
    approvalTurns: 0,
    fell: false,
    position: openingAfter(chapter, history)?.opening ?? chapter.opening,
    turnsAtEnd: 0,
    crisis: null,
    quietUntilTurn: previous?.quietUntilTurn ?? 0,
    settlements,
    endedTraits: [],
    event: null,
    lastEventId: null,
    nextEventTurn: now.turn + FIRST_EVENT_TURNS,
  };
}

/** Moves to the chapter the times call for. An open crisis is always finished first. */
export function keepUpWithTheTimes(
  chapters: readonly QuestionChapterDef[],
  state: NationalQuestionState | null,
  now: { year: number; onePartyState: boolean; turn: number }
): NationalQuestionState | null {
  if (state?.crisis) return state;
  const chapter = chapterFor(chapters, now.year, now.onePartyState);
  if (!chapter || chapter.id === state?.chapterId) return state;
  return openChapter(chapters, chapter, state, now);
}

/** Records a settled crisis. A later settlement of the same chapter replaces it. */
export function settleChapter(
  chapter: QuestionChapterDef,
  state: NationalQuestionState,
  side: QuestionSide
): NationalQuestionState {
  const earlier = state.settlements.filter((held) => held.chapterId !== chapter.id);
  const traitId = chapter[side].settlesInto.id;
  return { ...state, fell: false, settlements: [...earlier, { traitId, chapterId: chapter.id }] };
}

/** What the question's position does now, before traits. */
export function questionEffects(chapter: QuestionChapterDef, position: number): NationalEffects {
  const side = questionSide(position);
  const strength = ZONE_STRENGTH[questionZone(position)];
  if (!side || strength === 0) return {};
  return Object.fromEntries(
    Object.entries(chapter[side].effects).map(([key, value]) => [key, value * strength])
  );
}

/** Everything the country carries now: what the last chapter left behind, the conditions of the time and past settlements. */
export function heldTraits(
  chapters: readonly QuestionChapterDef[],
  state: NationalQuestionState
): NationalTraitDef[] {
  const settled = state.settlements.flatMap((held) => {
    const chapter = chapters.find((candidate) => candidate.id === held.chapterId);
    if (!chapter) return [];
    return [chapter.left.settlesInto, chapter.right.settlesInto].filter(
      (trait) => trait.id === held.traitId
    );
  });
  const current = chapters.find((chapter) => chapter.id === state.chapterId);
  const left = current ? openingAfter(current, state.history) : null;
  const live = (current?.conditions ?? []).filter((trait) => !state.endedTraits.includes(trait.id));
  return [...(left ? [left.leaves] : []), ...live, ...settled];
}

export function lawAtLevel(range: LawLevel | undefined, level: number | undefined): boolean {
  if (!range || level === undefined) return false;
  if (range.atLeast !== undefined) return level >= range.atLeast;
  return range.atMost !== undefined && level <= range.atMost;
}
