/**
 * Creator seat codes: a one-use code that lets a creator's character take over
 * one seat, or up to a tenth of a chamber, from a computer-run politician.
 *
 * The seat stays with the same party in the same region, so a takeover never
 * changes party totals. Player-held seats and executive offices are never
 * offered, and the seat is contested at its ordinary next election.
 */
import type { ClientSession, Db, Document, Filter } from "mongodb";
import { ObjectId } from "mongodb";
import { normalizeAccessCode, type WorldAccessCodeDoc } from "@/lib/auth/worldAccess";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { worldAccessCodesCollection } from "@/lib/db/repositories/worldAccessCodes";
import type { CareerEvent, Character, OfficeType } from "@/lib/db/types/character";
import type { ElectedOfficial, SenateClass } from "@/lib/db/types/officials";
import { resolveOfficeKeyForElectionType } from "@/lib/elections/officeResolution";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";

/** A seat whose race closes sooner than this is not offered. */
export const MIN_REAL_MS_BEFORE_RACE_CLOSES = 48 * 60 * 60 * 1000;

/** The most of one chamber a creator code can hand over. */
export const MAX_CREATOR_CHAMBER_SHARE = 0.1;

export interface CreatorSeatOption {
  nppId: string;
  holderName: string;
  officeType: string;
  officeLabel: string;
  /** Seats the creator receives. */
  seats: number;
  /** Seats the politician holds now. They keep whatever the creator does not receive. */
  holderSeats: number;
  senateClass: SenateClass | null;
}

export type CreatorSeatOffer =
  | { status: "needs-character" }
  | { status: "already-in-office" }
  | { status: "claimed"; officeLabel: string; seats: number }
  | { status: "open"; options: CreatorSeatOption[] };

export type CreatorSeatClaim =
  | { ok: true; officeLabel: string; seats: number }
  | { ok: false; status: 400 | 404 | 409; error: string };

type CreatorCharacter = Pick<
  Character,
  "_id" | "name" | "party" | "homeState" | "countryId" | "currentOffice"
>;

class SeatTakenError extends Error {}

/** A creator code this account may still use, or has already used. */
async function findCreatorCode(
  db: Db,
  rawCode: string,
  userId: string
): Promise<WorldAccessCodeDoc | null> {
  const code = normalizeAccessCode(rawCode);
  if (!code) return null;
  const doc = await worldAccessCodesCollection<WorldAccessCodeDoc>(db).findOne({
    code,
    kind: "creator",
    revokedAt: null,
  });
  if (!doc) return null;
  // Entering a gated world uses the code first, so it belongs to that account.
  const usedBy = doc.usedByUserIds ?? [];
  if (usedBy.length > 0 && !usedBy.includes(userId)) return null;
  const claim = doc.creatorSeat;
  if (claim && claim.userId !== userId) return null;
  return doc;
}

async function loadCreatorCharacter(db: Db, userId: string, characterId: string) {
  if (!ObjectId.isValid(characterId)) return null;
  return charactersCollection<CreatorCharacter & Document>(db).findOne(
    { _id: new ObjectId(characterId), userId: new ObjectId(userId) },
    { projection: { name: 1, party: 1, homeState: 1, countryId: 1, currentOffice: 1 } }
  );
}

/**
 * Elected offices in the national parliament. Eras rename and replace chambers,
 * so this must read the live world's preset.
 */
export function parliamentOffices(countryId: CountryId, preset: string | undefined) {
  const { legislature, officeTypes } = getCountryConfig(countryId, preset);
  const chambers = [legislature.lowerChamber.key];
  if (legislature.upperChamber?.elected) chambers.push(legislature.upperChamber.key);
  return officeTypes.filter(
    (office) =>
      !office.isExecutive &&
      !office.isSubNational &&
      office.chamberKey !== undefined &&
      chambers.includes(office.chamberKey)
  );
}

