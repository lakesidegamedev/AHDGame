/**
 * Chapters of the National Question. Each country faces a series of dilemmas,
 * one per era; the year decides which one is live, and how the last was settled
 * shifts where the next begins.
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

export type NationalEffectKey = "approval" | "investorConfidence" | "productivityGrowth";
export type NationalEffects = Partial<Record<NationalEffectKey, number>>;

export interface NationalTraitDef {
  id: string;
  name: string;
  description: string;
  effects: NationalEffects;
}

export interface QuestionSideDef {
  name: string;
  /** The best case its supporters make. */
  argument: string;
  /** Felt in full only at the far end. */
  effects: NationalEffects;
  /** Trait gained when a crisis at this end is settled. Lasts through the next chapter. */
  settlesInto: NationalTraitDef;
}

/** A country's own event. Every choice pulls the question one way or the other. */
export interface QuestionEventDef {
  id: string;
  title: string;
  description: string;
  choices: readonly { label: string; toward: QuestionSide; effects: NationalEffects }[];
}

export interface QuestionChapterDef {
  id: string;
  fromYear: number;
  /** Set when the dilemma only makes sense under one kind of government. */
  government?: "one_party" | "elected";
  title: string;
  prompt: string;
  opening: number;
  /** Shift to the opening position for each earlier settlement still held, by trait id. */
  legacy?: Readonly<Record<string, number>>;
  left: QuestionSideDef;
  right: QuestionSideDef;
  /** Treaties that pull toward a side while the country belongs to them. */
  treatyPull?: Partial<Record<EuropeanTreatyId, QuestionSide>>;
  /** Circumstances of the time. They pass when the chapter does. */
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
}

/** Furthest an earlier settlement can push a new chapter's opening. */
const OPENING_LIMIT = 70;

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
  previous: NationalQuestionState | null
): NationalQuestionState {
  const settlements = previous
    ? previous.settlements.filter((held) => held.chapterId === previous.chapterId)
    : [];
  const shift = settlements.reduce((sum, held) => sum + (chapter.legacy?.[held.traitId] ?? 0), 0);
  return {
    chapterId: chapter.id,
    position: Math.max(-OPENING_LIMIT, Math.min(OPENING_LIMIT, chapter.opening + shift)),
    turnsAtEnd: 0,
    crisis: null,
    quietUntilTurn: previous?.quietUntilTurn ?? 0,
    settlements,
  };
}

/** Moves to the chapter the times call for. An open crisis is always finished first. */
export function keepUpWithTheTimes(
  chapters: readonly QuestionChapterDef[],
  state: NationalQuestionState | null,
  now: { year: number; onePartyState: boolean }
): NationalQuestionState | null {
  if (state?.crisis) return state;
  const chapter = chapterFor(chapters, now.year, now.onePartyState);
  if (!chapter || chapter.id === state?.chapterId) return state;
  return openChapter(chapter, state);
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
  return [...(current?.conditions ?? []), ...settled];
}
