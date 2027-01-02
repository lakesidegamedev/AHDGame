/**
 * Pulls the live world's history into flat tables for statistics. Read only.
 *
 *   npm run economy:data [-- firms goods ...]
 *
 * Only ids and figures are copied: no names, accounts, messages or individual ballots.
 */
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { MongoClient, type Db, type Document } from "mongodb";
import { pullGameTables, TABLE_NAMES } from "./gameTables";
import { folder } from "./store";

type Cell = string | number | boolean | null | undefined;
type Row = Record<string, Cell>;

interface Dataset {
  about: string;
  /** Turns per file. Null means one small table, replaced on every pull. */
  perFile: number | null;
  read: (db: Db, from: number, to: number) => AsyncIterable<Row>;
}

const text = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);
const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

async function* shareholders(db: Db): AsyncIterable<Row> {
  const kinds = [
    ["company", "corporationId"],
    ["player", "characterId"],
    ["player", "imperialCharacterId"],
    ["npp", "nppId"],
    ["fund", "fundId"],
  ] as const;
  const cursor = db
    .collection("corporations")
    .find({}, { projection: { shareholders: 1, totalShares: 1 } });
  for await (const { _id, shareholders: holders, totalShares } of cursor)
    for (const row of (holders ?? []) as Record<string, unknown>[]) {
      const [kind, field] = kinds.find(([, name]) => row[name]) ?? ["other", ""];
      const shares = number(row.shares);
      yield {
        firm: String(_id),
        holderKind: kind,
        holder: text(row[field]),
        shares,
        ofCompany: shares !== null && totalShares > 0 ? shares / totalShares : null,
      };
    }
}

async function* firms(db: Db, from: number, to: number): AsyncIterable<Row> {
  const kinds = new Map(
    (
      await db
        .collection("corporations")
        .find({}, { projection: { type: 1, countryId: 1, isNationalized: 1, isPrivate: 1 } })
        .toArray()
    ).map((row) => [String(row._id), row])
  );
  const figures = [
    "revenue",
    "income",
    "totalCosts",
    "headcount",
    "liquidCapital",
    "marketCap",
    "sharePrice",
    "dividendRate",
    "creditComposite",
    "brandLoyalty",
    "averageQuality",
    "logisticsStrength",
    "marketingStrength",
    "rdScore",
    "fxRateAtWrite",
  ];
  const costs = ["wages", "inputs", "maintenance", "managementOverhead", "freight", "budgets"];
  const cursor = db.collection("corporationHistory").find(
    { turn: { $gte: from, $lte: to } },
    {
      projection: Object.fromEntries([
        ["_id", 0],
        ["turn", 1],
        ["corporationId", 1],
        ...figures.map((name) => [name, 1]),
        ...costs.map((name) => [`costBreakdown.${name}`, 1]),
      ]),
      batchSize: 5000,
    }
  );
  for await (const row of cursor) {
    const id = String(row.corporationId);
    const kind = kinds.get(id);
    yield {
      turn: row.turn,
      firm: id,
      country: text(kind?.countryId),
      sector: text(kind?.type),
      nationalized: kind ? kind.isNationalized === true : null,
      private: kind ? kind.isPrivate === true : null,
      ...Object.fromEntries(figures.map((name) => [name, number(row[name])])),
      ...Object.fromEntries(
        costs.map((name) => [`cost_${name}`, number(row.costBreakdown?.[name])])
      ),
    };
  }
}

async function* goods(db: Db, from: number, to: number): AsyncIterable<Row> {
  const cursor = db.collection("producerMarketOutcomes").find(
    { turn: { $gte: from, $lte: to } },
    {
      projection: Object.fromEntries([
        ["turn", 1],
        ["clearingPrices", 1],
        ...[
          "countryId",
          "commodity",
          "supply",
          "imports",
          "exports",
          "requested",
          "funded",
          "filled",
        ].map((name) => [`books.${name}`, 1]),
        ["books.requestedBy.households", 1],
        ["books.filledBy.households", 1],
        ["books.requestedBy.company", 1],
        ["books.filledBy.company", 1],
      ]),
      batchSize: 10,
    }
  );
  for await (const doc of cursor)
    for (const book of (doc.books ?? []) as Document[])
      yield {
        turn: doc.turn,
        country: book.countryId,
        good: book.commodity,
        price: number(doc.clearingPrices?.[book.commodity]),
        supply: number(book.supply),
        imports: number(book.imports),
        exports: number(book.exports),
        requested: number(book.requested),
        funded: number(book.funded),
        filled: number(book.filled),
        household_requested: number(book.requestedBy?.households),
        household_filled: number(book.filledBy?.households),
        company_requested: number(book.requestedBy?.company),
        company_filled: number(book.filledBy?.company),
      };
}

