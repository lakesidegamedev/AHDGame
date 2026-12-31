import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";

vi.mock("@/lib/db/runRequiredTransaction", () => ({
  runRequiredTransaction: (body: (session: ClientSession) => Promise<unknown>) =>
    body({ inTransaction: () => true } as ClientSession),
}));

import { mintWorldAccessCodes } from "@/lib/auth/worldAccess";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { claimCreatorSeat, loadCreatorSeatOffer, parliamentOffices } from "./creatorSeat";

const NOW = new Date("2027-01-10T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const CODE = "TEST-CREATOR";
const userId = new ObjectId();
const characterId = new ObjectId();
const nppId = new ObjectId();
let db: Db;

const ids = { rawCode: CODE, userId: String(userId), characterId: String(characterId), now: NOW };

function seat(overrides: Document = {}): Document {
  return {
    _id: new ObjectId(),
    countryId: "DE",
    state: "DE_ALL",
    officeType: "bundestag",
    party: "1",
    characterId: null,
    characterName: "Computer Holder",
    isNPP: true,
    nppId,
    seatsHeld: 30,
    ...overrides,
  };
}

/** Other parties' seats, so the chamber has 600 in all and the limit is 60. */
function restOfChamber(seats: number): Document {
  return seat({ party: "9", nppId: new ObjectId(), seatsHeld: seats });
}

async function openSeats() {
  const offer = await loadCreatorSeatOffer(db, ids);
  return offer?.status === "open" ? offer.options : null;
}

beforeEach(async () => {
  db = createInMemoryDb() as unknown as Db;
  await mintWorldAccessCodes(db, { customCode: CODE, creatorSeat: true, actor: "test" });
  await db.collection("characters").insertOne({
    _id: characterId,
    userId,
    name: "New Creator",
    party: "1",
    homeState: "DE_ALL",
    countryId: "DE",
    currentOffice: null,
  });
  await db.collection("npps").insertOne({
    _id: nppId,
    name: "Computer Holder",
    currentOffice: { type: "bundestag", state: "DE_ALL", seatsHeld: 40 },
  });
  await db.collection("elections").insertOne({
    countryId: "DE",
    state: "DE_ALL",
    electionType: "bundestag",
    status: "upcoming",
    endTime: new Date(NOW.getTime() + 120 * HOUR),
  });
});

describe("creator seat codes", () => {
  it("hands over every row the NPP holds and keeps the party's seats unchanged", async () => {
    await db
      .collection("electedOfficials")
      .insertMany([seat(), seat({ seatsHeld: 10, seatSource: "list" }), restOfChamber(560)]);

    const options = await openSeats();
    expect(options).toHaveLength(1);
    expect(options?.[0].seats).toBe(40);

    const result = await claimCreatorSeat(db, {
      ...ids,
      nppId: String(nppId),
      officeType: "bundestag",
    });
    expect(result).toMatchObject({ ok: true, seats: 40 });

    const rows = await db.collection("electedOfficials").find({ party: "1" }).toArray();
    expect(rows.map((row) => row.seatsHeld).sort()).toEqual([10, 30]);
    for (const row of rows) {
      expect(row).toMatchObject({ party: "1", isNPP: false, nppId: null });
      expect(String(row.characterId)).toBe(String(characterId));
    }
    const character = await db.collection("characters").findOne({ _id: characterId });
    expect(character?.currentOffice).toEqual({
      type: "bundestag",
      state: "DE_ALL",
      seatsHeld: 40,
    });
    expect(character?.careerHistory[0].officeLabel).toContain("creator seat");
    expect((await db.collection("npps").findOne({ _id: nppId }))?.currentOffice).toBeNull();
    expect(await db.collection("newsPosts").countDocuments({})).toBe(1);
  });

  it("gives at most a tenth of the chamber and leaves the rest with the NPP", async () => {
    const electionId = new ObjectId();
    await db
      .collection("electedOfficials")
      .insertMany([seat({ seatsHeld: 150, electionId }), restOfChamber(450)]);
    expect(await openSeats()).toMatchObject([{ seats: 60, holderSeats: 150 }]);

    const result = await claimCreatorSeat(db, {
      ...ids,
      nppId: String(nppId),
      officeType: "bundestag",
    });
    expect(result).toMatchObject({ ok: true, seats: 60 });

    const rows = await db.collection("electedOfficials").find({ party: "1" }).toArray();
    expect(rows).toHaveLength(2);
    const mine = rows.find((row) => row.characterId);
    const theirs = rows.find((row) => row.nppId);
    expect(mine).toMatchObject({ seatsHeld: 60, isNPP: false, nppId: null });
    expect(String(mine?.electionId)).toBe(String(electionId));
    expect(theirs).toMatchObject({ seatsHeld: 90, characterName: "Computer Holder" });
    const npp = await db.collection("npps").findOne({ _id: nppId });
    expect(npp?.currentOffice).toMatchObject({ type: "bundestag", seatsHeld: 90 });
    const post = await db.collection("newsPosts").findOne({});
    expect(post?.content).toContain("60 of the 150 Member of Bundestag seats");
  });

  it("never offers a player's seat, another party's seat or another region's seat", async () => {
    await db
      .collection("electedOfficials")
      .insertMany([
        seat({ nppId: null, isNPP: false, characterId: new ObjectId() }),
        seat({ party: "2" }),
        seat({ state: "DE_OTHER" }),
        seat({ officeType: "chancellor" }),
      ]);
    expect(await openSeats()).toEqual([]);
  });

  it("does not offer a politician who also holds a ministry or leads the party", async () => {
    await db.collection("electedOfficials").insertOne(seat());
    await db.collection("cabinetMembers").insertOne({ countryId: "DE", nppId });
    expect(await openSeats()).toEqual([]);
    await db.collection("cabinetMembers").deleteMany({});
    await db.collection("politicalParties").insertOne({ chairId: nppId });
    expect(await openSeats()).toEqual([]);
  });

  it("offers a seat only when its next race is scheduled and two days away", async () => {
    await db.collection("electedOfficials").insertOne(seat());
    const closeIn = (hours: number) =>
      db
        .collection("elections")
        .updateMany({}, { $set: { endTime: new Date(NOW.getTime() + hours * HOUR) } });
    await closeIn(47);
    expect(await openSeats()).toEqual([]);
    await closeIn(49);
    expect(await openSeats()).toHaveLength(1);
    await db.collection("elections").deleteMany({});
    expect(await openSeats()).toEqual([]);
  });

  it("works once, and only for the account that first used the code", async () => {
    await db.collection("electedOfficials").insertMany([seat(), restOfChamber(570)]);
    const pick = { nppId: String(nppId), officeType: "bundestag" };
    expect((await claimCreatorSeat(db, { ...ids, ...pick })).ok).toBe(true);
    expect(await claimCreatorSeat(db, { ...ids, ...pick })).toMatchObject({ status: 409 });
    expect(await loadCreatorSeatOffer(db, ids)).toMatchObject({ status: "claimed", seats: 30 });
    const stranger = { ...ids, userId: String(new ObjectId()) };
    expect(await loadCreatorSeatOffer(db, stranger)).toBeNull();
    expect(await claimCreatorSeat(db, { ...stranger, ...pick })).toMatchObject({ status: 404 });
  });

  it("ignores ordinary access codes and asks for a character first", async () => {
    await mintWorldAccessCodes(db, { customCode: "PLAIN-CODE", actor: "test" });
    expect(await loadCreatorSeatOffer(db, { ...ids, rawCode: "PLAIN-CODE" })).toBeNull();
    expect(await loadCreatorSeatOffer(db, { ...ids, characterId: null })).toEqual({
      status: "needs-character",
    });
  });

  it("reads the parliament of the live era", () => {
    const keys = (country: "RU" | "UKR" | "DE") =>
      parliamentOffices(country, "2027-default").map((office) => office.key);
    expect(keys("RU")).toContain("dumaDeputy");
    expect(keys("UKR")).toEqual(["radaDeputy"]);
    expect(keys("DE")).toEqual(["bundestag"]);
    expect(parliamentOffices("UKR", "1991-default").map((o) => o.key)).not.toContain("radaDeputy");
  });
});
