import { ObjectId, type Db } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { INTERNATIONAL_ORGANIZATIONS } from "@/lib/constants/internationalOrganizations";
import { DEFENSE_POSITION_BY_COUNTRY } from "@/lib/constants/military";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import type { TreatyEntry } from "@/lib/db/types/conflict";
import { getHeadOfGovernmentCharacterId } from "@/lib/api/headOfGovernment";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { recordOrgHistoryEvent } from "@/lib/internationalOrganizations/service";
import { postWarWire } from "@/lib/military/emitWarWire";
import { buildTreatyEntryDispatch } from "@/lib/military/warWire";

/**
 * The alliance's display name for a treaty entry. The stored name first, because a
 * custom organization exists only in the database; then the built-in constant; then
 * the id, which is what every entry written before `organizationName` existed has.
 */
export function treatyEntryOrganizationName(
  entry: Pick<TreatyEntry, "organizationId" | "organizationName">
): string {
  return (
    entry.organizationName ??
    INTERNATIONAL_ORGANIZATIONS[entry.organizationId as keyof typeof INTERNATIONAL_ORGANIZATIONS]
      ?.name ??
    entry.organizationId
  );
}

/**
 * Tell the countries a treaty just took to war, put it on the World News wire, and
 * log it on the alliance.
 *
 * Shared by every path that writes a treaty entry, so a country pulled in on a
 * later turn hears about it exactly as one pulled in at declaration.
 *
 * Notifications are addressed to USERS, not countries. A country's notice goes to
 * the two seats that can act on it: the head of government and the defence
 * minister, the same pair the declare-war route authorises.
 *
 * A war must never fail over a notification. Seat lookups can throw, and this runs
 * AFTER the conflict is written, so an unguarded throw would abandon the caller's
 * work over a side effect. Hence the blanket catch.
 */
export async function announceTreatyEntries(
  db: Db,
  entries: TreatyEntry[],
  conflictName: string,
  currentTurn: number
): Promise<void> {
  if (entries.length === 0) return;
  try {
    await announceTreatyEntriesUnguarded(db, entries, conflictName, currentTurn);
  } catch (err) {
    console.error("[treatyEntryNotice] treaty entry announcement failed:", err);
  }
}

async function announceTreatyEntriesUnguarded(
  db: Db,
  entries: TreatyEntry[],
  conflictName: string,
  currentTurn: number
): Promise<void> {
  // World News first, so a failed seat lookup below cannot swallow it. One dispatch
  // per alliance and defended member. Only the entries this call was handed are
  // posted, and every caller hands over only entries it has just written, so nothing
  // already in a war is ever announced again. `postWarWire` never throws.
  const groups = new Map<string, TreatyEntry[]>();
  for (const e of entries) {
    const key = `${e.organizationId}:${e.defending}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  for (const group of groups.values()) {
    await postWarWire(
      buildTreatyEntryDispatch({
        conflictName,
        organizationName: treatyEntryOrganizationName(group[0]),
        defending: group[0].defending,
        entered: group.map((e) => e.countryId),
      })
    );
  }

  const inputs: NotificationInput[] = [];
  const defenceSeats = entries
    .map((e) => ({ countryId: e.countryId, positionId: DEFENSE_POSITION_BY_COUNTRY[e.countryId] }))
    .filter((s): s is { countryId: TreatyEntry["countryId"]; positionId: string } =>
      Boolean(s.positionId)
    );
  const [hogs, defenceRows] = await Promise.all([
    Promise.all(entries.map((e) => getHeadOfGovernmentCharacterId(db, e.countryId))),
    defenceSeats.length > 0
      ? getCabinetMembersCollection(db).find({ $or: defenceSeats }).toArray()
      : Promise.resolve([]),
  ]);
  const defenceCharByCountry = new Map<string, ObjectId>();
  for (const row of defenceRows) {
    if (row.countryId && row.characterId) defenceCharByCountry.set(row.countryId, row.characterId);
  }
  const seatIdsByEntry = entries.map((e, index) => {
    const ids: ObjectId[] = [];
    const hog = hogs[index];
    if (hog) ids.push(hog);
    const defenceChar = defenceCharByCountry.get(e.countryId);
    if (defenceChar) ids.push(defenceChar);
    return ids;
  });
  const allSeatIds = seatIdsByEntry.flat();
  const charById = new Map<string, { _id: ObjectId; userId?: ObjectId }>(
    allSeatIds.length > 0
      ? (
          await (
            await getCharactersCollection(db)
          )
            .find({ _id: { $in: allSeatIds } })
            .project<{ _id: ObjectId; userId?: ObjectId }>({ _id: 1, userId: 1 })
            .toArray()
        ).map((c) => [c._id.toString(), c])
      : []
  );

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const org = treatyEntryOrganizationName(e);
    const defended = COUNTRY_CONFIGS[e.defending]?.name ?? e.defending;
    const seatCharacterIds = seatIdsByEntry[i]!;
    if (seatCharacterIds.length === 0) continue;

    for (const seatId of seatCharacterIds) {
      const c = charById.get(seatId.toString());
      if (!c?.userId) continue;
      inputs.push({
        userId: c.userId,
        type: "treaty_defence_invoked" as const,
        title: "Treaty obligations invoked",
        message: `${defended} has been attacked. Under the ${org}, your forces have entered the ${conflictName}.`,
        metadata: {
          countryId: e.countryId,
          organizationId: e.organizationId,
          defending: e.defending,
        },
      });
    }
  }

  // Deduped by user: one player can hold both seats, and two identical notices about one
  // war reads as a bug.
  const seen = new Set<string>();
  await createNotifications(
    inputs.filter((i) => {
      const key = String(i.userId);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
  );

  for (const e of entries) {
    const defended = COUNTRY_CONFIGS[e.defending]?.name ?? e.defending;
    await recordOrgHistoryEvent(
      db,
      e.countryId,
      currentTurn,
      `${treatyEntryOrganizationName(e)} collective defence invoked: entered the ${conflictName} to defend ${defended}.`,
      { organizationId: e.organizationId, defending: e.defending }
    );
  }
}