async function* money(db: Db, from: number, to: number): AsyncIterable<Row> {
  for await (const row of db
    .collection("moneySupplySnapshots")
    .find(
      { turn: { $gte: from, $lte: to } },
      { projection: { _id: 0, bankId: 0, createdAt: 0 } }
    )) {
    const { countryId, currencyCode, turn, ...rest } = row;
    yield {
      turn,
      country: text(countryId),
      currency: text(currencyCode),
      ...Object.fromEntries(
        Object.entries(rest).flatMap(([key, value]) =>
          typeof value === "number" ? [[key, number(value)]] : []
        )
      ),
    };
  }
}

async function* macro(db: Db, from: number, to: number): AsyncIterable<Row> {
  const cursor = db.collection("macroTelemetry").find(
    { turn: { $gte: from, $lte: to } },
    {
      projection: { _id: 0, turn: 1, country: 1, region: 1, metric: 1, value: 1 },
      batchSize: 5000,
    }
  );
  for await (const row of cursor)
    yield {
      turn: row.turn,
      country: text(row.country),
      region: text(row.region),
      metric: text(row.metric),
      value: number(row.value),
    };
}

/** One row per candidate in each decided public race. */
async function* candidates(db: Db): AsyncIterable<Row> {
  const races = new Map(
    (
      await db
        .collection("elections")
        .find(
          { status: "resolved" },
          {
            projection: {
              electionType: 1,
              countryId: 1,
              state: 1,
              cycle: 1,
              electionYear: 1,
              totalSeats: 1,
              startTurn: 1,
              endTurn: 1,
            },
          }
        )
        .toArray()
    ).map((row) => [String(row._id), row])
  );
  const runners = new Map<string, Document>();
  for await (const row of db.collection("electionCandidates").find(
    {},
    {
      projection: { electionId: 1, characterId: 1, nppId: 1, isNPP: 1, support: 1, party: 1 },
    }
  )) {
    runners.set(`${row.electionId}|${row._id}`, row);
    if (row.characterId) runners.set(`${row.electionId}|${row.characterId}`, row);
    if (row.nppId) runners.set(`${row.electionId}|${row.nppId}`, row);
  }
  for await (const tally of db.collection("electionVoteTallies").find(
    { finalized: true },
    {
      projection: { electionId: 1, totalVotes: 1, candidateParties: 1, turnSnapshots: 1 },
    }
  )) {
    const race = races.get(String(tally.electionId));
    if (!race) continue;
    const votes = Object.entries((tally.totalVotes ?? {}) as Record<string, number>).sort(
      (a, b) => b[1] - a[1]
    );
    const all = votes.reduce((sum, [, count]) => sum + count, 0);
    if (!(all > 0)) continue;
    const snapshots = (tally.turnSnapshots ?? []) as Document[];
    for (const [rank, [id, count]] of votes.entries()) {
      const runner = runners.get(`${tally.electionId}|${id}`);
      yield {
        turn: number(race.endTurn),
        race: String(tally.electionId),
        kind: text(race.electionType),
        country: text(race.countryId),
        region: text(race.state),
        year: number(race.electionYear),
        cycle: number(race.cycle),
        seats: number(race.totalSeats),
        field: votes.length,
        candidate: id,
        party: text(tally.candidateParties?.[id] ?? runner?.party),
        npp: runner ? runner.isNPP === true : null,
        support: number(runner?.support),
        votes: count,
        share: count / all,
        rank: rank + 1,
        first_share: number(snapshots[0]?.sharesPct?.[id]),
      };
    }
  }
}

