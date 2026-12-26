import { OCCUPATION } from "../config";
import type { ConflictStatus, ConflictType } from "@/lib/db/types/conflict";
import type { Side } from "../occupation";
import { partisanResistance } from "../occupation";
import { MIN_NON_PROXY_WAR_TURNS, eligiblePoleVictor } from "./warResolution";

/**
 * Bidirectional occupation math for interstate wars.
 * Legacy conflicts remain on "host_0_100". New interstate wars use "signed_100":
 * 0 is the pre-war border, +100 is full occupation of side A (side B wins),
 * and -100 is full occupation of side B (side A wins).
 */
export type OccupationScale = "host_0_100" | "signed_100";

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(lo, Math.min(hi, v));
}

export interface SignedControlInput {
  occupationScale?: OccupationScale;
  signedControl?: number;
  control: number;
  hostSide?: Side;
}

/** Return control on [-100, +100] for any legacy or signed conflict. */
export function toSignedControl(input: SignedControlInput): number {
  if (input.occupationScale === "signed_100" && Number.isFinite(input.signedControl)) {
    return clamp(input.signedControl ?? 0, -100, 100);
  }
  if (input.hostSide === "A") return clamp(input.control, 0, 100);
  if (input.hostSide === "B") return clamp(-(100 - input.control), -100, 100);
  return clamp((input.control - 50) * 2, -100, 100);
}

/** Project signed control back onto [0, 100] so legacy readers stay consistent. */
export function signedToLegacyControl(signedControl: number, hostSide?: Side): number {
  const s = clamp(signedControl, -100, 100);
  if (hostSide === "A") return clamp(s, 0, 100);
  if (hostSide === "B") return clamp(100 + s, 0, 100);
  return clamp(50 + s / 2, 0, 100);
}

export interface SignedShiftInput {
  signedControl: number;
  winner: Side;
  margin: number;
  loserRetreated: boolean;
  turnsElapsed?: number;
  /** Optional resistance advance penalty fraction in [0, 0.35]. */
  resistancePenalty?: number;
}

function mobilizationFactor(turnsElapsed?: number): number {
  if (turnsElapsed == null || !Number.isFinite(turnsElapsed)) return 1;
  const t = Math.max(0, turnsElapsed);
  const { mobilizationTurns: span, mobilizationFloor: floor } = OCCUPATION;
  if (span <= 0) return 1;
  return Math.min(1, floor + (1 - floor) * (t / span));
}

/**
 * Advance the signed border line after an engagement.
 * Winning side B pushes toward +100; winning side A pushes toward -100.
 * Partisan resistance slows pushes into foreign soil only (not liberating home soil).
 */
export function signedOccupationShift(input: SignedShiftInput): number {
  const current = clamp(input.signedControl, -100, 100);
  let shift = Math.min(1, Math.abs(input.margin) / OCCUPATION.decisiveMargin) * OCCUPATION.maxShift;
  if (input.loserRetreated) shift *= OCCUPATION.retreatYield;
  shift *= mobilizationFactor(input.turnsElapsed);

  const pushingIntoEnemySoil =
    (input.winner === "B" && current >= 0) || (input.winner === "A" && current <= 0);
  if (pushingIntoEnemySoil) {
    const depth = Math.abs(current) / 100;
    const defaultPenalty =
      input.resistancePenalty != null
        ? clamp(input.resistancePenalty, 0, 0.35)
        : partisanResistance(
            input.winner === "B" ? depth * 100 : (1 - depth) * 100,
            input.winner === "B" ? "A" : "B"
          );
    shift *= 1 - defaultPenalty;
  }

  const next = input.winner === "B" ? current + shift : current - shift;
  return Math.round(clamp(next, -100, 100) * 100) / 100;
}

export function signedPoleSide(signedControl: number): Side | null {
  if (signedControl <= -100) return "A";
  if (signedControl >= 100) return "B";
  return null;
}

export interface OccupationPoleInput {
  type: ConflictType;
  status: ConflictStatus;
  occupationScale?: OccupationScale;
  signedControl?: number;
  control: number;
  startTurn?: number;
  currentTurn: number;
  poleSide?: Side | null;
  poleSinceTurn?: number | null;
}

/** Victory gate supporting both signed_100 and legacy host_0_100 wars. */
export function occupationPoleVictor(input: OccupationPoleInput): Side | null {
  if (input.occupationScale !== "signed_100") {
    return eligiblePoleVictor(input);
  }
  if (input.type === "cold_war") return null;
  if (input.status === "resolved" || input.status === "terms_pending") return null;
  const actual = signedPoleSide(input.signedControl ?? 0);
  if (!actual || input.poleSide !== actual || input.poleSinceTurn == null) return null;
  if (!Number.isFinite(input.poleSinceTurn) || input.poleSinceTurn > input.currentTurn) return null;
  if (input.startTurn != null && Number.isFinite(input.startTurn)) {
    if (input.poleSinceTurn < input.startTurn) return null;
    if (input.currentTurn - input.startTurn < MIN_NON_PROXY_WAR_TURNS) return null;
  }
  return actual;
}

export interface SignedFrontSummary {
  signedPct: number;
  invadingSide: Side | null;
  occupiedSide: Side | null;
  depthPct: number;
  label: string;
}

export function summarizeSignedFront(signedControl: number): SignedFrontSummary {
  const rounded = Math.round(clamp(signedControl, -100, 100) * 10) / 10;
  if (rounded > 0) {
    return {
      signedPct: rounded,
      invadingSide: "B",
      occupiedSide: "A",
      depthPct: rounded,
      label: `+${rounded.toFixed(1)}% into Side A`,
    };
  }
  if (rounded < 0) {
    return {
      signedPct: rounded,
      invadingSide: "A",
      occupiedSide: "B",
      depthPct: Math.abs(rounded),
      label: `${rounded.toFixed(1)}% into Side B`,
    };
  }
  return {
    signedPct: 0,
    invadingSide: null,
    occupiedSide: null,
    depthPct: 0,
    label: "0.0% at pre-war border",
  };
}
