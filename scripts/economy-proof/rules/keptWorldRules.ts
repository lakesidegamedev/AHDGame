/** Which copies of the live world to keep, so a forecast can start from a past turn. Pure. */

/** An hour of play is a turn, so this is a week of daily copies. */
export const KEEP_DAILY = 7;
/** Older copies thin out to one for each week, up to this many. */
export const KEEP_WEEKLY = 6;
const WEEK = 7 * 24;

const START = "live-";
const END = ".world";

export const keptName = (turn: number) => `${START}${turn}${END}`;

export function keptTurn(name: string): number | null {
  if (!name.startsWith(START) || !name.endsWith(END)) return null;
  const turn = Number(name.slice(START.length, -END.length));
  return Number.isInteger(turn) && turn > 0 ? turn : null;
}

/** Turns to let go of. The newest are all kept, then the oldest copy from each week before them. */
export function turnsToDrop(turns: readonly number[]): number[] {
  const newest = [...new Set(turns)].sort((a, b) => b - a);
  const weeks = new Map<number, number>();
  for (const turn of newest.slice(KEEP_DAILY)) weeks.set(Math.floor(turn / WEEK), turn);
  const weekly = new Set([...weeks.values()].sort((a, b) => b - a).slice(0, KEEP_WEEKLY));
  return newest.slice(KEEP_DAILY).filter((turn) => !weekly.has(turn));
}