/** The count in every race after each turn of voting. */
async function* raceVotes(db: Db, from: number, to: number): AsyncIterable<Row> {
  const races = await db
    .collection("elections")
    .find({ endTurn: { $gte: from }, startTurn: { $lte: to } }, { projection: { _id: 1 } })
    .toArray();
  const cursor = db
    .collection("electionVoteTallies")
    .find(
      { electionId: { $in: races.map((race) => race._id) } },
      {
        projection: {
          electionId: 1,
          candidateParties: 1,
          "turnSnapshots.turn": 1,
          "turnSnapshots.cumulativeVotes": 1,
          "turnSnapshots.seatsEstimate": 1,
        },
      }
    )
    .batchSize(200);
  for await (const tally of cursor) {
    // Votes can be counted in two parts of a turn. The later one holds the whole turn.
    const counts = new Map(
      ((tally.turnSnapshots ?? []) as Document[]).map((count) => [count.turn, count])
    );
    for (const count of counts.values()) {
      if (!(count.turn >= from && count.turn <= to)) continue;
      const votes = (count.cumulativeVotes ?? {}) as Record<string, number>;
      for (const [id, total] of Object.entries(votes))
        yield {
          turn: number(count.turn),
          race: String(tally.electionId),
          candidate: id,
          party: text(tally.candidateParties?.[id]),
          votes: number(total),
          seats: number(count.seatsEstimate?.[id]),
        };
    }
  }
}

/** How each AI politician was pulled on a bill, and how they voted. */
async function* legislature(db: Db): AsyncIterable<Row> {
  for await (const row of db.collection("nppVotePredictions").find(
    {},
    {
      projection: {
        billId: 1,
        nppId: 1,
        computedAtTurn: 1,
        forces: 1,
        resolvedVote: 1,
        verdict: 1,
      },
    }
  ))
    yield {
      turn: number(row.computedAtTurn),
      bill: String(row.billId),
      npp: String(row.nppId),
      ideology: number(row.forces?.ideology),
      whip: number(row.forces?.whip),
      district: number(row.forces?.district),
      donors: number(row.forces?.donors),
      predicted: text(row.verdict),
      vote: text(row.resolvedVote),
    };
}

/** Capacity already ordered and not yet standing, one row per order. */
export async function* buildOrders(db: Db, readAt: number): AsyncIterable<Row> {
  const cursor = db
    .collection("corporateSectors")
    .find(
      { "buildQueue.0": { $exists: true } },
      { projection: { buildQueue: 1, capitalStock: 1, sectorType: 1, strategyId: 1, countryId: 1 } }
    );
  for await (const plant of cursor)
    for (const order of plant.buildQueue as Document[])
      yield {
        id: String(plant._id),
        readAt,
        industry: plant.sectorType,
        recipe: order.strategyId ?? plant.strategyId ?? "standard",
        country: plant.countryId,
        size: number(plant.capitalStock) ?? 0,
        units: number(order.unitsOrdered) ?? 0,
        // A conversion with no material budget buys nothing, whatever was paid for it.
        cost: order.materialBudgetAnchor === 0 ? 0 : (number(order.costPaidAnchor) ?? 0),
        startTurn: number(order.startTurn),
        onlineTurn: number(order.onlineTurn),
        base: number(order.deliveryBaseFraction) ?? 0,
        delivered:
          order.capexMode === "material_v1" && order.unitsOrdered > 0
            ? (number(order.unitsDelivered) ?? 0) / order.unitsOrdered
            : null,
      };
}

const DATASETS: Record<string, Dataset> = {
  firms: {
    about: "Every company, every turn: revenue, income, costs, staff, cash, credit, share price.",
    perFile: 50,
    read: firms,
  },
  goods: {
    about: "Every good in every country, every turn: orders, deliveries, trade and world price.",
    perFile: 50,
    read: goods,
  },
  money: {
    about: "Money by holder in every currency, every turn, with credit and bonds outstanding.",
    perFile: 200,
    read: money,
  },
  macro: {
    about: "GDP and population by country and region over time, one figure per row.",
    perFile: 200,
    read: macro,
  },
  candidates: {
    about: "Every candidate in every decided race: votes, share, rank, party, player or AI.",
    perFile: null,
    read: (db) => candidates(db),
  },
  raceVotes: {
    about:
      "The count in every race after each turn of voting: votes so far, and seats where a race has several. Join race to elections.id.",
    perFile: 200,
    read: raceVotes,
  },
  legislature: {
    about: "The pressures on each AI politician for each bill, and the vote they cast.",
    perFile: null,
    read: (db) => legislature(db),
  },
  shareholders: {
    about:
      "Who owns each company now, one row per holder. holderKind is company, player, npp, fund or other.",
    perFile: null,
    read: (db) => shareholders(db),
  },
  builds: {
    about: "Capacity ordered and not yet standing, one row per order, as of turn readAt.",
    perFile: null,
    read: (db, _from, to) => buildOrders(db, to),
  },
};

