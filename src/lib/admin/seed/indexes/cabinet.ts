import type { Db } from "mongodb";
import { ensureIndex } from "./helpers";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import type { Document } from "mongodb";

// Cabinet collections — the unified cabinetMembers (all countries) plus the
// UK-specific appointment cooldowns.
export async function seedCabinetIndexes(db: Db, log: (msg: string) => void) {
  log("Cabinet indexes:");

  await ensureIndex(
    db,
    "cabinetDirectives",
    { countryId: 1, positionId: 1, memberId: 1, status: 1, createdAt: -1 },
    { name: "cabinetDirectives_office_status" },
    log
  );

  // Departed heads of government and their legacies: read per country, newest first.
  await ensureIndex(
    db,
    "leaderLegacies",
    { countryId: 1, endTurn: -1 },
    { name: "leaderLegacies_countryId_endTurn" },
    log
  );
  await ensureIndex(
    db,
    "countryBriefs",
    { countryId: 1, turn: -1 },
    { name: "countryBriefs_countryId_turn" },
    log
  );

  // Unified cabinetMembers (the single source of truth for all countries).
  await ensureIndex(
    db,
    "cabinetMembers",
    { countryId: 1, positionId: 1 },
    { unique: true, name: "cabinetMembers_countryId_positionId" },
    log
  );
  // One departmental plus one central appointment per UK player;
  // every other country keeps one seat per character. The replacement index is
  // created BEFORE the legacy one-seat index below is dropped, so the
  // collection is never without a player-holder guard. Partial so the many
  // NPP-held seats (which carry `characterId: null`) are exempt and don't
  // collide on a shared null value. Legacy rows without `roleSlot` index as
  // null; at most one row per character can exist while the legacy index is
  // still enforced, so creation cannot conflict.
  await ensureIndex(
    db,
    "cabinetMembers",
    { countryId: 1, characterId: 1, roleSlot: 1 },
    {
      unique: true,
      name: "cabinetMembers_countryId_characterId_roleSlot",
      partialFilterExpression: { characterId: { $type: "objectId" } },
    },
    log
  );
  // Superseded by the role-slot index above: one seat per character would
  // reject a UK minister's complementary second title. Dropped after the
  // replacement exists (never before). Absent on fresh bootstraps; the catch
  // is the normal path there.
  try {
    await cabinetMembersCollection<Document>(db).dropIndex("cabinetMembers_countryId_characterId");
    log("  - cabinetMembers.cabinetMembers_countryId_characterId (dropped, superseded)");
  } catch {
    log("  = cabinetMembers.cabinetMembers_countryId_characterId (already absent)");
  }

  // ukCabinetCooldowns — keyed uniquely by country+position. NO TTL index: the
  // cooldown lifetime is turn-based (`cooldownUntilTurn`, checked at appoint
  // time), so a wall-clock TTL on `cooldownUntil` would delete a still-active
  // cooldown during a pause and break the freeze. Stale docs are harmless and
  // bounded (one per position, overwritten on each re-appoint; persists through
  // firing).
  // Operator: drop the legacy prod index — db.ukCabinetCooldowns.dropIndex("ukCabinetCooldowns_ttl").
  await ensureIndex(
    db,
    "ukCabinetCooldowns",
    { countryId: 1, positionId: 1 },
    { unique: true, name: "ukCabinetCooldowns_countryId_positionId" },
    log
  );

  // One acting appointment per seat, per presidency. NO TTL index: like the
  // ukCabinetCooldowns above, this lifetime is turn-based, and a wall-clock TTL
  // would refund a spent charge during a turn-system pause.
  await ensureIndex(
    db,
    "actingAppointmentCharges",
    { countryId: 1, positionId: 1, presidentCharacterId: 1, presidencyStartedAt: 1 },
    { unique: true, name: "actingAppointmentCharges_seat_presidency" },
    log
  );

  log("Cabinet indexes ensured");
}
