/**
 * Who wins every open race, from the live game as it is now and without playing a turn.
 *
 *   npm run economy:votes -- '{"country": "US"}'
 *
 * Where voting is under way, the count so far is carried to the end. Where it is not, the
 * game's own rules close the primaries and count votes on what voters think today. Each
 * forecast is kept and marked once its races are decided.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MongoClient, type Db, type Document } from "mongodb";
import { z } from "zod";
import { connectLocal, runScript } from "./prove";
import { loadApportionment } from "@/lib/elections/apportionment";
import { allocateElectoralVotes } from "@/lib/turn/electionCalculations";
import {
  endingsOf,
  libraryOf,
  readSeatRules,
  replayFutures,
  ruleHolds,
  widenAt,
  winsOf,
  type SeatRule,
} from "./futures";
import { percent, readPastRaces, readRaces, seatOf } from "./races";
import {
  candidatesOf,
  chamberOdds,
  contestAt,
  dice,
  ENDINGS,
  groupOf,
  learnPast,
  playOut,
  VOTING_TURNS,
  type Contest,
  type Ending,
  type PartyOdds,
  type Past,
} from "./rules/futureRules";
import { callRace, isSingleSeat, leadingParty, type Race, type RaceCall } from "./rules/raceRules";
import { leftOut, VOTE_TABLES } from "./rules/voteCaptureRules";
import { lastWinners, markForecasts, type KeptForecast } from "./rules/voteForecastRules";
import { checkout, folder, readJson, resolveCommit, writeJson } from "./store";
import type { VoteJob } from "./voteWorker";

export const voteSchema = z
  .object({
    /** Such as "US". Leave out for everywhere. */
    country: z.string().max(4).optional(),
    /** Such as "senate" or "commons". */
    kind: z.string().max(40).optional(),
    /** Only races decided within this many turns. */
    within: z.number().int().min(1).max(400).default(100),
    /** Code to run: a branch, commit or "#" and a pull request number. */
    ref: z.string().max(200).default("HEAD"),
    /** gameConfig settings to try. */
    config: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const ELECTORS = "electoral_college";
/** Turns of voting to count. What voters think is held still, so a few show the rest. */
const COUNTS = 4;
const LEAST_SURE = 0.8;
/** Chambers that govern a whole country, where more than half of the seats decides. */
const NATIONAL = new Set([
  "house",
  "senate",
  "commons",
  "shugiin",
  "sangiin",
  "bundestag",
  "caCommons",
  "npcDelegate",
]);
const MOST_LINES = 40;

/** Game records are keyed by words as well as object ids. */
const byId = (id: string) => ({ _id: id as never });

const clockOf = async (db: Db) => {
  const state = await db.collection("gameState").findOne(byId("current"), {
    projection: { currentTurn: 1, isProcessing: 1, processingKind: 1 },
  });
  if (!state) throw new Error("The source world has no game clock");
  return {
    turn: Number(state.currentTurn),
    // The short ticks between turns leave voters, parties and candidates as they were.
    processing: state.isProcessing === true && state.processingKind !== "subhour",
  };
};

const TURN_WAIT_MS = 15 * 60_000;

async function betweenTurns(db: Db, say: (message: string) => void) {
  const until = Date.now() + TURN_WAIT_MS;
  for (let clock = await clockOf(db); ; clock = await clockOf(db)) {
    if (!clock.processing) return clock;
    if (Date.now() > until) throw new Error("The turn has been running for too long. Try again");
    say("Waiting for the live turn to finish");
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
}

/** Copies what the vote reads. The source is only ever read, and only between turns. */
async function captureVotes(
  target: Db,
  say: (message: string) => void
): Promise<{ turn: number; live: string[] }> {
  const uri = process.env.ECONOMY_PROOF_SOURCE_URI;
  if (!uri) throw new Error("Set ECONOMY_PROOF_SOURCE_URI to a read-only connection");
  const client = await MongoClient.connect(uri, {
    readPreference: "secondaryPreferred",
    compressors: ["zlib"],
    // The source can be a slow, shared link away.
    serverSelectionTimeoutMS: 90_000,
    connectTimeoutMS: 60_000,
  });
  try {
    const source = client.db(process.env.ECONOMY_PROOF_SOURCE_DB || "a-house-divided");
    const before = await betweenTurns(source, say);
    say("Copying voters, parties and candidates from the live game");
    const live = (await source.listCollections({}, { nameOnly: true }).toArray()).map(
      (row) => row.name
    );
    const waiting = Object.entries(VOTE_TABLES).filter(([name]) => live.includes(name));
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const [name, { filter = {}, projection }] = next;
          let batch: Document[] = [];
          const flush = async () => {
            if (batch.length > 0)
              await target.collection(name).insertMany(batch, { ordered: false });
            batch = [];
          };
          // Numbers keep their stored type, as the rules expect.
          const cursor = source
            .collection(name)
            .find(filter, { projection, promoteValues: false, batchSize: 2000 });
          for await (const row of cursor) if (batch.push(row) >= 4000) await flush();
          await flush();
        }
      })
    );
    const after = await clockOf(source);
    if (after.processing || after.turn !== before.turn)
      throw new Error("A turn started during the copy. Try again after it");
    return { turn: before.turn, live };
  } finally {
    await client.close();
  }
}

