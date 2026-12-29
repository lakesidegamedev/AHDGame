/** What pulls the question this turn, and what the country feels because of it. */
import type { EuropeanTreatyId } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import {
  heldTraits,
  lawAtLevel,
  questionEffects,
  type NationalEffects,
  type NationalQuestionState,
  type QuestionChapterDef,
} from "./chapters";
import {
  EXTREME_FROM,
  QUESTION_MAX_STEP,
  TURNS_BEFORE_CRISIS,
  questionSide,
  type QuestionSide,
} from "./ladder";

const PULL_PER_TURN = { law: 0.4, minister: 0.2, treaty: 0.3 } as const;
/** How far a country slides back to the center each turn if left alone. */
const DRIFT_TO_CENTER = 0.1;
const SIDES = ["left", "right"] as const;

export interface CountryReading {
  lawLevels: ReadonlyMap<string, number>;
  /** Policy setting of every filled ministry. A vacant ministry pulls nowhere. */
  ministerSettings: ReadonlyMap<string, string>;
  treaties: readonly EuropeanTreatyId[];
}

export interface QuestionMover {
  kind: keyof typeof PULL_PER_TURN;
  /** The law, ministry or treaty. */
  source: string;
  side: QuestionSide;
  pull: number;
  text: string;
}

export function questionMovers(
  chapter: QuestionChapterDef,
  reading: CountryReading
): QuestionMover[] {
  const mover = (
    kind: QuestionMover["kind"],
    source: string,
    side: QuestionSide,
    text: string
  ): QuestionMover => ({ kind, source, side, pull: PULL_PER_TURN[kind], text });
  const laws = chapter.laws.flatMap((law) => {
    const level = reading.lawLevels.get(law.lawId);
    const side = SIDES.find((candidate) => lawAtLevel(law[candidate], level));
    return side ? [mover("law", law.lawId, side, law[side]?.text ?? "")] : [];
  });
  const ministers = chapter.ministers.flatMap((minister) => {
    const setting = reading.ministerSettings.get(minister.positionId);
    const side = SIDES.find((candidate) => minister[candidate].setting === setting);
    return side ? [mover("minister", minister.positionId, side, minister[side].text)] : [];
  });
  const treaties = reading.treaties.flatMap((treaty) => {
    const side = chapter.treatyPull?.[treaty];
    return side ? [mover("treaty", treaty, side, "Binds the country to its partners")] : [];
  });
  return [...laws, ...ministers, ...treaties];
}

/** Signed movement this turn: negative is left. */
export function netPull(movers: readonly QuestionMover[], position: number): number {
  const pulled = movers.reduce(
    (sum, mover) => sum + (mover.side === "left" ? -mover.pull : mover.pull),
    0
  );
  const drift = Math.sign(position) * Math.min(DRIFT_TO_CENTER, Math.abs(position));
  const limited = Math.max(-QUESTION_MAX_STEP, Math.min(QUESTION_MAX_STEP, pulled - drift));
  return Math.round(limited * 100) / 100;
}

/** Turns until a crisis if nothing changes, or null when none is coming. */
export function turnsToCrisis(
  state: Pick<NationalQuestionState, "position" | "turnsAtEnd">,
  pull: number
): number | null {
  const side = questionSide(state.position) ?? questionSide(pull);
  if (!side) return null;
  const outward = side === "left" ? -pull : pull;
  const distance = Math.abs(state.position);
  if (distance >= EXTREME_FROM)
    return outward >= 0 ? Math.max(1, TURNS_BEFORE_CRISIS - state.turnsAtEnd) : null;
  return outward > 0 ? Math.ceil((EXTREME_FROM - distance) / outward) + TURNS_BEFORE_CRISIS : null;
}

/** Everything the question does to the country now: its position plus every trait held. */
export function standingEffects(
  chapters: readonly QuestionChapterDef[],
  state: NationalQuestionState
): Required<NationalEffects> {
  const chapter = chapters.find((candidate) => candidate.id === state.chapterId);
  const parts = [
    chapter ? questionEffects(chapter, state.position) : {},
    ...heldTraits(chapters, state).map((trait) => trait.effects),
  ];
  const total = (key: keyof NationalEffects) =>
    Math.round(parts.reduce((sum, part) => sum + (part[key] ?? 0), 0) * 10) / 10;
  return { approval: total("approval"), investorConfidence: total("investorConfidence") };
}
