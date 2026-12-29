/**
 * Spreads one nationwide presidential vote over a country's regions.
 *
 * The count itself is national, so this never decides anything: it shows where
 * the counted votes sit. Each region's voters lean toward the candidates closest
 * to them, and the table is then balanced until every candidate's regions add up
 * to the exact national count and every region casts its share of the ballots.
 */

export interface RegionVoterGroup {
  /** Share of the region's adults, percent. */
  populationPct: number;
  economicLean: number;
  socialLean: number;
  /** Turnout, percent. */
  turnout: number;
}

export interface NationalVoteRegion {
  id: string;
  name: string;
  population: number;
  groups: readonly RegionVoterGroup[];
}

export interface NationalVoteCandidate {
  id: string;
  economicPosition: number;
  socialPosition: number;
}

export interface RegionalVote {
  id: string;
  name: string;
  votesByCandidate: Record<string, number>;
}

/** How sharply support falls per point of policy distance on the -5..+5 axes. */
const DISTANCE_WEIGHT = 0.35;
const BALANCING_PASSES = 60;

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

/** Split a whole number by weight, handing leftover units to the largest remainders. */
function apportion(total: number, weights: readonly number[]): number[] {
  const weight = sum(weights);
  if (!(weight > 0)) return weights.map((_, i) => (i === 0 ? total : 0));
  const exact = weights.map((w) => (total * w) / weight);
  const whole = exact.map(Math.floor);
  const order = exact
    .map((value, i) => ({ i, rest: value - whole[i] }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  const left = total - sum(whole);
  for (let k = 0; k < left; k++) whole[order[k % order.length].i] += 1;
  return whole;
}

export function spreadNationalVote(input: {
  votes: Readonly<Record<string, number>>;
  candidates: readonly NationalVoteCandidate[];
  regions: readonly NationalVoteRegion[];
}): RegionalVote[] {
  const { regions } = input;
  const candidates = input.candidates.filter((c) => (input.votes[c.id] ?? 0) > 0);
  const totals = candidates.map((c) => Math.round(input.votes[c.id]));
  const cast = sum(totals);
  if (regions.length < 2 || cast <= 0) return [];

  const ballots = regions.map((region) => {
    const turnout = sum(region.groups.map((g) => (g.populationPct / 100) * (g.turnout / 100)));
    return Math.max(0, region.population) * (turnout > 0 ? turnout : 1);
  });
  const castable = sum(ballots);
  if (!(castable > 0)) return [];
  const rowTargets = ballots.map((b) => (b / castable) * cast);

  // Opening guess: each voter group splits by policy distance and national strength.
  const cells = regions.map((region) => {
    const row = candidates.map(() => 0);
    const groups =
      region.groups.length > 0
        ? region.groups
        : [{ populationPct: 100, economicLean: 0, socialLean: 0, turnout: 100 }];
    for (const group of groups) {
      const pull = candidates.map(
        (c, i) =>
          totals[i] *
          Math.exp(
            -DISTANCE_WEIGHT *
              Math.hypot(
                c.economicPosition - group.economicLean,
                c.socialPosition - group.socialLean
              )
          )
      );
      const total = sum(pull);
      if (!(total > 0)) continue;
      const weight = Math.max(0, group.populationPct * group.turnout);
      pull.forEach((value, i) => (row[i] += (weight * value) / total));
    }
    return sum(row) > 0 ? row : [...totals];
  });

  for (let pass = 0; pass < BALANCING_PASSES; pass++) {
    cells.forEach((row, r) => {
      const scale = rowTargets[r] / sum(row);
      row.forEach((value, i) => (row[i] = value * scale));
    });
    candidates.forEach((_, i) => {
      const scale = totals[i] / sum(cells.map((row) => row[i]));
      cells.forEach((row) => (row[i] *= scale));
    });
  }

  const columns = candidates.map((_, i) =>
    apportion(
      totals[i],
      cells.map((row) => row[i])
    )
  );
  return regions.map((region, r) => ({
    id: region.id,
    name: region.name,
    votesByCandidate: Object.fromEntries(candidates.map((c, i) => [c.id, columns[i][r]])),
  }));
}
