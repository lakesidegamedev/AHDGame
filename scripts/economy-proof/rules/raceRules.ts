/** Races, the count after each turn of voting, and where that count is heading. Pure. */

export interface Standing {
  turn: number;
  votes: ReadonlyMap<string, number>;
  seats: ReadonlyMap<string, number>;
}

export interface Race {
  id: string;
  country: string;
  kind: string;
  region: string;
  /** The same from one election to the next. */
  seat: string;
  endTurn: number;
  finished: boolean;
  party: ReadonlyMap<string, string>;
  /** One for each turn of voting, oldest first. */
  standings: readonly Standing[];
}

export interface RaceCall {
  race: Race;
  turn: number;
  /** Share of the voting already done, from 0 to 1. */
  done: number;
  leader: string;
  second: string;
  /** Expected final share of the vote for everyone running. */
  shares: ReadonlyMap<string, number>;
  /** Expected final gap between the first two, as a share of the vote. */
  lead: number;
}

/** Turns of recent voting that stand for the votes still to come. */
const RECENT = 4;

export const sharesOf = (votes: ReadonlyMap<string, number>): Map<string, number> => {
  const all = [...votes.values()].reduce((sum, count) => sum + count, 0);
  return new Map([...votes].map(([id, count]) => [id, all > 0 ? count / all : 0]));
};

const ranked = (shares: ReadonlyMap<string, number>) =>
  [...shares].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);

export const winnerOf = (race: Race): string | undefined => {
  const last = race.standings.at(-1);
  return race.finished && last ? ranked(last.votes)[0] : undefined;
};

/** The call as it stood at one turn of voting. Null before two candidates have votes. */
export function callRace(race: Race, index = race.standings.length - 1): RaceCall | null {
  const now = race.standings[index];
  const earlier = race.standings[Math.max(0, index - RECENT)];
  if (!now || [...now.votes.values()].filter((count) => count > 0).length < 2) return null;
  const left = Math.max(0, race.endTurn - now.turn);
  const span = now.turn - earlier.turn;
  const expected = new Map(
    [...now.votes].map(([id, count]) => {
      const lately = span > 0 ? Math.max(0, count - (earlier.votes.get(id) ?? 0)) / span : 0;
      return [id, count + lately * left];
    })
  );
  const shares = sharesOf(expected);
  const [leader, second] = ranked(shares);
  const first = race.standings[0].turn;
  return {
    race,
    turn: now.turn,
    done: Math.min(1, (now.turn - first + 1) / (race.endTurn - first + 1)),
    leader,
    second,
    shares,
    lead: (shares.get(leader) ?? 0) - (shares.get(second) ?? 0),
  };
}

/** Several seats are shared out by party, so finishing first in one settles little. */
export const isSingleSeat = (race: Race) => (race.standings.at(-1)?.seats.size ?? 0) === 0;

/** The party that came first, by seats where there are several. */
export function leadingParty(race: Race): string | null {
  const last = race.standings.at(-1);
  if (!last) return null;
  const totals = new Map<string, number>();
  for (const [id, count] of isSingleSeat(race) ? last.votes : last.seats)
    if (isSingleSeat(race)) totals.set(id, count);
    else {
      const party = race.party.get(id) ?? "none";
      totals.set(party, (totals.get(party) ?? 0) + count);
    }
  const first = ranked(totals)[0];
  if (first === undefined) return null;
  return isSingleSeat(race) ? (race.party.get(first) ?? "none") : first;
}

/** Seats by party, added over races of one kind decided on one day. */
export function seatsByParty(races: readonly Race[], turn: number): Map<string, number> {
  const total = new Map<string, number>();
  for (const race of races) {
    const standing = race.standings.findLast((row) => row.turn <= turn);
    for (const [id, seats] of standing?.seats ?? []) {
      const party = race.party.get(id) ?? "unknown";
      total.set(party, (total.get(party) ?? 0) + seats);
    }
  }
  return total;
}
