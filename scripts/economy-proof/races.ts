/** Every race the game has counted votes in. */
import type { Race, Standing } from "./rules/raceRules";
import { pastWorlds, runRows } from "./statistics";

async function table(sql: string, data?: string): Promise<Record<string, unknown>[]> {
  const { columns, rows } = await runRows(sql, data);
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

export async function readRaces(data?: string): Promise<Race[]> {
  const [counts, races] = await Promise.all([table(COUNTS, data), table(RACES, data)]);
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

/** Long enough ago that every race here comes after them. */
const LONG_AGO = 1_000_000;

/** Finished races of worlds that are over. How votes move carried from one world to the next. */
export async function readPastRaces(): Promise<Race[]> {
  const worlds = await Promise.all(pastWorlds().map((data) => readRaces(data)));
  return worlds.flatMap((races, world) =>
    races
      .filter((race) => race.finished)
      .map((race) => ({
        ...race,
        // Its parties are not today's, so they must not be taken to swing together.
        country: `past${world}-${race.country}`,
        endTurn: race.endTurn - LONG_AGO * (world + 1),
      }))
  );
}
