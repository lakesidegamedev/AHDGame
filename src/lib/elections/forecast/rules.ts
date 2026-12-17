/** Pure scoring rules for the election forecast league. No database, clock or RNG. */

export type ForecastProbabilities = Record<string, number>;

export interface ForecastEntry {
  probabilities: ForecastProbabilities;
  submittedAtTurn: number;
  submittedAt: Date;
}

export const MAX_FORECAST_FIELDS = 20;
export const MIN_FORECAST_FIELDS = 2;

/**
 * Clamp, drop non-positive fields and normalise to 1. Returns null when the
 * player has not named at least two live candidates.
 */
export function normalizeForecast(input: Record<string, number>): ForecastProbabilities | null {
  const entries = Object.entries(input ?? {})
    .filter(([id, p]) => id.length > 0 && Number.isFinite(p) && p > 0)
    .slice(0, MAX_FORECAST_FIELDS);
  if (entries.length < MIN_FORECAST_FIELDS) return null;
  const max = Math.max(...entries.map(([, probability]) => probability));
  const scaled = entries.map(([id, probability]) => [id, probability / max] as const);
  const total = scaled.reduce((sum, [, probability]) => sum + probability, 0);
  return Object.fromEntries(scaled.map(([id, probability]) => [id, probability / total]));
}

/**
 * Multi-class Brier score over the full field, averaged by field size so a
 * crowded race and a two-way race are comparable. Lower is better.
 *
 * The winner is the only outcome that scores 1; every other named candidate
 * scores 0, and a candidate left out of the forecast is treated as 0. This is
 * why a player cannot farm the board by always picking the favourite: the
 * score rewards the whole distribution, not a single correct name.
 */
export function brierScore(
  probabilities: ForecastProbabilities,
  winnerId: string,
  fieldSize = 0
): number {
  const ids = new Set([...Object.keys(probabilities), winnerId]);
  let sum = 0;
  for (const id of ids) {
    const p = probabilities[id] ?? 0;
    sum += (p - (id === winnerId ? 1 : 0)) ** 2;
  }
  // A short ballot must not buy a better score: divide by the full field, not
  // only the candidates this player chose to name.
  return sum / Math.max(1, ids.size, fieldSize);
}

export interface ForecastResultCandidate {
  id: string;
  totalVotes?: number;
  electoralVotes?: number;
  seatsProjected?: number;
}

/**
 * Winner of a frozen result. Presidential races rank by electoral votes;
 * everything else ranks by projected seats, then raw votes. A tie returns null
 * so a forecast is only scored when the result is unambiguous.
 */
export function winnerFromCandidates(
  candidates: ForecastResultCandidate[],
  presidential = false
): string | null {
  if (candidates.length === 0) return null;
  const score = (c: ForecastResultCandidate) =>
    presidential ? (c.electoralVotes ?? 0) : (c.seatsProjected ?? c.totalVotes ?? 0);
  const ranked = [...candidates].sort((a, b) => score(b) - score(a));
  if (score(ranked[0]) <= 0) return null;
  if (ranked.length > 1 && score(ranked[0]) === score(ranked[1])) return null;
  return ranked[0].id;
}

export interface ForecastStanding {
  characterId: string;
  name: string;
  races: number;
  averageBrier: number;
  bestBrier: number;
}

export function buildForecastLeaderboard(
  scored: { characterId: string; name: string; brier: number }[],
  limit = 10
): ForecastStanding[] {
  const byCharacter = new Map<
    string,
    { name: string; total: number; races: number; best: number }
  >();
  for (const entry of scored) {
    const current = byCharacter.get(entry.characterId) ?? {
      name: entry.name,
      total: 0,
      races: 0,
      best: Number.POSITIVE_INFINITY,
    };
    current.total += entry.brier;
    current.races += 1;
    current.best = Math.min(current.best, entry.brier);
    byCharacter.set(entry.characterId, current);
  }
  return [...byCharacter.entries()]
    .map(([characterId, v]) => ({
      characterId,
      name: v.name,
      races: v.races,
      averageBrier: v.total / v.races,
      bestBrier: v.best,
    }))
    .sort((a, b) => a.averageBrier - b.averageBrier || b.races - a.races)
    .slice(0, Math.max(1, limit));
}
