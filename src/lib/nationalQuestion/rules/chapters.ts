/**
 * Chapters of the National Question. Each country faces a series of dilemmas,
 * one for each fifteen years; the year decides which one is live, and what the last
 * was settled into lasts through the next.
 *
 * Content rules: describe institutions, laws and circumstances, never a
 * people's character; give each side its strongest honest case and a real cost;
 * name no living or historical politician; use only words, laws and conditions
 * that fit the chapter's years; never assume a real outcome the world may have
 * avoided; `basis` records the history relied on.
 */
import type { EuropeanTreatyId } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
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

export type QuestionSymbol =
  | "anchor"
  | "arrow"
  | "ballot"
  | "book"
  | "bridge"
  | "chip"
  | "coin"
  | "column"
  | "crane"
  | "cross"
  | "crown"
  | "cut"
  | "eye"
  | "factory"
  | "gear"
  | "globe"
  | "hands"
  | "house"
  | "jet"
  | "key"
  | "link"
  | "map"
  | "mill"
  | "people"
  | "plane"
  | "pound"
  | "scale"
  | "shield"
  | "ship"
  | "star"
  | "train"
  | "turbine"
  | "wheat";

export type QuestionScene =
  | "airfleet"
  | "bank"
  | "capital"
  | "city"
  | "crowd"
  | "factory"
  | "farm"
  | "hall"
  | "jet"
  | "market"
  | "port"
  | "school"
  | "suburb"
  | "train"
  | "turbine"
  | "viaduct";

export interface NationalTraitDef {
  id: string;
  name: string;
  description: string;
  symbol: QuestionSymbol;
  effects: NationalEffects;
  /** The law that ends the trait early. */
  endsWhen?: LawLevel & { lawId: string; text: string };
}

export interface QuestionSideDef {
  name: string;
  /** Completes "Leaning toward ...". */
  toward: string;
  symbol: QuestionSymbol;
  scene: QuestionScene;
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
}

export interface HeldSettlement {
  traitId: string;
  chapterId: string;
}

export interface NationalQuestionState extends QuestionState {
  chapterId: string;
  settlements: readonly HeldSettlement[];
  /** Conditions of this chapter a law has already ended. */
  endedTraits: readonly string[];
  event: { id: string; openedTurn: number } | null;
  lastEventId: string | null;
  nextEventTurn: number;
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

/** Starts a chapter, keeping only what the chapter just ended was settled into. */
export function openChapter(
  chapter: QuestionChapterDef,
  previous: NationalQuestionState | null,
  turn: number
): NationalQuestionState {
  const settlements = previous
    ? previous.settlements.filter((held) => held.chapterId === previous.chapterId)
    : [];
  return {
    chapterId: chapter.id,
    position: chapter.opening,
    turnsAtEnd: 0,
    crisis: null,
    quietUntilTurn: previous?.quietUntilTurn ?? 0,
    settlements,
    endedTraits: [],
    event: null,
    lastEventId: null,
    nextEventTurn: turn + FIRST_EVENT_TURNS,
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
  return openChapter(chapter, state, now.turn);
}

/** Records a settled crisis. A later settlement of the same chapter replaces it. */
export function settleChapter(
  chapter: QuestionChapterDef,
  state: NationalQuestionState,
  side: QuestionSide
): NationalQuestionState {
  const earlier = state.settlements.filter((held) => held.chapterId !== chapter.id);
  const traitId = chapter[side].settlesInto.id;
  return { ...state, settlements: [...earlier, { traitId, chapterId: chapter.id }] };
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

/** Everything the country carries now: the conditions of the time and past settlements. */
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
  const live = (current?.conditions ?? []).filter((trait) => !state.endedTraits.includes(trait.id));
  return [...live, ...settled];
}

export function lawAtLevel(range: LawLevel | undefined, level: number | undefined): boolean {
  if (!range || level === undefined) return false;
  if (range.atLeast !== undefined) return level >= range.atLeast;
  return range.atMost !== undefined && level <= range.atMost;
}
