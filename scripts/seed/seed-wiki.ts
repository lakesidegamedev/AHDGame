/**
 * Seed wiki pages from src/lib/seeds/wiki into the `wikiPages` collection.
 *
 * Usage:
 *   npm run seed:wiki -- --dry-run --slug=getting-started
 *   npm run seed:wiki -- --slug=getting-started
 *   npm run seed:wiki -- --force --slug=getting-started
 */

import { ObjectId } from "mongodb";
import { connectDb, closeDb } from "../utils/db";
import { seedWikiPages } from "../../src/lib/seeds/wiki/seeder";

const FORCE = process.argv.includes("--force");
const DRY_RUN = process.argv.includes("--dry-run");
const SLUG_ARGS = process.argv
  .filter((a) => a.startsWith("--slug="))
  .map((a) => a.slice("--slug=".length));

/**
 * Placeholder user id used when the seed runs from CLI. Matches the convention
 * used by the legacy wiki migration (all-zero ObjectId). Admin-triggered reseeds
 * through the API use the real admin user id instead.
 */
const CLI_SEED_USER_ID = new ObjectId("000000000000000000000000");

async function main() {
  console.log(`${DRY_RUN ? "Preview" : "Reseed"}: Wiki Pages${FORCE ? " (force)" : ""}\n`);

  const db = await connectDb();

  try {
    const result = await seedWikiPages(db, CLI_SEED_USER_ID, {
      force: FORCE,
      dryRun: DRY_RUN,
      slugs: SLUG_ARGS.length ? SLUG_ARGS : undefined,
    });

    console.log(`${DRY_RUN ? "Would insert" : "Inserted"}: ${result.inserted.length}`);
    for (const slug of result.inserted) console.log(`  + ${slug}`);
    console.log(`${DRY_RUN ? "Would update" : "Updated"}: ${result.updated.length}`);
    for (const slug of result.updated) console.log(`  ~ ${slug}`);
    console.log(`Skipped:  ${result.skipped.length}`);
    for (const { slug, reason } of result.skipped) console.log(`  - ${slug}: ${reason}`);
    console.log(DRY_RUN ? "\nNo writes performed." : "\nDone.");
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
