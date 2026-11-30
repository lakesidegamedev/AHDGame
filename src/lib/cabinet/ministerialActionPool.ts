/** Ministerial pools share one guarded player balance across UK appointments. */
import { ObjectId, type Db } from "mongodb";
import { MINISTERIAL_ACTION_CAP } from "@/lib/constants/cabinetMechanicsTypes";
import { getCalendarDayInTimezone } from "@/lib/time/dailyReset";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import type { UnifiedCabinetMember } from "@/lib/db/types/unifiedCabinetMember";
import type { CountryId } from "@/lib/constants/countries";
import { sharedPoolFromRows } from "@/lib/countries/uk/dualMinistry/rules";
import { charactersCollection } from "@/lib/db/repositories/characters";

export { MINISTERIAL_ACTION_RESET_HINT } from "./ministerialActionHint";

/** Fields to seed on a new cabinet appointment's action pool. */
export function initialMinisterialActionFields(now: Date = new Date()) {
  return {
    ministerialActions: MINISTERIAL_ACTION_CAP,
    ministerialActionMirrorVersion: -1,
    lastMinisterialActionResetDay: getCalendarDayInTimezone(now),
  };
}

/**
 * True when this row draws from a shared per-player pool: UK rows held by a
 * player character. NPP-held UK rows (null characterId) and every non-UK row
 * keep the legacy per-row pool.
 */
export function usesSharedMinisterialPool(
  countryId: string,
  member: Pick<UnifiedCabinetMember, "characterId">
): member is UnifiedCabinetMember & { characterId: ObjectId } {
  return countryId === ("UK" as CountryId) && member.characterId != null;
}

interface HolderRowState {
  ministerialActions?: number;
  lastMinisterialActionResetDay?: string;
}

function toRowState(row: HolderRowState) {
  return {
    remaining: row.ministerialActions ?? MINISTERIAL_ACTION_CAP,
    resetDay: row.lastMinisterialActionResetDay ?? null,
  };
}

/**
 * Read (and backfill when absent) the shared pool for a UK player holder.
 * A missing character pool initializes from the holder rows via
 * `sharedPoolFromRows`, so the second title starts from the surviving
 * balance instead of minting fresh actions. Never deletes appointments.
 */
export async function ensureUkSharedPool(
  db: Db,
  characterId: ObjectId,
  now: Date = new Date()
): Promise<{ remaining: number; resetDay: string | null; version: number }> {
  const chars = charactersCollection(db);
  let character = await chars.findOne(
    { _id: characterId },
    {
      projection: {
        sharedMinisterialActions: 1,
        sharedMinisterialActionResetDay: 1,
        sharedMinisterialActionVersion: 1,
      },
    }
  );
  if (character?.sharedMinisterialActions == null) {
    const rows = await getCabinetMembersCollection(db)
      .find({ countryId: "UK" as never, characterId })
      .project({ ministerialActions: 1, lastMinisterialActionResetDay: 1 })
      .toArray();
    const shared = sharedPoolFromRows(rows.map(toRowState), MINISTERIAL_ACTION_CAP);
    await chars.updateOne(
      {
        _id: characterId,
        $or: [
          { sharedMinisterialActions: { $exists: false } },
          { sharedMinisterialActions: { $type: "null" } },
        ],
      },
      {
        $set: {
          sharedMinisterialActions: shared.remaining,
          sharedMinisterialActionResetDay: shared.resetDay ?? "0000-00-00",
          sharedMinisterialActionVersion: 0,
          updatedAt: now,
        },
      }
    );
    character = await chars.findOne(
      { _id: characterId },
      {
        projection: {
          sharedMinisterialActions: 1,
          sharedMinisterialActionResetDay: 1,
          sharedMinisterialActionVersion: 1,
        },
      }
    );
  }
  return {
    remaining: character?.sharedMinisterialActions ?? 0,
    resetDay: character?.sharedMinisterialActionResetDay ?? null,
    version: character?.sharedMinisterialActionVersion ?? 0,
  };
}

