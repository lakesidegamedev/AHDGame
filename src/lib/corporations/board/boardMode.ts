import { BOARD_TERM_TURNS, boardSeatCount } from "./rules";

export type BoardMode = "none" | "simplified" | "full";

export const BOARD_MODES: readonly BoardMode[] = ["none", "simplified", "full"];
export const DEFAULT_BOARD_MODE: BoardMode = "simplified";

export interface BoardModeEffects {
  seatCount: number;
  /** Signed percentage adjustment to investor trust and valuation (-0.03 to +0.03). */
  trustModifier: number;
  /** Per-turn percent chance (0 to 100) of regulatory scrutiny on a public corp without a board. */
  regulatoryRiskPct: number;
  summary: string;
}

export function resolveBoardMode(value: unknown): BoardMode {
  if (value === "none" || value === "simplified" || value === "full") return value;
  return DEFAULT_BOARD_MODE;
}

/** Number of seats to initialize at founding for the chosen board mode. */
export function boardSeatsForMode(mode: BoardMode, totalShares: number): number {
  if (mode === "none") return 0;
  if (mode === "simplified") return 3;
  return boardSeatCount(totalShares);
}

/** Gameplay buff/nerf and regulatory risk for the chosen board mode. */
export function boardModeEffects(opts: { mode: BoardMode; isPublic: boolean }): BoardModeEffects {
  const { mode, isPublic } = opts;
  if (mode === "none") {
    return isPublic
      ? {
          seatCount: 0,
          trustModifier: -0.03,
          regulatoryRiskPct: 8,
          summary: "No board votes, but -3% investor trust and 8% regulatory risk per turn.",
        }
      : {
          seatCount: 0,
          trustModifier: 0,
          regulatoryRiskPct: 0,
          summary: "No board votes or seats. Private founders run the company directly.",
        };
  }
  if (mode === "full") {
    return isPublic
      ? {
          seatCount: 5,
          trustModifier: 0.03,
          regulatoryRiskPct: 0,
          summary: "Full governance (up to 5 seats). +3% investor trust boost for public corps.",
        }
      : {
          seatCount: 5,
          trustModifier: 0.01,
          regulatoryRiskPct: 0,
          summary: "Full governance (up to 5 seats). Small +1% investor trust bonus.",
        };
  }
  return {
    seatCount: 3,
    trustModifier: 0,
    regulatoryRiskPct: 0,
    summary: "Balanced 3-seat board with longer terms and low upkeep (default).",
  };
}

export interface MinimalBoardSeat<TId = unknown> {
  seat: number;
  directorCharacterId: TId | null;
  directorName: string | null;
  termStartTurn: number;
  termEndTurn: number;
  votesReceived: number;
  upForElection: boolean;
}

/** Resize a corporation's board roster cleanly when switching board mode. */
export function resizeBoardForMode<T extends MinimalBoardSeat>(opts: {
  existing: readonly T[];
  mode: BoardMode;
  totalShares: number;
  currentTurn: number;
}): {
  boardMode: BoardMode;
  boardSeatCount: number;
  boardOfDirectors: Array<T | MinimalBoardSeat<null>>;
} {
  const { existing, mode, totalShares, currentTurn } = opts;
  const seatCount = boardSeatsForMode(mode, totalShares);
  if (seatCount === 0) {
    return { boardMode: mode, boardSeatCount: 0, boardOfDirectors: [] };
  }
  const kept = existing.slice(0, seatCount).map((seat, idx) => ({ ...seat, seat: idx }));
  const next: Array<T | MinimalBoardSeat<null>> = [...kept];
  for (let i = kept.length; i < seatCount; i += 1) {
    next.push({
      seat: i,
      directorCharacterId: null,
      directorName: null,
      termStartTurn: currentTurn,
      termEndTurn: currentTurn + BOARD_TERM_TURNS,
      votesReceived: 0,
      upForElection: false,
    });
  }
  return { boardMode: mode, boardSeatCount: seatCount, boardOfDirectors: next };
}
