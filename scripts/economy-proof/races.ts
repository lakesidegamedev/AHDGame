/** Every race the game has counted votes in, and how well calls on them would have done. */
import {
  checkOdds,
  isSingleSeat,
  replayRaces,
  seatMisses,
  type Race,
  type Standing,
} from "./rules/raceRules";
import { runRows } from "./statistics";

async function table(sql: string): Promise<Record<string, unknown>[]> {
  const { columns, rows } = await runRows(sql);
  return rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]])));
}

/** One row for each race and turn, with the count as one JSON list. */
const COUNTS = `SELECT race, turn,
    CAST(to_json(list(json_array(candidate, party, votes, seats))) AS VARCHAR) AS count
  FROM raceVotes GROUP BY race, turn ORDER BY race, turn`;
const RACES = `SELECT id, countryId, electionType, state, seatId, endTurn, status FROM elections
  WHERE id IN (SELECT race FROM raceVotes)`;

type Count = [string, string | null, number | null, number | null];

export const seatOf = (row: Record<string, unknown>) =>
  String(row.seatId ?? `${row.countryId}|${row.electionType}|${row.state}`);

export async function readRaces(): Promise<Race[]> {
  const [counts, races] = await Promise.all([table(COUNTS), table(RACES)]);
  const about = new Map(races.map((row) => [String(row.id), row]));
  const built = new Map<string, { standings: Standing[]; party: Map<string, string> }>();
  for (const row of counts) {
    const id = String(row.race);
    const race = built.get(id) ?? { standings: [], party: new Map<string, string>() };
    built.set(id, race);
    const votes = new Map<string, number>();
    const seats = new Map<string, number>();
    for (const [candidate, party, total, won] of JSON.parse(String(row.count)) as Count[]) {
      race.party.set(candidate, party ?? "none");
      votes.set(candidate, total ?? 0);
      if (won !== null) seats.set(candidate, won);
    }
    race.standings.push({ turn: Number(row.turn), votes, seats });
  }
  return [...built].flatMap(([id, race]) => {
    const row = about.get(id);
    if (!row) return [];
    const endTurn = Number(row.endTurn);
    return {
      id,
      country: String(row.countryId),
      kind: String(row.electionType),
      region: String(row.state),
      seat: seatOf(row),
      endTurn,
      // A race cut short or still open has no result to learn from.
      finished: row.status === "resolved" && race.standings.at(-1)?.turn === endTurn,
      ...race,
    };
  });
}

export const percent = (value: number) => Number((value * 100).toFixed(1));

/** How calls made during the voting have done on races already decided. */
export function raceMarks(races: readonly Race[]) {
  const calls = replayRaces(races.filter(isSingleSeat));
  const average = (pick: (call: (typeof calls)[number]) => number) =>
    calls.length === 0 ? 0 : calls.reduce((sum, call) => sum + pick(call), 0) / calls.length;
  return {
    what: "Races with one winner, called at every turn of their voting from races already over by then",
    racesCalled: new Set(calls.map((call) => call.race)).size,
    electionDays: new Set(calls.map((call) => call.endTurn)).size,
    rightPercent: percent(average((call) => Number(call.right))),
    voteShareMissPoints: percent(average((call) => call.miss)),
    missOfCountAsItStood: percent(average((call) => call.still)),
    whenItSaid: checkOdds(calls).map((row) => ({
      saidPercent: percent(row.said),
      happenedPercent: percent(row.happened),
      races: row.races,
      electionDays: row.electionDays,
    })),
    seatTotals: seatMisses(races).map((row) => ({
      votingDonePercent: percent(row.done),
      usualMissPercentOfSeats: percent(row.usual),
      nineInTenWithinPercentOfSeats: percent(row.nineInTen),
      biggestPartyStayedBiggestPercent: percent(row.biggestHeld),
      chambers: row.chambers,
    })),
  };
}
