import type { TurnPreflightFinding } from "./rules";

const MAX_FORMATTED_BLOCKERS = 8;

/**
 * Raised before the first phase when the pre-turn data check finds a record the
 * funded turn would throw on. Nothing has been written by a phase yet, so the
 * next attempt starts clean once the record is repaired.
 */
export class TurnPreflightBlockedError extends Error {
  constructor(
    readonly turn: number,
    readonly findings: readonly TurnPreflightFinding[]
  ) {
    super(formatTurnPreflightBlocked(turn, findings));
    this.name = "TurnPreflightBlockedError";
  }
}

export function formatTurnPreflightBlocked(
  turn: number,
  findings: readonly TurnPreflightFinding[]
): string {
  const blocking = findings.filter((finding) => finding.severity === "block");
  const shown = blocking.slice(0, MAX_FORMATTED_BLOCKERS).map((finding) => finding.message);
  const remainder = blocking.length - shown.length;
  const suffix = remainder > 0 ? ` (+${remainder} more)` : "";
  return `Pre-turn data check stopped turn ${turn}: ${blocking.length} record(s) would break the turn. ${shown.join(" ")}${suffix}`;
}