/** A race from the game's own records, with the count after each turn of voting. */
function raceOf(election: Document, tally: Document | undefined): Race {
  const counts = new Map(
    ((tally?.turnSnapshots ?? []) as Document[]).map((count) => [Number(count.turn), count])
  );
  return {
    id: String(election._id),
    country: String(election.countryId),
    kind: String(election.electionType),
    region: String(election.state),
    seat: seatOf(election),
    endTurn: Number(election.endTurn),
    finished: false,
    party: new Map(
      Object.entries((tally?.candidateParties ?? {}) as Record<string, unknown>).map(
        ([id, party]) => [id, String(party)]
      )
    ),
    standings: [...counts.keys()]
      .sort((a, b) => a - b)
      .map((turn) => ({
        turn,
        votes: new Map(Object.entries((counts.get(turn)?.cumulativeVotes ?? {}) as object)),
        seats: new Map(Object.entries((counts.get(turn)?.seatsEstimate ?? {}) as object)),
      })),
  };
}

interface Called {
  race: Race;
  /** Null when only one person is standing. */
  call: RaceCall | null;
  voting: boolean;
  /** Who finishes first most often, how often, and how often the next one does. */
  favourite: { id: string; chance: number; next: number } | null;
  ending: Ending | null;
  widen: number;
}

/** A race before voting opens, from a few counts of what voters think today. */
function contestAhead(race: Race, opens: number, turn: number): Contest | null {
  const last = race.standings[race.standings.length - 1];
  const ids = candidatesOf(race);
  const votes = Float64Array.from(ids, (id) => last.votes.get(id) ?? 0);
  const all = votes.reduce((sum, count) => sum + count, 0);
  if (ids.length < 2 || !(all > 0)) return null;
  return {
    group: groupOf(race),
    party: ids.map((id) => race.party.get(id) ?? "none"),
    now: votes.map((count) => count / all),
    counted: votes.map(() => 0),
    each: all / race.standings.length,
    left: race.endTurn - opens + 1,
    wait: opens - turn,
  };
}

/** The same contest narrowed to one state of a presidential race. */
function contestIn(whole: Contest, race: Race, votes: Record<string, number>): Contest | null {
  const counts = Float64Array.from(candidatesOf(race), (id) => votes[id] ?? 0);
  const all = counts.reduce((sum, count) => sum + count, 0);
  if (!(all > 0)) return null;
  const voting = whole.wait === 0;
  return {
    ...whole,
    now: counts.map((count) => count / all),
    counted: voting ? counts : counts.map(() => 0),
    each: all / race.standings.length,
  };
}

interface Chamber {
  country: string;
  kind: string;
  endTurn: number;
  races: Called[];
  /** After the vote, with the seats that are not up. */
  odds: PartyOdds[];
  /** Seats not being voted on. */
  staying: number;
  unit: "races" | "seats" | "electoral votes";
}

const groupBy = <T>(rows: readonly T[], key: (row: T) => string | number) => {
  const groups = new Map<string | number, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups.values()];
};