function cell(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return String(value);
  return value.includes(",") || value.includes('"') || value.includes("\n")
    ? `"${value.split('"').join('""')}"`
    : value;
}

async function writeRows(file: string, rows: AsyncIterable<Row>): Promise<number> {
  let count = 0;
  let columns: string[] | null = null;
  async function* lines() {
    let block = "";
    for await (const row of rows) {
      if (!columns) {
        columns = Object.keys(row);
        block = `${columns.join(",")}\n`;
      }
      block += `${columns.map((name) => cell(row[name])).join(",")}\n`;
      count++;
      if (block.length > 1_000_000) {
        yield block;
        block = "";
      }
    }
    if (block) yield block;
  }
  await pipeline(Readable.from(lines()), createGzip({ level: 3 }), createWriteStream(file));
  return count;
}

export const PYTHON = path.join(folder("stats"), "venv", "bin", "python");

async function pull(db: Db, name: string, latest: number): Promise<number> {
  const { perFile, read } = DATASETS[name];
  const directory = folder("data", name);
  const spans: { from: number; to: number; file: string }[] = [];
  if (perFile === null) spans.push({ from: 0, to: latest, file: "all" });
  else
    for (let from = 0; from <= latest; from += perFile) {
      const to = Math.min(latest, from + perFile - 1);
      const file = `${String(from).padStart(5, "0")}-${String(to).padStart(5, "0")}`;
      if (existsSync(path.join(directory, `${file}.parquet`))) continue;
      spans.push({ from, to, file });
    }
  let rows = 0;
  // Three at a time keeps the load on the source small.
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let span = spans.shift(); span; span = spans.shift()) {
        const csv = path.join(directory, `${span.file}.csv.gz`);
        const count = await writeRows(csv, read(db, span.from, span.to));
        rows += count;
        if (count > 0) {
          const finished = path.join(directory, `${span.file}.parquet`);
          execFileSync(PYTHON, [
            path.join(__dirname, "stats", "estimate.py"),
            "store",
            csv,
            `${finished}.partial`,
          ]);
          // An unfinished span grows each pull, so its shorter copy goes once the longer one is safe.
          const start = `${span.file.split("-")[0]}-`;
          for (const old of readdirSync(directory))
            if (perFile !== null && old.startsWith(start) && old.endsWith(".parquet"))
              rmSync(path.join(directory, old), { force: true });
          renameSync(`${finished}.partial`, finished);
        }
        rmSync(csv, { force: true });
      }
    })
  );
  return rows;
}

export async function pullDatasets(
  names: readonly string[] = [...Object.keys(DATASETS), ...TABLE_NAMES]
) {
  const uri = process.env.ECONOMY_PROOF_SOURCE_URI;
  if (!uri) throw new Error("Set ECONOMY_PROOF_SOURCE_URI to a read-only connection to pull data");
  const unknown = names.filter((name) => !DATASETS[name] && !TABLE_NAMES.includes(name));
  if (unknown.length > 0) throw new Error(`Unknown dataset ${unknown.join(", ")}`);
  const client = await MongoClient.connect(uri, {
    readPreference: "secondaryPreferred",
    compressors: ["zlib"],
  });
  try {
    const db = client.db(process.env.ECONOMY_PROOF_SOURCE_DB || "a-house-divided");
    const state = await db.collection("gameState").findOne({ _id: "current" as never });
    if (!state) throw new Error("No world in that database. Check ECONOMY_PROOF_SOURCE_DB");
    // The turn being played may still be writing its rows.
    const latest = Number(state.currentTurn) - (state.isProcessing ? 1 : 0);
    const pulled: Record<string, number> = {};
    for (const name of names) if (DATASETS[name]) pulled[name] = await pull(db, name, latest);
    const tables = names.filter((name) => !DATASETS[name]);
    const records = tables.length > 0 ? await pullGameTables(db, tables, PYTHON, latest) : null;
    return { turn: latest, pulled, records };
  } finally {
    await client.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const names = process.argv.slice(2);
  pullDatasets(names.length > 0 ? names : undefined).then(
    (done) => {
      console.log(JSON.stringify(done));
      process.exit(0);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
}
