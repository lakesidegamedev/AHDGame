/**
 * Asks the game's own rules who would win each race if voting opened on what voters think
 * now. Closes the primaries and counts a few turns of votes. Plays no turns.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MongoClient, ObjectId, type Document } from "mongodb";
import { isLocalMongoUri, isProofDatabase } from "./rules/captureRules";

export interface VoteJob {
  database: string;
  /** Races that open and close together, as ids. */
  groups: { primaryEndTurn: number; primaryEndTime: string; races: string[] }[];
  counts: number;
  out: string;
}

const HOUR = 3_600_000;

async function main() {
  const job = JSON.parse(process.argv[2]) as VoteJob;
  const base = process.env.PROOF_MONGO_URI ?? "";
  if (!isLocalMongoUri(base) || !isProofDatabase(job.database))
    throw new Error("Votes are only counted in a proof world on this machine");
  const uri = new URL(base);
  uri.pathname = `/${job.database}`;
  Object.assign(process.env, {
    NODE_ENV: "test",
    MONGODB_URI: uri.toString(),
    MONGODB_DB: job.database,
    MONGO_DB_NAME: job.database,
  });
  const client = await MongoClient.connect(base);
  const db = client.db(job.database);
  const { resolvePrimariesIfNeeded, accumulateGeneralElectionVotes } = (await import(
    pathToFileURL(path.join(process.cwd(), "src/lib/turn/primaryResolution.ts")).href
  )) as typeof import("@/lib/turn/primaryResolution");
  for (const group of job.groups) {
    const electionIds = group.races.map((id) => new ObjectId(id));
    const opens = Date.parse(group.primaryEndTime);
    await resolvePrimariesIfNeeded(new Date(opens), group.primaryEndTurn, { electionIds });
    for (let count = 0; count < job.counts; count++)
      await accumulateGeneralElectionVotes(
        new Date(opens + count * HOUR),
        group.primaryEndTurn + count,
        { electionIds }
      );
  }
  const ids = job.groups.flatMap((group) => group.races).map((id) => new ObjectId(id));
  const tallies: Document[] = await db
    .collection("electionVoteTallies")
    .find({ electionId: { $in: ids } })
    .toArray();
  writeFileSync(job.out, JSON.stringify(tallies));
  await client.close();
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
