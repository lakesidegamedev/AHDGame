import type { Db } from "mongodb";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { Migration, MigrationResult } from "../types";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { calculateUKStatePartyOrgs } from "@/lib/countries/uk/data/ukStatePartyOrgCalculations";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

/**
 * Give the formerly-regional UK parties an organisation row in every region.
 *
 * The hardcoded home-nation gate in `regionalContest.ts` is gone, but the seed
 * never wrote them a `statePartyOrg` row outside their home nation, and a
 * party with no row (or `hasPresence: false`) still cannot field NEW
 * candidates there (`canPartyFieldInState`). Without this backfill they could
 * file by hand and nothing else.
 *
 * The expected row set comes from `calculateUKStatePartyOrgs` for the world's
 * active preset, the same function the seeder and reset reconciler use, so
 * backfill and a fresh world agree by construction on any preset.
 *
 * Insert-only. An existing row is never touched: on live, player-built org
 * that was inert under the gate becomes real the moment it lifts, and
 * overwriting it to the seed floor would confiscate paid-for work.
 *
 * New rows land where the era polling table puts them: for a region with 0
 * poll, the MIN_ORG floor of 5 with registration share 0, present and
 * organisable, not competitive.
 */
async function backfillUKRegionalPartyOrg(db: Db, dryRun: boolean): Promise<MigrationResult> {
  const notes: string[] = [];

  const preset = await getGameStatePresetOrDefault(db);
  const expected = await calculateUKStatePartyOrgs(db, preset);
  notes.push(`preset ${preset}: ${expected.length} expected UK statePartyOrg row(s)`);

  const ids = expected.map((o) => o._id);
  const existing = await statePartyOrgCollection(db)
    // _id is a string composite ("REGION_partyId") — cast for the typed filter.
    /* eslint-disable @typescript-eslint/no-explicit-any */
    .find({ _id: { $in: ids as any } } as any)
    /* eslint-enable @typescript-eslint/no-explicit-any */
    .project<{ _id: string }>({ _id: 1 })
    .toArray();
  const existingIds = new Set(existing.map((r) => String(r._id)));

  const missing = expected.filter((o) => !existingIds.has(o._id));
  notes.push(`${existingIds.size} row(s) already present, ${missing.length} missing`);

  if (missing.length > 0) {
    const byParty = new Map<string, number>();
    for (const org of missing) byParty.set(org.partyId, (byParty.get(org.partyId) ?? 0) + 1);
    notes.push(
      `missing by party: ${[...byParty.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([partyId, count]) => `${partyId}=${count}`)
        .join(", ")}`
    );
  }

  if (dryRun) {
    notes.push("dry run: no writes performed");
    return { documentsScanned: expected.length, notes };
  }

  const now = new Date();
  let documentsInserted = 0;
  for (const org of missing) {
    // Upsert with $setOnInsert rather than a bare insert. The runner executes
    // on deploy, which can overlap a turn: Build Org can create the very row
    // being backfilled between the scan above and this write. An insert would
    // abort the whole run on E11000; $setOnInsert makes the write a no-op on
    // a row that already exists, so the player's org survives either way.
    const { _id, ...fields } = org;
    const result = await statePartyOrgCollection(db).updateOne(
      /* eslint-disable-next-line @typescript-eslint/no-explicit-any */
      { _id: _id as any },
      { $setOnInsert: { ...fields, createdAt: now, updatedAt: now } },
      { upsert: true }
    );
    if (result.upsertedCount > 0) documentsInserted++;
  }

  if (documentsInserted !== missing.length) {
    notes.push(
      `${missing.length - documentsInserted} row(s) appeared between scan and write; left untouched`
    );
  }

  return { documentsScanned: expected.length, documentsInserted, notes };
}

export const migration: Migration = {
  id: "2026-08-26-uk-regional-party-org-backfill",
  description:
    "Give SNP/Plaid/DUP/SF/UUP a statePartyOrg row in every UK region now that they stand UK-wide (insert-only; never overwrites player-built org)",
  idempotent: true,
  execute: (db, ctx) => backfillUKRegionalPartyOrg(db, ctx.dryRun),
};
