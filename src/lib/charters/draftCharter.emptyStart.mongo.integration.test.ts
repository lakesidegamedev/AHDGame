/** Historical party-name filing in an empty start uses real isolated Mongo. */
import { MongoClient, ObjectId, type Db } from "mongodb";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { GOVERNANCE_WRITE_GUARD_INDEXES } from "@/lib/admin/seed/indexes/writeGuardSpecs";
import { draftCharter } from "./draftCharter";
const uri = process.env.FEDERATION_TEST_MONGO_URI;
describe.skipIf(!uri)("1991 empty-start historical party names on isolated Mongo", () => {
  let client: MongoClient;
  beforeAll(async () => {
    const address = new URL(uri!);
    if (address.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(address.hostname))
      throw new Error("Isolated loopback Mongo required");
    client = new MongoClient(uri!, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
  });
  afterAll(async () => {
    await client?.close();
  });
  async function fixture() {
    const db = client.db(`ahd_test_empty_party_names_${new ObjectId()}`);
    const founders = [new ObjectId(), new ObjectId(), new ObjectId()];
    await db
      .collection("characters")
      .insertMany(
        founders.map((_id) => ({ _id, userId: new ObjectId(), countryId: "UK", homeState: "NIR" }))
      );
    await db.collection<{ _id: string; [key: string]: unknown }>("gameState").insertOne({
      _id: "current",
      preset: "1991-default",
      startingPartiesMode: "none",
      currentTurn: 50,
    });
    await db
      .collection<{ _id: string; [key: string]: unknown }>("countryGameStates")
      .insertOne({ _id: "UK", enabledForPlayers: true });
    for (const [collection, keys, options] of GOVERNANCE_WRITE_GUARD_INDEXES) {
      if (collection === "partyCharters")
        await db.collection(collection).createIndex(keys, options);
    }
    return { db, founders };
  }
  function file(db: Db, founders: ObjectId[]) {
    return draftCharter(
      {
        countryId: "UK",
        proposedName: "Ulster Unionist Party",
        proposedAbbr: "UUP",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founders,
        proposedBy: founders[0]!,
        now: new Date("2026-10-04T00:00:00Z"),
      },
      db
    );
  }
  it("records a real UUP charter with its historical abbreviation and prevents a second draft", async () => {
    const { db, founders } = await fixture();
    try {
      expect((await file(db, founders)).ok).toBe(true);
      const charter = await db.collection("partyCharters").findOne();
      expect(charter).toMatchObject({
        countryId: "UK",
        proposedName: "Ulster Unionist Party",
        proposedAbbr: "UUP",
        status: "pending-signatures",
        expiresOnTurn: expect.any(Number),
      });
      expect(await db.collection("partyCharters").countDocuments()).toBe(1);
      expect(await file(db, founders)).toEqual({ ok: false, reason: "abbreviation-taken" });
    } finally {
      await db.dropDatabase();
    }
  });
  it.each([
    ["name", { proposedName: "  COMMON GROUND PARTY  ", proposedAbbr: "OTHER" }],
    ["abbreviation", { proposedName: "Other Party", proposedAbbr: " cgp " }],
  ] as const)("reserves a normalized %s once across concurrent filings", async (field, second) => {
    const { db, founders } = await fixture();
    try {
      const first = {
        countryId: "UK" as const,
        proposedName: "Common Ground Party",
        proposedAbbr: "CGP",
        platform: { economic: 0, social: 0 },
        foundersCharacterIds: founders,
        proposedBy: founders[0]!,
      };
      const results = await Promise.allSettled([
        draftCharter(first, db),
        draftCharter({ ...first, ...second }, db),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled" && result.value.ok)
      ).toHaveLength(1);
      const rejected = results.find((result) => result.status === "rejected");
      if (rejected?.status === "rejected") {
        expect(rejected.reason).toMatchObject({
          status: 409,
          details: { reason: `${field}-taken` },
        });
      } else {
        expect(results).toContainEqual({
          status: "fulfilled",
          value: { ok: false, reason: `${field}-taken` },
        });
      }
      expect(await db.collection("partyCharters").countDocuments()).toBe(1);
    } finally {
      await db.dropDatabase();
    }
  });

  it.each(["default", "background", "existingParty"])(
    "keeps the %s reservation or collision protection",
    async (mode) => {
      const { db, founders } = await fixture();
      try {
        if (mode === "default")
          await db
            .collection<{ _id: string; [key: string]: unknown }>("gameState")
            .updateOne({ _id: "current" }, { $set: { startingPartiesMode: "default" } });
        if (mode === "background")
          await db
            .collection<{ _id: string; [key: string]: unknown }>("countryGameStates")
            .updateOne({ _id: "UK" }, { $set: { enabledForPlayers: false } });
        if (mode === "existingParty")
          await db
            .collection("politicalParties")
            .insertOne({ countryId: "UK", name: "Ulster Unionist Party", abbreviation: "UUP" });
        expect(await file(db, founders)).toEqual({ ok: false, reason: "abbreviation-taken" });
        expect(await db.collection("partyCharters").countDocuments()).toBe(0);
      } finally {
        await db.dropDatabase();
      }
    }
  );
});