const stale = (field: string, day: string) => ({
  $or: [{ [field]: { $lt: day } }, { [field]: { $exists: false } }, { [field]: null }],
});

/** A version makes delayed mirrors unable to overwrite a newer spend or refund. */
async function mirrorUkPool(
  db: Db,
  characterId: ObjectId,
  pool: { remaining: number; resetDay: string | null; version: number },
  now: Date
): Promise<void> {
  await getCabinetMembersCollection(db).updateMany(
    {
      countryId: "UK" as never,
      characterId,
      $or: [
        { ministerialActionMirrorVersion: { $lt: pool.version } },
        { ministerialActionMirrorVersion: { $exists: false } },
        { ministerialActionMirrorVersion: { $type: "null" } },
      ],
    },
    {
      $set: {
        ministerialActions: pool.remaining,
        lastMinisterialActionResetDay: pool.resetDay ?? "0000-00-00",
        ministerialActionMirrorVersion: pool.version,
        updatedAt: now,
      },
    }
  );
}

async function currentUkPool(db: Db, characterId: ObjectId, now: Date) {
  const day = getCalendarDayInTimezone(now);
  await ensureUkSharedPool(db, characterId, now);
  const chars = charactersCollection(db);
  await chars.updateOne(
    { _id: characterId, ...stale("sharedMinisterialActionResetDay", day) },
    {
      $set: {
        sharedMinisterialActions: MINISTERIAL_ACTION_CAP,
        sharedMinisterialActionResetDay: day,
        updatedAt: now,
      },
      $inc: { sharedMinisterialActionVersion: 1 },
    }
  );
  const pool = await ensureUkSharedPool(db, characterId, now);
  await mirrorUkPool(db, characterId, pool, now);
  return pool;
}

async function currentRowPool(db: Db, member: UnifiedCabinetMember, now: Date) {
  const day = getCalendarDayInTimezone(now);
  const members = getCabinetMembersCollection(db);
  await members.updateOne(
    { _id: member._id, ...stale("lastMinisterialActionResetDay", day) },
    { $set: { ministerialActions: MINISTERIAL_ACTION_CAP, lastMinisterialActionResetDay: day } }
  );
  if (member.ministerialActions == null) {
    await members.updateOne(
      {
        _id: member._id,
        lastMinisterialActionResetDay: day,
        $or: [
          { ministerialActions: { $exists: false } },
          { ministerialActions: { $type: "null" } },
        ],
      },
      { $set: { ministerialActions: MINISTERIAL_ACTION_CAP } }
    );
  }
  return members.findOne(
    { _id: member._id },
    { projection: { ministerialActions: 1, lastMinisterialActionResetDay: 1 } }
  );
}

export async function resolveMinisterialRemaining(
  db: Db,
  countryId: string,
  member: UnifiedCabinetMember,
  now: Date = new Date()
): Promise<number> {
  if (usesSharedMinisterialPool(countryId, member))
    return (await currentUkPool(db, member.characterId, now)).remaining;
  return (await currentRowPool(db, member, now))?.ministerialActions ?? 0;
}

export type MinisterialSpendResult =
  { ok: true; remaining: number; spentDay: string } | { ok: false; remaining: number };