const kept = () =>
  readdirSync(folder("votes"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => readJson<KeptForecast>(path.join(folder("votes"), name))!)
    .sort((a, b) => a.madeAt.localeCompare(b.madeAt));

export const voteMarks = (races: readonly Race[]) =>
  markForecasts(kept(), races).map((mark) => ({
    turnsAhead: mark.ahead,
    grade: mark.grade,
    rightPercent: percent(mark.right),
    sameAgainPercent: percent(mark.sameAgain),
    saidPercent: mark.said === null ? null : percent(mark.said),
    happenedPercent: mark.happened === null ? null : percent(mark.happened),
    chambers: mark.chambers,
    chambersSaidPercent: mark.chambersSaid === null ? null : percent(mark.chambersSaid),
    chambersHappenedPercent: mark.chambersHappened === null ? null : percent(mark.chambersHappened),
    races: mark.races,
    electionDays: mark.electionDays,
  }));

export async function forecastVotes(input: unknown, say: (message: string) => void = () => {}) {
  const wanted = voteSchema.parse(input);
  const started = Date.now();
  const commit = resolveCommit(wanted.ref);
  const source = checkout(commit);
  const id = randomUUID().slice(0, 12);
  const out = path.join(folder("arms"), `votes-${id}.json`);
  const client = await connectLocal();
  const world = client.db(`econproof_votes_${id}`);
  try {
    const [{ turn, live }, past, pastRaces, seatRules] = await Promise.all([
      captureVotes(world, say),
      readRaces(),
      readPastRaces(),
      readSeatRules(),
    ]);
    if (Object.keys(wanted.config).length > 0)
      await world.collection("gameConfig").updateOne(byId("default"), { $set: wanted.config });
    const open = (await world.collection("elections").find({ status: "active" }).toArray()).filter(
      (race) =>
        race.endTurn > turn &&
        race.endTurn <= turn + wanted.within &&
        (!wanted.country || race.countryId === wanted.country) &&
        (!wanted.kind || race.electionType === wanted.kind)
    );
    const tallies = new Map(
      (
        await world
          .collection("electionVoteTallies")
          .find({ electionId: { $in: open.map((race) => race._id) } })
          .toArray()
      ).map((tally) => [String(tally.electionId), tally])
    );
    const voting = open.filter((race) => tallies.get(String(race._id))?.turnSnapshots?.length > 0);
    const counting = new Set(voting.map((race) => String(race._id)));
    const groups = new Map<number, VoteJob["groups"][number]>();
    for (const race of open) {
      if (counting.has(String(race._id)) || !(race.primaryEndTurn > turn)) continue;
      const group: VoteJob["groups"][number] = groups.get(race.primaryEndTurn) ?? {
        primaryEndTurn: race.primaryEndTurn,
        primaryEndTime: new Date(race.primaryEndTime).toISOString(),
        races: [],
      };
      group.races.push(String(race._id));
      groups.set(race.primaryEndTurn, group);
    }
    let ahead: Document[] = [];
    if (groups.size > 0) {
      say("Closing the primaries and counting votes");
      // Notes every table the rules read, so a new one cannot be missed without a word.
      await world.createCollection("system.profile", { capped: true, size: 64_000_000 });
      await world.command({ profile: 2 });
      const job: VoteJob = {
        database: world.databaseName,
        groups: [...groups.values()].sort((a, b) => a.primaryEndTurn - b.primaryEndTurn),
        counts: COUNTS,
        out,
      };
      await runScript("voteWorker.ts", source, job, path.join(folder("logs"), `votes-${id}.log`));
      await world.command({ profile: 0 });
      const read = (await world
        .collection("system.profile")
        .distinct("ns", { op: { $in: ["query", "command"] } })) as string[];
      const missing = leftOut(
        read.map((name) => name.slice(world.databaseName.length + 1)),
        live
      );
      if (missing.length > 0)
        throw new Error(
          `The vote now also reads ${missing.join(", ")}. Add it to voteCaptureRules.ts`
        );
      ahead = JSON.parse(readFileSync(out, "utf8")) as Document[];
    }
    const counted = new Map(ahead.map((tally) => [String(tally.electionId), tally]));
    say("Playing out how votes could still move");
    const races = libraryOf(past, pastRaces);
    const marks = replayFutures(past, races, seatRules);
    const learned = new Map<number, Past | null>();
    const standing = open.flatMap((election) => {
      const key = String(election._id);
      const voting = counting.has(key);
      const tally = voting ? tallies.get(key) : counted.get(key);
      const race = raceOf(election, tally);
      if (race.standings.length === 0) return [];
      const contest = voting
        ? contestAt(race, race.standings.length - 1)
        : contestAhead(race, Number(election.primaryEndTurn), turn);
      const from = voting ? VOTING_TURNS - 1 - (race.endTurn - race.standings.at(-1)!.turn) : 0;
      return [{ election, tally, race, voting, contest, from: Math.max(0, from) }];
    });
    const played = new Map<string, { ending: Ending; widen: number }>();
    const byState = new Map<string, { unit: string; ending: Ending }[]>();
    for (const group of groupBy(standing, (one) => one.from)) {
      const { from } = group[0];
      if (!learned.has(from)) learned.set(from, learnPast(races, from));
      const library = learned.get(from);
      if (!library) continue;
      const rows = group.flatMap(({ election, tally, race, contest }) => {
        if (!contest) return [];
        const units =
          election.electionType === "president" && election.usPresidentialMethod === ELECTORS
            ? Object.entries((tally?.totalVotesByUnit ?? {}) as Record<string, object>)
            : [];
        return [
          { race, contest, unit: null },
          ...units.flatMap(([unit, votes]) => {
            const inState = contestIn(contest, race, votes as Record<string, number>);
            return inState ? [{ race, contest: inState, unit }] : [];
          }),
        ];
      });
      const endings = playOut(
        rows.map((row) => row.contest),
        library,
        dice(turn)
      );
      rows.forEach(({ race, unit }, i) => {
        if (unit === null) played.set(race.id, { ending: endings[i], widen: widenAt(marks, from) });
        else byState.set(race.id, [...(byState.get(race.id) ?? []), { unit, ending: endings[i] }]);
      });
    }
    const called = standing.map(({ race, voting }): Called => {
      const { ending = null, widen = 1 } = played.get(race.id) ?? {};
      const [first, second] =
        ending && isSingleSeat(race)
          ? [...winsOf(race, ending, widen)].sort((a, b) => b[1] - a[1])
          : [];
      const favourite = first ? { id: first[0], chance: first[1], next: second?.[1] ?? 0 } : null;
      return { race, call: callRace(race), voting, favourite, ending, widen };
    });
    const rules = new Map<string, SeatRule>();
    for (const { race, election } of standing) {
      const rule = {
        seats: Number(election.totalSeats),
        method: election.allocationMethod as SeatRule["method"],
      };
      if (!isSingleSeat(race) && ruleHolds(race, rule)) rules.set(race.id, rule);
    }
    const state = await world.collection("gameState").findOne(byId("current"));
    const { electoralVoteUnits } = await loadApportionment(
      world,
      state?.preset,
      state?.currentYear
    );
    const officials = await world.collection("electedOfficials").find({}).toArray();
    const electionOf = new Map(standing.map(({ race, election }) => [race.id, election]));
    const oddsOf = (races: readonly Called[], staying?: ReadonlyMap<string, number>) => {
      const ready = races.flatMap(({ race, ending, widen }) =>
        ending ? [{ race, ending, widen }] : []
      );
      return ready.length > 0 ? chamberOdds(endingsOf(ready, rules), staying) : [];
    };
    const chambers = groupBy(
      called,
      ({ race }) => `${race.endTurn}|${race.country}|${race.kind}`
    ).map((races): Chamber => {
      const { country, kind, endTurn, id, party } = races[0].race;
      const about = { country, kind, endTurn, races };
      const states = byState.get(id);
      if (states) {
        const ids = candidatesOf(races[0].race);
        const endings = Array.from({ length: ENDINGS }, (_, index) => {
          const votes = Object.fromEntries(
            states.map(({ unit, ending }) => {
              const count = ending(index, races[0].widen);
              return [unit, Object.fromEntries(ids.map((one, i) => [one, count[i]]))];
            })
          );
          const electors = Object.entries(allocateElectoralVotes(votes, electoralVoteUnits));
          return new Map(electors.map(([one, count]) => [party.get(one) ?? "none", count]));
        });
        return { ...about, odds: chamberOdds(endings), staying: 0, unit: "electoral votes" };
      }
      const staying = seatsNotUp(officials, electionOf.get(id)!);
      return {
        ...about,
        odds: oddsOf(races, staying),
        staying: [...staying.values()].reduce((sum, seats) => sum + seats, 0),
        unit: isSingleSeat(races[0].race) && !NATIONAL.has(kind) ? "races" : "seats",
      };
    });
    const before = lastWinners(past, turn);
    const plain = Object.keys(wanted.config).length === 0 && wanted.ref === "HEAD";
    const forecast: KeptForecast = {
      madeAt: new Date().toISOString(),
      turn,
      commit,
      plain,
      calls: called
        .filter((one) => !one.voting)
        .flatMap(({ race, favourite }) => {
          const lastTime = before.get(race.seat) ?? null;
          if (favourite)
            return {
              race: race.id,
              party: race.party.get(favourite.id) ?? "none",
              lastTime,
              chance: favourite.chance,
            };
          const party = leadingParty(race);
          return party === null ? [] : { race: race.id, party, lastTime };
        }),
      // Marked against the seats that were up, which is all a result can show.
      chambers: chambers
        .filter(
          ({ races, unit }) => unit !== "electoral votes" && races.every((one) => !one.voting)
        )
        .flatMap(({ country, kind, endTurn, races }) => {
          const odds = races.length > 1 ? oddsOf(races) : [];
          if (odds.length === 0) return [];
          const top = odds.reduce((best, one) => (one.most > best.most ? one : best));
          return { country, kind, endTurn, party: top.party, chance: top.most };
        }),
    };
    if (forecast.calls.length > 0)
      writeJson(
        path.join(folder("votes"), `${String(turn).padStart(6, "0")}-${id}.json`),
        forecast
      );
    const parties = new Map(
      (await world.collection("politicalParties").find({}).toArray()).map((party) => [
        `${party.countryId}|${party.sequentialId}`,
        String(party.abbreviation ?? party.name ?? party.sequentialId),
      ])
    );
    return report({
      turn,
      called,
      chambers,
      fixed: called.filter(({ race }) => !isSingleSeat(race) && !rules.has(race.id)).length,
      before,
      missing: open.length - called.length,
      nameOf: (country, party) => parties.get(`${country}|${party}`) ?? party,
      marks: voteMarks(past),
      seconds: (Date.now() - started) / 1000,
    });
  } finally {
    rmSync(out, { force: true });
    await world.dropDatabase();
    await client.close();
  }
}

/** Seats of a chamber that other classes hold, so this vote leaves them alone. */
function seatsNotUp(officials: readonly Document[], election: Document): Map<string, number> {
  const seats = new Map<string, number>();
  const field = ["senateClass", "chamberClass"].find((name) => Number.isFinite(election[name]));
  if (!field) return seats;
  for (const one of officials) {
    const same = one.officeType === election.electionType && one.countryId === election.countryId;
    if (!same || one[field] === election[field] || !one.party) continue;
    const party = String(one.party);
    seats.set(party, (seats.get(party) ?? 0) + Number(one.seatsHeld ?? 1));
  }
  return seats;
}

interface Findings {
  turn: number;
  called: Called[];
  chambers: Chamber[];
  before: Map<string, string>;
  missing: number;
  /** Races whose seats could not be worked out again, so they are held as they are. */
  fixed: number;
  nameOf: (country: string, party: string) => string;
  marks: ReturnType<typeof voteMarks>;
  seconds: number;
}

/** Two chances this close are a coin toss, whoever is named first. */
const EVEN = 0.15;
/** Chances this small, or parties this minor, only add clutter. */
const WORTH_SAYING = 0.05;
const MOST_PARTIES = 5;

/** Nothing is certain when only so many endings were drawn. */
const chanceText = (chance: number) =>
  chance > 0.99 ? "over 99%" : chance < 0.01 ? "under 1%" : `${Math.round(100 * chance)}%`;

function report(found: Findings): string {
  const { turn, called, chambers, before, missing, fixed, nameOf, marks, seconds } = found;
  const chances = (country: string, odds: readonly PartyOdds[], pick: "most" | "majority") => {
    const worth = odds.filter((one) => one[pick] >= WORTH_SAYING).sort((a, b) => b[pick] - a[pick]);
    const said = worth.map((one) => `${nameOf(country, one.party)} ${chanceText(one[pick])}`);
    const nobody = 1 - odds.reduce((sum, one) => sum + one[pick], 0);
    if (pick === "majority" && nobody >= WORTH_SAYING) said.push(`nobody ${chanceText(nobody)}`);
    return said.join(", ");
  };
  const overview = [...chambers]
    .sort((a, b) => a.endTurn - b.endTurn || b.races.length - a.races.length)
    .map(({ country, kind, endTurn, races, odds, staying, unit }) => {
      const sizeable = odds.filter((one) => one.high > 0).slice(0, MOST_PARTIES);
      const expected = sizeable
        .map(
          ({ party, seats, low, high }) => `${nameOf(country, party)} ${seats} (${low} to ${high})`
        )
        .join(", ");
      const changing = races.filter(({ race, favourite }) => {
        const held = before.get(race.seat);
        const next = favourite ? (race.party.get(favourite.id) ?? "none") : leadingParty(race);
        return held !== undefined && held !== next;
      }).length;
      const voting = races.filter((one) => one.voting).length;
      const basis =
        voting === races.length ? "votes so far" : voting > 0 ? "part votes" : "before voting";
      const decides = unit === "electoral votes" || NATIONAL.has(kind);
      const up = staying > 0 ? `${races.length}, ${staying} seats stay` : `${races.length}`;
      return `| ${country} ${kind} | ${endTurn} | ${up} | ${expected || "no contest"} ${expected ? unit : ""} | ${chances(country, odds, "most")} | ${decides ? chances(country, odds, "majority") : ""} | ${changing} | ${basis} |`;
    });
  const close = called
    .flatMap(({ race, call, favourite, voting }) =>
      call && favourite && favourite.chance < LEAST_SURE ? [{ race, call, favourite, voting }] : []
    )
    .sort((a, b) => a.favourite.chance - b.favourite.chance);
  const side = (race: Race, call: RaceCall, id: string) =>
    `${nameOf(race.country, race.party.get(id) ?? "none")} ${percent(call.shares.get(id) ?? 0)}%`;
  const favoured = (race: Race, { id, chance, next }: NonNullable<Called["favourite"]>) =>
    chance - next < EVEN
      ? "even"
      : `${nameOf(race.country, race.party.get(id) ?? "none")} ${chanceText(chance)}`;
  const ahead = called.some((one) => !one.voting);
  return [
    `# Elections, from the live game at turn ${turn}`,
    "",
    `${ENDINGS} possible endings of ${called.length} races, without playing a turn. It took ${Math.round(seconds)} seconds.`,
    "",
    "| Race | Decided | Races | Expected, with 80% range | Chance of most | Chance of a majority | Changing party | From |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...overview,
    "",
    "Seats include those not being voted on. Majority means more than half.",
    ...(missing > 0 ? ["", `${missing} open races had no votes to count.`] : []),
    ...(fixed > 0
      ? ["", `${fixed} races keep today's seats, as their rule could not be repeated.`]
      : []),
    "",
    "## Too close to call",
    "",
    "| Race | Ahead now | Behind | Gap in points | Favourite | From |",
    "| --- | --- | --- | --- | --- | --- |",
    ...close
      .slice(0, MOST_LINES)
      .map(
        ({ race, call, favourite, voting }) =>
          `| ${race.country} ${race.kind} ${race.region} | ${side(race, call, call.leader)} | ${side(race, call, call.second)} | ${percent(call.lead)} | ${favoured(race, favourite)} | ${voting ? `votes, ${percent(call.done)}% done` : "before voting"} |`
      ),
    ...(close.length > MOST_LINES ? [`| and ${close.length - MOST_LINES} more | | | | | |`] : []),
    "",
    "## How far to trust this",
    "",
    "Endings are drawn from how votes moved in past races. During voting, chances and ranges were checked on every past election day (forecast_scoreboard).",
    ...(ahead
      ? [
          "",
          marks.length === 0
            ? "Before voting opens the same movements are stretched over the wait. That size fits how far parties moved between past elections, but no such forecast has been decided yet, so treat those chances as estimates. New candidates, campaigns and events can still change them."
            : `Made before voting opened: ${marks.map((mark) => `${mark.turnsAhead} turns ahead, right ${mark.rightPercent}% against ${mark.sameAgainPercent}% for "the same party again" (${mark.races} races on ${mark.electionDays} days, ${mark.grade})`).join(". ")}.`,
        ]
      : []),
  ].join("\n");
}

if (process.argv[1]?.endsWith("votes.ts")) {
  const [request, directory] = process.argv.slice(2);
  const text =
    request?.trim().startsWith("{") || !request ? request : readFileSync(request, "utf8");
  const state = (value: object) =>
    directory && writeJson(path.join(directory, "state.json"), { pid: process.pid, ...value });
  forecastVotes(JSON.parse(text || "{}"), (message) => state({ status: "running", message })).then(
    (answer) => {
      if (directory) writeFileSync(path.join(directory, "report.md"), answer);
      else console.log(answer);
      state({ status: "done" });
      process.exit(0);
    },
    (error) => {
      console.error(error);
      state({ status: "failed", message: error instanceof Error ? error.message : String(error) });
      process.exit(1);
    }
  );
}
