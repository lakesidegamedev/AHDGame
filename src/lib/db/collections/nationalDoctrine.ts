import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { NationalDoctrine } from "@/lib/db/types/nationalDoctrine";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_ADOPTED, DEFAULT_POINTS } from "@/lib/military/doctrineTree";
import { doctrineIncomeDue } from "@/lib/military/doctrineIncome";
import { nationalDoctrineCollection } from "@/lib/db/repositories/nationalDoctrine";

export function getNationalDoctrineCollection(db: Db) {
  return nationalDoctrineCollection(db);
}

/**
 * The stored doctrine for a country, or the design defaults when none exists.
 * The default is never persisted on read - the doc is created on first adopt
 * or the first income grant, whichever lands first.
 */
export async function getNationalDoctrine(
  db: Db,
  countryId: string
): Promise<{ adopted: Record<string, number>; points: number }> {
  const doc = await getNationalDoctrineCollection(db).findOne({
    countryId: countryId as CountryId,
  });
  if (!doc) return { adopted: { ...DEFAULT_ADOPTED }, points: DEFAULT_POINTS };
  return { adopted: doc.adopted, points: doc.points };
}

/**
 * Book any yearly doctrine-point income not yet granted through `currentYear`.
 *
 * Race-safe: the `$inc` is filtered on the through-year we just read, so two
 * concurrent grants for the same year cannot both land. Returns the post-grant
 * remaining points (and adopted set) so callers do not need a second read.
 *
 * Unusable years are a no-op so a turn without a resolved calendar cannot mint
 * points from a missing clock.
 */
export async function settleDoctrineIncome(
  db: Db,
  countryId: string,
  startingYear: number,
  currentYear: number
): Promise<{ adopted: Record<string, number>; points: number }> {
  const col = getNationalDoctrineCollection(db);
  const id = countryId as CountryId;
  const doc = await col.findOne({ countryId: id });
  const grant = doctrineIncomeDue(startingYear, currentYear, doc?.incomeThroughYear);
  if (grant <= 0) {
    if (!doc) return { adopted: { ...DEFAULT_ADOPTED }, points: DEFAULT_POINTS };
    return { adopted: doc.adopted, points: doc.points };
  }

  if (!doc) {
    const points = DEFAULT_POINTS + grant;
    await col.insertOne({
      // Set _id explicitly: NationalDoctrine's index-signature field (adopted)
      // defeats the driver's OptionalUnlessRequiredId, so _id is required here.
      _id: doctrineId(id),
      countryId: id,
      adopted: { ...DEFAULT_ADOPTED },
      points,
      incomeThroughYear: currentYear,
    });
    return { adopted: { ...DEFAULT_ADOPTED }, points };
  }

  const throughFilter =
    doc.incomeThroughYear == null
      ? { incomeThroughYear: { $exists: false } }
      : { incomeThroughYear: doc.incomeThroughYear };
  const res = await col.updateOne(
    { countryId: id, ...throughFilter },
    { $inc: { points: grant }, $set: { incomeThroughYear: currentYear } }
  );
  // A concurrent settler won the race - re-read rather than inventing a total.
  if (res.modifiedCount === 0) {
    const fresh = await col.findOne({ countryId: id });
    if (!fresh) return { adopted: { ...DEFAULT_ADOPTED }, points: DEFAULT_POINTS };
    return { adopted: fresh.adopted, points: fresh.points };
  }
  return { adopted: doc.adopted, points: doc.points + grant };
}

function doctrineId(countryId: CountryId): ObjectId {
  return new ObjectId(
    createHash("sha256").update(`nationalDoctrine:${countryId}`).digest("hex").slice(0, 24)
  );
}

/** Book income once per country, guarded by its last settled year. */
export async function settleAllDoctrineIncome(
  db: Db,
  countries: readonly CountryId[],
  startingYear: number,
  currentYear: number
): Promise<void> {
  const col = getNationalDoctrineCollection(db);
  const docs = await col
    .find(
      { countryId: { $in: [...countries] } },
      { projection: { countryId: 1, incomeThroughYear: 1 } }
    )
    .toArray();
  const byCountry = new Map(docs.map((doc) => [doc.countryId, doc]));
  const ops: AnyBulkWriteOperation<NationalDoctrine>[] = [];
  for (const countryId of new Set(countries)) {
    const doc = byCountry.get(countryId);
    const grant = doctrineIncomeDue(startingYear, currentYear, doc?.incomeThroughYear);
    if (grant <= 0) continue;
    if (!doc) {
      ops.push({
        updateOne: {
          filter: { countryId },
          update: {
            $setOnInsert: {
              _id: doctrineId(countryId),
              adopted: { ...DEFAULT_ADOPTED },
              points: DEFAULT_POINTS + grant,
              incomeThroughYear: currentYear,
            },
          },
          upsert: true,
        },
      });
      continue;
    }
    ops.push({
      updateOne: {
        filter: {
          _id: doc._id,
          incomeThroughYear: doc.incomeThroughYear ?? { $exists: false },
        },
        update: { $inc: { points: grant }, $set: { incomeThroughYear: currentYear } },
      },
    });
  }
  if (ops.length) await col.bulkWrite(ops, { ordered: false });
}
