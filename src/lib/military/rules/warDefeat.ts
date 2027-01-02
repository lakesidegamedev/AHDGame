import type { CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { ConflictDoc } from "@/lib/db/types/conflict";

/** A resolved war remains politically visible for three in-game years. */
export const WAR_DEFEAT_WINDOW_TURNS = 3 * TURNS_PER_YEAR;
const WAR_DEFEAT_PENALTY = -5;
export const WAR_DEFEAT_PENALTY_CAP = -10;
/** Smaller than a defeat costs, and capped at one fresh win, so serial small wars do not pay. */
const WAR_VICTORY_BOOST = 3;
export const WAR_VICTORY_BOOST_CAP = WAR_VICTORY_BOOST;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A resolved war's fading approval effect: positive for winners, negative for losers. */
export function resolvedWarOutcomeEffect(
  conflict: ConflictDoc,
  countryId: CountryId,
  turn: number
): number {
  if (conflict.status !== "resolved") return 0;
  if (!Number.isFinite(turn) || !Number.isInteger(turn)) return 0;
  const endTurn = conflict.endTurn;
  const winner = conflict.outcome?.winner;
  if (typeof endTurn !== "number" || !Number.isFinite(endTurn) || !Number.isInteger(endTurn))
    return 0;
  if (winner !== "A" && winner !== "B" && winner !== "stalemate") return 0;
  const side = conflict.sideA.countries.includes(countryId)
    ? "A"
    : conflict.sideB.countries.includes(countryId)
      ? "B"
      : null;
  if (endTurn > turn || turn - endTurn >= WAR_DEFEAT_WINDOW_TURNS) return 0;
  if (winner === "stalemate" || side === null) return 0;
  const fresh = side === winner ? WAR_VICTORY_BOOST : WAR_DEFEAT_PENALTY;
  return round1(fresh * (1 - (turn - endTurn) / WAR_DEFEAT_WINDOW_TURNS));
}
