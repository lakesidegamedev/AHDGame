import type { CountryId } from "@/lib/constants/countriesCoreTables";

export type NationalGoalKind =
  "jobs" | "prices" | "debt" | "growth" | "approval" | "outgrow" | "partner" | "peace";

export interface NationalGoal {
  kind: NationalGoalKind;
  /** The figure when the goal was set. */
  start: number;
  target: number;
  /** Turn the target was reached. A goal stays won once met. */
  metTurn?: number;
}

export interface NationalTie {
  countryId: CountryId;
  reason: string;
}

/** A government's current goals, with the rival and partner they are measured against. */
export interface NationalGoals {
  setTurn: number;
  dueTurn: number;
  goals: NationalGoal[];
  rival: NationalTie | null;
  partner: NationalTie | null;
}
