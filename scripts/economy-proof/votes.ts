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
import { percent, readRaces, seatOf } from "./races";
import {
  callRace,
  isSingleSeat,
  LeadRecord,
  leadingParty,
  seatsByParty,
  type Race,
  type RaceCall,
} from "./rules/raceRules";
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

/** Turns of voting to count. What voters think is held still, so a few show the rest. */
const COUNTS = 4;
const LEAST_SURE = 0.8;
/** Before voting opens no chance can be backed by past races, so the gap has to speak. */
const CLOSE_GAP = 0.05;
const MOST_LINES = 40;

/** Game records are keyed by words as well as object ids. */
const byId = (id: string) => ({ _id: id as never });

const clockOf = async (db: Db) => {
  const state = await db
    .collection("gameState")
    .findOne(byId("current"), {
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
  /** Only while votes are being counted. */
  chance: number | null;
  voting: boolean;
}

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
    const [{ turn, live }, past] = await Promise.all([captureVotes(world, say), readRaces()]);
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
    const record = new LeadRecord();
    for (const race of past) if (race.finished && isSingleSeat(race)) record.add(race);
    const called = open.flatMap((election): Called[] => {
      const key = String(election._id);
      const race = raceOf(election, tallies.get(key));
      const isVoting = counting.has(key);
      const full = isVoting ? race : raceOf(election, counted.get(key));
      if (full.standings.length === 0) return [];
      const call = callRace(full);
      const chance = call && isVoting ? record.chance(call) : null;
      return [{ race: full, call, chance, voting: isVoting }];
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
        .flatMap(({ race }) => {
          const party = leadingParty(race);
          return party === null
            ? []
            : [{ race: race.id, party, lastTime: before.get(race.seat) ?? null }];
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

const isClose = ({ call, chance }: Called) =>
  call !== null && (chance === null ? call.lead < CLOSE_GAP : chance < LEAST_SURE);

interface Findings {
  turn: number;
  called: Called[];
  before: Map<string, string>;
  missing: number;
  nameOf: (country: string, party: string) => string;
  marks: ReturnType<typeof voteMarks>;
  seconds: number;
}

function report({ turn, called, before, missing, nameOf, marks, seconds }: Findings): string {
  const chambers = new Map<string, Called[]>();
  for (const one of called) {
    const { country, kind, endTurn } = one.race;
    const key = `${endTurn}|${country} ${kind}`;
    chambers.set(key, [...(chambers.get(key) ?? []), one]);
  }
  const tally = (country: string, counts: ReadonlyMap<string, number>) =>
    [...counts]
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([party, count]) => `${nameOf(country, party)} ${count}`)
      .join(", ");
  const overview = [...chambers.values()]
    .sort((a, b) => a[0].race.endTurn - b[0].race.endTurn || b.length - a.length)
    .map((group) => {
      const { country, kind, endTurn } = group[0].race;
      const single = group.filter((one) => isSingleSeat(one.race));
      const wins = new Map<string, number>();
      for (const { race } of single) {
        const party = leadingParty(race) ?? "none";
        wins.set(party, (wins.get(party) ?? 0) + 1);
      }
      const last = Math.max(...group.map((one) => one.race.standings.at(-1)?.turn ?? 0));
      const seats = seatsByParty(
        group.map((one) => one.race).filter((race) => !isSingleSeat(race)),
        last
      );
      const close = single.filter(isClose).length;
      const changing = group.filter(({ race }) => {
        const held = before.get(race.seat);
        return held !== undefined && held !== leadingParty(race);
      }).length;
      const basis = group.every((one) => one.voting)
        ? "votes so far"
        : group.some((one) => one.voting)
          ? "part votes, part forecast"
          : "forecast";
      const result = tally(country, single.length > 0 ? wins : seats);
      return `| ${country} ${kind} | ${endTurn} | ${group.length} | ${result} | ${single.length > 0 ? close : ""} | ${changing} | ${basis} |`;
    });
  const close = called
    .flatMap(({ race, call, chance, voting }) =>
      call && isSingleSeat(race) ? [{ race, call, chance, voting }] : []
    )
    .sort((a, b) => a.call.lead - b.call.lead);
  const side = (race: Race, call: RaceCall, id: string) =>
    `${nameOf(race.country, race.party.get(id) ?? "none")} ${percent(call.shares.get(id) ?? 0)}%`;
  return [
    `# Elections, from the live game at turn ${turn}`,
    "",
    `No turns were played. It took ${Math.round(seconds)} seconds.`,
    "",
    "| Race | Decided | Races | Who comes first | Too close to call | Changing party | From |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...overview,
    "",
    `Too close to call means a chance under ${LEAST_SURE * 100}%, or a gap under ${CLOSE_GAP * 100} points before voting opens. Single races count wins, chambers count seats.`,
    ...(missing > 0 ? ["", `${missing} open races had no votes to count.`] : []),
    "",
    "## Closest first",
    "",
    "| Race | Ahead | Behind | Gap in points | Chance the leader wins | From |",
    "| --- | --- | --- | --- | --- | --- |",
    ...close
      .slice(0, MOST_LINES)
      .map(
        ({ race, call, chance, voting }) =>
          `| ${race.country} ${race.kind} ${race.region} | ${side(race, call, call.leader)} | ${side(race, call, call.second)} | ${percent(call.lead)} | ${chance === null ? "not known yet" : `${percent(chance)}%`} | ${voting ? `votes, ${percent(call.done)}% done` : "forecast"} |`
      ),
    ...(close.length > MOST_LINES
      ? [`| and ${close.length - MOST_LINES} wider gaps | | | | | |`]
      : []),
    "",
    "## How far to trust this",
    "",
    "During voting, chances come from how often a lead of that size held in past races, and have been marked on them (forecast_scoreboard). Before voting opens the forecast assumes voters, candidates and campaigns stay as they are now. Small gaps can change sides within a few turns.",
    "",
    marks.length === 0
      ? "No forecast made before voting opened has been decided yet, so those are unproven."
      : `Made before voting opened: ${marks.map((mark) => `${mark.turnsAhead} turns ahead, right ${mark.rightPercent}% against ${mark.sameAgainPercent}% for "the same party again" (${mark.races} races on ${mark.electionDays} days, ${mark.grade})`).join(". ")}.`,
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
