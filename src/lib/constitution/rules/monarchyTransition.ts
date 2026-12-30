/**
 * How a country takes the end, or the return, of its monarchy. Socially
 * traditional countries hold more royalists, the losing side opposes the new
 * settlement while it lasts, and that opposition halves every two years.
 */
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

export type MonarchyChange = "abolished" | "restored";

export interface MonarchyTransition {
  change: MonarchyChange;
  enactedTurn: number;
  /** Share of the public on the losing side when the law passed, 0 to 1. */
  opposition: number;
}

/** Turns the first public reaction takes to fade. */
export const TRANSITION_MOOD_TURNS = TURNS_PER_YEAR;
/** Turns for the losing side to shrink by half. */
const OPPOSITION_HALF_LIFE_TURNS = 2 * TURNS_PER_YEAR;
/** Neither royalist nor republican. */
const UNDECIDED_SHARE = 0.3;
/** Opposition below this share is noise and costs the government nothing. */
const TOLERATED_OPPOSITION = 0.2;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round1 = (value: number) => Math.round(value * 10) / 10 || 0;

/** Royalist share for a country's place on the social axis, -5 liberal to +5 traditional. */
export function royalistShare(socialAxis: number): number {
  return clamp(0.35 + 0.05 * clamp(socialAxis, -5, 5), 0.1, 0.6);
}

export function openMonarchyTransition(
  change: MonarchyChange,
  socialAxis: number,
  enactedTurn: number
): MonarchyTransition {
  const royalists = royalistShare(socialAxis);
  const opposition =
    change === "abolished" ? royalists : clamp(1 - UNDECIDED_SHARE - royalists, 0.1, 0.6);
  return { change, enactedTurn, opposition };
}

export function oppositionAt(transition: MonarchyTransition, turn: number): number {
  const elapsed = Math.max(0, turn - transition.enactedTurn);
  return transition.opposition * Math.pow(0.5, elapsed / OPPOSITION_HALF_LIFE_TURNS);
}

export interface TransitionApprovalEffect {
  id: "constitutional_settlement" | "settlement_opposition";
  label: string;
  effect: number;
  detail: string;
  expiresTurn?: number;
}

/** Approval effects while the country adjusts: a fading first reaction, then the losing side. */
export function transitionApprovalEffects(
  transition: MonarchyTransition,
  turn: number
): TransitionApprovalEffect[] {
  const elapsed = turn - transition.enactedTurn;
  if (elapsed < 0) return [];
  const effects: TransitionApprovalEffect[] = [];
  const abolished = transition.change === "abolished";
  const mood = round1(
    (3.5 - 10 * transition.opposition) * Math.max(0, 1 - elapsed / TRANSITION_MOOD_TURNS)
  );
  if (mood !== 0)
    effects.push({
      id: "constitutional_settlement",
      label: abolished ? "End of the monarchy" : "Return of the monarchy",
      effect: mood,
      detail: "Public reaction to the constitutional change. It fades over the first year.",
      expiresTurn: transition.enactedTurn + TRANSITION_MOOD_TURNS,
    });
  const share = oppositionAt(transition, turn);
  const backlash = round1(-10 * Math.max(0, share - TOLERATED_OPPOSITION));
  if (backlash !== 0)
    effects.push({
      id: "settlement_opposition",
      label: abolished ? "Royalist opposition" : "Republican opposition",
      effect: backlash,
      detail: `${Math.round(share * 100)}% of the public wants the change undone. The share halves every two years.`,
    });
  return effects;
}