/** Computer-run politicians who also lead a party, a chamber or a ministry. */
async function nppsWithOtherPosts(db: Db, nppIds: ObjectId[]): Promise<Set<string>> {
  const [cabinet, leaders, parties] = await Promise.all([
    cabinetMembersCollection<Document>(db)
      .find({ nppId: { $in: nppIds } }, { projection: { nppId: 1 } })
      .toArray(),
    congressLeadersCollection<Document>(db)
      .find({ characterId: { $in: nppIds } }, { projection: { characterId: 1 } })
      .toArray(),
    politicalPartiesCollection<Document>(db)
      .find(
        {
          $or: [
            { chairId: { $in: nppIds } },
            { viceChairId: { $in: nppIds } },
            { treasurerId: { $in: nppIds } },
          ],
        },
        { projection: { chairId: 1, viceChairId: 1, treasurerId: 1 } }
      )
      .toArray(),
  ]);
  const busy = new Set<string>();
  for (const row of cabinet) busy.add(String(row.nppId));
  for (const row of leaders) busy.add(String(row.characterId));
  for (const row of parties) {
    for (const id of [row.chairId, row.viceChairId, row.treasurerId]) if (id) busy.add(String(id));
  }
  return busy;
}

/**
 * Seat keys (office, plus class for a senate) whose next race is scheduled and
 * far enough away. A chamber with no race would leave the creator in for good.
 */
async function seatsWithTimeLeft(
  db: Db,
  countryId: CountryId,
  state: string,
  now: Date,
  preset: string | undefined
): Promise<Set<string>> {
  const races = await electionsCollection<Document>(db)
    .find(
      { countryId, state, status: { $in: ["active", "upcoming"] } },
      { projection: { electionType: 1, endTime: 1, senateClass: 1 } }
    )
    .toArray();
  const nextClose = new Map<string, number>();
  for (const race of races) {
    const office = resolveOfficeKeyForElectionType(countryId, String(race.electionType), preset);
    if (!office) continue;
    const key = `${office}:${race.senateClass ?? ""}`;
    // A race with no closing time could close at any moment.
    const closesAt = race.endTime instanceof Date ? race.endTime.getTime() : 0;
    nextClose.set(key, Math.min(closesAt, nextClose.get(key) ?? Infinity));
  }
  const earliest = now.getTime() + MIN_REAL_MS_BEFORE_RACE_CLOSES;
  return new Set([...nextClose].filter(([, closes]) => closes >= earliest).map(([key]) => key));
}

/** Seats a creator may receive in each multi-seat office, from the seats now filled. */
async function seatLimits(
  db: Db,
  countryId: CountryId,
  officeTypes: string[]
): Promise<Map<string, number>> {
  const totals = await electedOfficialsCollection(db)
    .aggregate<{ _id: string; seats: number }>([
      {
        $match: {
          countryId,
          officeType: { $in: officeTypes },
          $or: [{ characterId: { $ne: null } }, { nppId: { $ne: null } }],
        },
      },
      { $group: { _id: "$officeType", seats: { $sum: { $ifNull: ["$seatsHeld", 1] } } } },
    ])
    .toArray();
  return new Map(
    totals.map((row) => [row._id, Math.max(1, Math.floor(row.seats * MAX_CREATOR_CHAMBER_SHARE))])
  );
}

