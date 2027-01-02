/**
 * Forecasts of the economy kept from the day they were made, marked once their turns are
 * over. Replays can be flattered by the way a method was chosen. These cannot. Pure.
 */
import type { Scale, Track, View } from "./outlookRules";
import { scoreForecasts, type Score, type ScoredForecast } from "./scoreboardRules";

export interface Call {
  ahead: number;
  who: string;
  now: number;
  expected: number;
  low: number;
  high: number;
}

/** Everything said of one figure from one turn. */
export interface Called {
  figure: string;
  scale: Scale;
  turn: number;
  madeAt: string;
  calls: Call[];
}

export interface CalledScore extends Score {
  /** Share of real figures that landed inside the range given. */
  inside: number;
}

/** Only distances that had earned a forecast at the time are held to it. */
export function callsOf(
  tracks: readonly Track[],
  distances: readonly { ahead: number; earned: boolean; views: readonly (View | null)[] }[]
): Call[] {
  return distances.flatMap(({ ahead, earned, views }) =>
    earned
      ? views.flatMap((view, index) =>
          view
            ? [
                {
                  ahead,
                  who: tracks[index].who,
                  now: view.now,
                  expected: view.expected,
                  low: view.low,
                  high: view.high,
                },
              ]
            : []
        )
      : []
  );
}

export function markCalled(called: readonly Called[], tracks: readonly Track[]): CalledScore[] {
  const real = new Map(tracks.map((track) => [track.who, track.values]));
  const rows = called.flatMap(({ figure, turn, calls }) =>
    calls.flatMap((call): (ScoredForecast & { inside: boolean })[] => {
      const then = real.get(call.who)?.[turn + call.ahead];
      if (then === undefined || !Number.isFinite(then)) return [];
      return [
        {
          metric: `${figure}:${call.who}`,
          from: turn,
          ahead: call.ahead,
          miss: Math.abs(then - call.expected),
          still: Math.abs(then - call.now),
          inside: then >= call.low && then <= call.high,
        },
      ];
    })
  );
  return scoreForecasts(rows).map((score) => {
    const mine = rows.filter((row) => row.ahead === score.ahead);
    return { ...score, inside: mine.filter((row) => row.inside).length / mine.length };
  });
}
