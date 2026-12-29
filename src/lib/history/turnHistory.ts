/** Legacy duplicate periods retain the same first-publication meaning as new writes. */
export function uniqueTurnHistory<T extends { turn: number }>(points: readonly T[]): T[] {
  const byTurn = new Map<number, T>();
  for (const point of points) {
    if (Number.isSafeInteger(point?.turn) && point.turn >= 0 && !byTurn.has(point.turn)) {
      byTurn.set(point.turn, point);
    }
  }
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}