/** Seats a character may take over: same region, same party, held by an NPP. */
export async function listCreatorSeatOptions(
  db: Db,
  character: CreatorCharacter,
  now: Date
): Promise<CreatorSeatOption[]> {
  const countryId = character.countryId as CountryId;
  const preset = await getGameStatePreset(db);
  const labels = new Map(
    parliamentOffices(countryId, preset).map((office) => [String(office.key), office.label])
  );
  if (labels.size === 0) return [];

  const rows = await electedOfficialsCollection(db)
    .find({
      countryId,
      state: character.homeState,
      party: character.party,
      officeType: { $in: [...labels.keys()] },
      nppId: { $ne: null },
      characterId: null,
    } as Filter<ElectedOfficial>)
    .toArray();
  if (rows.length === 0) return [];

  const nppIds = rows.flatMap((row) => (row.nppId ? [row.nppId] : []));
  const [busy, available, limits] = await Promise.all([
    nppsWithOtherPosts(db, nppIds),
    seatsWithTimeLeft(db, countryId, character.homeState, now, preset),
    seatLimits(db, countryId, [...labels.keys()]),
  ]);

  // Germany can seat one politician on a direct row and a list row, so one
  // holder's rows in a chamber are offered and handed over together.
  const byHolder = new Map<string, CreatorSeatOption>();
  for (const row of rows) {
    const nppId = String(row.nppId);
    if (busy.has(nppId)) continue;
    if (!available.has(`${row.officeType}:${row.senateClass ?? ""}`)) continue;
    const key = `${nppId}:${row.officeType}`;
    const existing = byHolder.get(key);
    if (existing) {
      existing.holderSeats += row.seatsHeld ?? 1;
      continue;
    }
    byHolder.set(key, {
      nppId,
      holderName: row.characterName ?? "Unnamed politician",
      officeType: row.officeType,
      officeLabel: labels.get(row.officeType) ?? row.officeType,
      seats: 0,
      holderSeats: row.seatsHeld ?? 1,
      senateClass: row.senateClass ?? null,
    });
  }
  return [...byHolder.values()]
    .map((option) => ({
      ...option,
      seats: Math.min(option.holderSeats, limits.get(option.officeType) ?? 1),
    }))
    .sort((a, b) => b.seats - a.seats);
}

/** What the code page shows this account, or null when it is not a usable creator code. */
export async function loadCreatorSeatOffer(
  db: Db,
  input: { rawCode: string; userId: string; characterId: string | null; now?: Date }
): Promise<CreatorSeatOffer | null> {
  const doc = await findCreatorCode(db, input.rawCode, input.userId);
  if (!doc) return null;
  if (doc.creatorSeat) {
    return {
      status: "claimed",
      officeLabel: doc.creatorSeat.officeLabel,
      seats: doc.creatorSeat.seats,
    };
  }
  if (!input.characterId) return { status: "needs-character" };
  const character = await loadCreatorCharacter(db, input.userId, input.characterId);
  if (!character) return { status: "needs-character" };
  if (character.currentOffice) return { status: "already-in-office" };
  return {
    status: "open",
    options: await listCreatorSeatOptions(db, character, input.now ?? new Date()),
  };
}

async function writeTakeover(
  db: Db,
  session: ClientSession,
  args: {
    code: string;
    userId: string;
    character: CreatorCharacter;
    option: CreatorSeatOption;
    now: Date;
  }
): Promise<void> {
  const { code, userId, character, option, now } = args;
  const nppId = new ObjectId(option.nppId);
  const state = character.homeState;

  // Every write below repeats the condition it was offered under. A miss throws,
  // which rolls the whole handover back.
  const claimed = await worldAccessCodesCollection<WorldAccessCodeDoc>(db).updateOne(
    {
      code,
      kind: "creator",
      revokedAt: null,
      creatorSeat: { $exists: false },
      $or: [{ usesCount: 0 }, { usedByUserIds: userId }],
    },
    {
      $set: {
        creatorSeat: {
          userId,
          characterId: String(character._id),
          countryId: String(character.countryId),
          officeLabel: option.officeLabel,
          seats: option.seats,
          claimedAt: now,
        },
        usedByUserIds: [userId],
        usesCount: 1,
        lastUsedAt: now,
      },
    },
    { session }
  );
  if (claimed.modifiedCount !== 1) throw new SeatTakenError();

  const held = await electedOfficialsCollection(db)
    .find(
      {
        countryId: character.countryId,
        state,
        officeType: option.officeType,
        party: character.party,
        nppId,
        characterId: null,
      } as Filter<ElectedOfficial>,
      { session }
    )
    .toArray();
  const holderSeats = held.reduce((sum, row) => sum + (row.seatsHeld ?? 1), 0);
  if (holderSeats !== option.holderSeats) throw new SeatTakenError();
  const seats = option.seats;

  const newHolder = {
    characterId: character._id,
    characterName: character.name,
    nppId: null,
    isNPP: false,
    updatedAt: now,
  };
  let remaining = seats;
  for (const row of held) {
    if (remaining === 0) break;
    const rowSeats = row.seatsHeld ?? 1;
    const stillHeld = { _id: row._id, nppId, characterId: null } as Filter<ElectedOfficial>;
    if (rowSeats <= remaining) {
      const moved = await electedOfficialsCollection(db).updateOne(
        stillHeld,
        { $set: newHolder },
        { session }
      );
      if (moved.modifiedCount !== 1) throw new SeatTakenError();
      remaining -= rowSeats;
      continue;
    }
    // The new row copies the old one, so the same election still settles both.
    const kept = await electedOfficialsCollection(db).updateOne(
      { ...stillHeld, seatsHeld: rowSeats },
      { $set: { seatsHeld: rowSeats - remaining, updatedAt: now } },
      { session }
    );
    if (kept.modifiedCount !== 1) throw new SeatTakenError();
    await electedOfficialsCollection(db).insertOne(
      { ...row, ...newHolder, _id: new ObjectId(), seatsHeld: remaining, createdAt: now },
      { session }
    );
    remaining = 0;
  }

  const office = {
    type: option.officeType,
    state,
    ...(option.senateClass ? {} : { seatsHeld: seats }),
  } as OfficeType;
  const careerEvent: CareerEvent = {
    type: "appointed",
    office,
    officeLabel: `${option.officeLabel} (creator seat)`,
    party: character.party,
    partyCountryId: String(character.countryId),
    date: now,
  };
  const seated = await charactersCollection(db).updateOne(
    {
      _id: character._id,
      currentOffice: null,
      party: character.party,
      homeState: state,
    } as Filter<Character>,
    { $set: { currentOffice: office, updatedAt: now }, $push: { careerHistory: careerEvent } },
    { session }
  );
  if (seated.modifiedCount !== 1) throw new SeatTakenError();

  await nppsCollection(db).updateOne(
    { _id: nppId },
    holderSeats === seats
      ? { $set: { currentOffice: null, updatedAt: now } }
      : { $set: { "currentOffice.seatsHeld": holderSeats - seats, updatedAt: now } },
    { session }
  );
}