export async function spendMinisterialAction(
  db: Db,
  countryId: string,
  member: UnifiedCabinetMember,
  now: Date = new Date()
): Promise<MinisterialSpendResult> {
  const day = getCalendarDayInTimezone(now);
  if (usesSharedMinisterialPool(countryId, member)) {
    await currentUkPool(db, member.characterId, now);
    const updated = await charactersCollection(db).findOneAndUpdate(
      {
        _id: member.characterId,
        sharedMinisterialActionResetDay: day,
        sharedMinisterialActions: { $gte: 1 },
      },
      {
        $inc: { sharedMinisterialActions: -1, sharedMinisterialActionVersion: 1 },
        $set: { updatedAt: now },
      },
      {
        returnDocument: "after",
        projection: {
          sharedMinisterialActions: 1,
          sharedMinisterialActionResetDay: 1,
          sharedMinisterialActionVersion: 1,
        },
      }
    );
    if (!updated)
      return {
        ok: false,
        remaining: (await ensureUkSharedPool(db, member.characterId, now)).remaining,
      };
    const remaining = updated.sharedMinisterialActions ?? 0;
    await mirrorUkPool(
      db,
      member.characterId,
      { remaining, resetDay: day, version: updated.sharedMinisterialActionVersion ?? 0 },
      now
    );
    return { ok: true, remaining, spentDay: day };
  }
  await currentRowPool(db, member, now);
  const members = getCabinetMembersCollection(db);
  const updated = await members.findOneAndUpdate(
    { _id: member._id, lastMinisterialActionResetDay: day, ministerialActions: { $gte: 1 } },
    { $inc: { ministerialActions: -1 } },
    { returnDocument: "after", projection: { ministerialActions: 1 } }
  );
  if (!updated)
    return {
      ok: false,
      remaining: (await members.findOne({ _id: member._id }))?.ministerialActions ?? 0,
    };
  return { ok: true, remaining: updated.ministerialActions ?? 0, spentDay: day };
}

/** A refund applies only to the day charged and cannot exceed the daily cap. */
export async function refundMinisterialAction(
  db: Db,
  countryId: string,
  member: UnifiedCabinetMember,
  spentDay: string,
  now: Date = new Date()
): Promise<void> {
  if (usesSharedMinisterialPool(countryId, member)) {
    const updated = await charactersCollection(db).findOneAndUpdate(
      {
        _id: member.characterId,
        sharedMinisterialActionResetDay: spentDay,
        sharedMinisterialActions: { $lt: MINISTERIAL_ACTION_CAP },
      },
      {
        $inc: { sharedMinisterialActions: 1, sharedMinisterialActionVersion: 1 },
        $set: { updatedAt: now },
      },
      {
        returnDocument: "after",
        projection: { sharedMinisterialActions: 1, sharedMinisterialActionVersion: 1 },
      }
    );
    if (updated)
      await mirrorUkPool(
        db,
        member.characterId,
        {
          remaining: updated.sharedMinisterialActions ?? 0,
          resetDay: spentDay,
          version: updated.sharedMinisterialActionVersion ?? 0,
        },
        now
      );
    return;
  }
  await getCabinetMembersCollection(db).updateOne(
    {
      _id: member._id,
      lastMinisterialActionResetDay: spentDay,
      ministerialActions: { $lt: MINISTERIAL_ACTION_CAP },
    },
    { $inc: { ministerialActions: 1 } }
  );
}

/** Existing character balance is authoritative when a second office is appointed. */
export async function reconcileUkSharedPool(
  db: Db,
  characterId: ObjectId,
  now: Date = new Date()
): Promise<{ remaining: number; resetDay: string }> {
  const pool = await currentUkPool(db, characterId, now);
  return { remaining: pool.remaining, resetDay: pool.resetDay ?? "0000-00-00" };
}

/** Refill once per day; only stale UK rows require per-holder work. */
export async function resetMinisterialPools(db: Db, now: Date): Promise<number> {
  const day = getCalendarDayInTimezone(now);
  const members = getCabinetMembersCollection(db);
  const result = await members.updateMany(
    {
      ...stale("lastMinisterialActionResetDay", day),
      $nor: [{ countryId: "UK" as never, characterId: { $ne: null } }],
    },
    { $set: { ministerialActions: MINISTERIAL_ACTION_CAP, lastMinisterialActionResetDay: day } }
  );
  const rows = await members
    .find({
      countryId: "UK" as never,
      characterId: { $ne: null },
      ...stale("lastMinisterialActionResetDay", day),
    })
    .project({ characterId: 1 })
    .toArray();
  const ids = [...new Set(rows.flatMap((r) => (r.characterId ? [r.characterId.toString()] : [])))];
  for (const id of ids) await currentUkPool(db, new ObjectId(id), now);
  return result.modifiedCount + ids.length;
}
