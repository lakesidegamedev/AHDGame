/** Check every stored turn, including older series whose final element is out of order. */
export function turnHistoryAlreadyPublished(path: string, turn: number) {
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error("Invalid turn history boundary");
  return { $gte: [{ $ifNull: [{ $max: `$${path}.turn` }, -1] }, turn] };
}

/** The first committed point owns a period; stale or repeated publications cannot reprice it. */
export function appendTurnHistory<T extends { turn: number }>(
  path: string,
  point: T,
  cap: number
): Record<string, unknown> {
  if (!Number.isSafeInteger(cap) || cap < 1) throw new Error("Invalid turn history boundary");
  const series = { $ifNull: [`$${path}`, []] };
  return {
    $cond: [
      turnHistoryAlreadyPublished(path, point.turn),
      series,
      { $slice: [{ $concatArrays: [series, { $literal: [point] }] }, -cap] },
    ],
  };
}

/** Legacy duplicate periods retain the same first-publication meaning as new writes. */
export function uniqueTurnHistory<T extends { turn: number }>(points: readonly T[]): T[] {
  const byTurn = new Map<number, T>();
  for (const point of points)
    if (Number.isSafeInteger(point?.turn) && point.turn >= 0 && !byTurn.has(point.turn))
      byTurn.set(point.turn, point);
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn);
}