/** Hand the chosen seat to the creator and tell everyone where it came from. */
export async function claimCreatorSeat(
  db: Db,
  input: {
    rawCode: string;
    userId: string;
    characterId: string | null;
    nppId: string;
    officeType: string;
    now?: Date;
  }
): Promise<CreatorSeatClaim> {
  const now = input.now ?? new Date();
  const doc = await findCreatorCode(db, input.rawCode, input.userId);
  if (!doc) return { ok: false, status: 404, error: "That creator code is not available." };
  if (doc.creatorSeat) {
    return { ok: false, status: 409, error: "This code has already been used to take a seat." };
  }
  const character = input.characterId
    ? await loadCreatorCharacter(db, input.userId, input.characterId)
    : null;
  if (!character) {
    return { ok: false, status: 400, error: "Create your character before choosing a seat." };
  }
  if (character.currentOffice) {
    return { ok: false, status: 409, error: "Your character already holds an office." };
  }

  const options = await listCreatorSeatOptions(db, character, now);
  const option = options.find(
    (entry) => entry.nppId === input.nppId && entry.officeType === input.officeType
  );
  const taken = {
    ok: false,
    status: 409,
    error: "That seat is no longer available. Choose another one.",
  } as const;
  if (!option) return taken;

  try {
    await runRequiredTransaction((session) =>
      writeTakeover(db, session, {
        code: doc.code,
        userId: input.userId,
        character,
        option,
        now,
      })
    );
  } catch (error) {
    if (error instanceof SeatTakenError) return taken;
    throw error;
  }

  const seatText =
    option.seats < option.holderSeats
      ? `${option.seats} of the ${option.holderSeats} ${option.officeLabel} seats`
      : `the ${option.officeLabel} ${option.seats === 1 ? "seat" : `${option.seats} seats`}`;
  try {
    await createSystemNewsPost(
      `${character.name} has taken over ${seatText} held by ${option.holderName}. The seat was given through a creator code and is up for election as normal.`,
      "election",
      { title: `${character.name} takes a creator seat`, db }
    );
  } catch (error) {
    // The seat has changed hands. A missed notice must not report a failure.
    logger.error("creator-seat", "Failed to post the creator seat notice", { error });
  }
  return { ok: true, officeLabel: option.officeLabel, seats: option.seats };
}
