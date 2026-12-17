import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Manifesto, Pledge } from "@/lib/db/types/manifesto";
import { boundSession } from "@/lib/db/sessionDb";
import { MANIFESTO_PLEDGE_COUNT } from "@/lib/db/types/manifesto";

/**
 * Persistence for party manifestos.
 * Each party has one document per election.
 *
 * A manifesto is created/edited as a DRAFT (lockedAt: null) by the party leader,
 * then LOCKED at election call. Locking is validated: exactly
 * MANIFESTO_PLEDGE_COUNT pledges, all referencing valid catalog entries, no dupes.
 */

interface ManifestoRevision extends Manifesto {
  revision?: ObjectId;
}

export function getManifestosCollection(db: Db) {
  return db.collection<ManifestoRevision>("manifestos");
}

export interface ManifestoValidationResult {
  ok: boolean;
  error?: string;
}

/**
 * Pure validation of a set of pledges against the set of valid catalog ids.
 * Country-agnostic: the caller supplies the valid ids (e.g. from the UK catalog).
 */
export function validateManifestoPledges(
  pledges: Pledge[],
  validCatalogIds: Set<string>
): ManifestoValidationResult {
  if (pledges.length !== MANIFESTO_PLEDGE_COUNT) {
    return { ok: false, error: `manifesto must have exactly ${MANIFESTO_PLEDGE_COUNT} pledges` };
  }
  const seen = new Set<string>();
  for (const p of pledges) {
    if (!validCatalogIds.has(p.catalogEntryId)) {
      return { ok: false, error: `unknown pledge: ${p.catalogEntryId}` };
    }
    if (seen.has(p.catalogEntryId)) {
      return { ok: false, error: `duplicate pledge: ${p.catalogEntryId}` };
    }
    seen.add(p.catalogEntryId);
  }
  return { ok: true };
}

export interface UpsertManifestoDraftInput {
  countryId: CountryId;
  electionId: ObjectId;
  party: string;
  pledges: Pledge[];
  authorCharacterId: ObjectId | null;
  isNPP?: boolean;
  now: Date;
}

/**
 * Create or update a party's DRAFT manifesto for an election. Refuses to touch a
 * manifesto that is already locked (immutable through the campaign).
 * Returns false if the manifesto is locked; true on write.
 */
export async function upsertManifestoDraft(
  db: Db,
  input: UpsertManifestoDraftInput
): Promise<boolean> {
  return writeUnlockedManifesto(db, input, null);
}

export async function saveLockedManifesto(
  db: Db,
  input: UpsertManifestoDraftInput,
  validCatalogIds: Set<string>
): Promise<ManifestoValidationResult & { conflict?: boolean }> {
  const validated = validateManifestoPledges(input.pledges, validCatalogIds);
  if (!validated.ok) return validated;
  const wrote = await writeUnlockedManifesto(db, input, input.now);
  return wrote
    ? { ok: true }
    : { ok: false, conflict: true, error: "Manifesto is locked and cannot be edited" };
}

async function writeUnlockedManifesto(
  db: Db,
  input: UpsertManifestoDraftInput,
  lockedAt: Date | null
): Promise<boolean> {
  const col = getManifestosCollection(db);
  const identity = {
    countryId: input.countryId,
    electionId: input.electionId,
    party: input.party,
  };
  const filter = { ...identity, lockedAt: null };
  const update = {
    $set: {
      pledges: input.pledges,
      authorCharacterId: input.authorCharacterId,
      isNPP: input.isNPP ?? false,
      revision: new ObjectId(),
      updatedAt: input.now,
      lockedAt,
    },
    $setOnInsert: { ...identity, createdAt: input.now },
  };
  try {
    const result = await col.updateOne(filter, update, { upsert: true });
    return result.matchedCount === 1 || result.upsertedCount === 1;
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000 || boundSession(db)) throw error;
    const result = await col.updateOne(filter, update);
    return result.matchedCount === 1;
  }
}

/**
 * Lock a party's manifesto at election call. Validates the pledges first.
 * Idempotent: re-locking an already-locked manifesto is a no-op success.
 */
export async function lockManifesto(
  db: Db,
  args: {
    countryId: CountryId;
    electionId: ObjectId;
    party: string;
    validCatalogIds: Set<string>;
    now: Date;
  }
): Promise<ManifestoValidationResult> {
  const col = getManifestosCollection(db);
  const filter = { countryId: args.countryId, electionId: args.electionId, party: args.party };
  const existing = await col.findOne(filter);
  if (!existing) return { ok: false, error: "no manifesto to lock" };
  if (existing.lockedAt) return { ok: true };

  const validation = validateManifestoPledges(existing.pledges, args.validCatalogIds);
  if (!validation.ok) return validation;

  const result = await col.updateOne(
    {
      ...filter,
      _id: existing._id,
      lockedAt: null,
      revision: existing.revision ?? { $exists: false },
      updatedAt: existing.updatedAt,
      pledges: existing.pledges,
    },
    { $set: { lockedAt: args.now, updatedAt: args.now } }
  );
  if (result.modifiedCount === 1) return { ok: true };
  return { ok: false, error: "Manifesto changed before it could be locked" };
}

export async function getManifesto(
  db: Db,
  countryId: CountryId,
  electionId: ObjectId,
  party: string
): Promise<Manifesto | null> {
  return getManifestosCollection(db).findOne({ countryId, electionId, party });
}

export async function listManifestosForElection(
  db: Db,
  countryId: CountryId,
  electionId: ObjectId
): Promise<Manifesto[]> {
  return getManifestosCollection(db).find({ countryId, electionId }).toArray();
}

/**
 * One party's manifestos across many elections, in a single query.
 *
 * The elections page shows a manifesto bar per contested race, and calling
 * `getManifesto` once per race is what made that page fan out into a request
 * per election. Callers pass every election they intend to render.
 */
export async function getManifestosForElections(
  db: Db,
  countryId: CountryId,
  electionIds: ObjectId[],
  party: string
): Promise<Manifesto[]> {
  if (electionIds.length === 0) return [];
  return getManifestosCollection(db)
    .find({ countryId, electionId: { $in: electionIds }, party })
    .toArray();
}
