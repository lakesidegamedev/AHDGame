import { MongoClient, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeUsPresidentialNominees,
  findUsPresidentialPairIds,
} from "@/lib/countries/us/usPresidentialNomination";
import { ensureBoundedNpcCandidateGuards } from "@/lib/admin/seed/indexes/boundedNpcCandidates";
import { prepareCompatibleLegacyCandidacy } from "./activeCandidacy";
import type { Election, ElectionVoteTally } from "@/lib/db/types";
import { fileUsDualCandidacy } from "@/lib/countries/us/usDualCandidacyFiling";
import { recoverUsNominationWindows } from "@/lib/countries/us/usNominationRecovery";
import type { ElectionCandidate } from "@/lib/db/types";
import { finishFinalizedElectionCleanup } from "@/lib/elections/resolution/finalizedElectionCleanup";
vi.mock("@/lib/turn/partyOrg", () => ({ updatePartyPresence: vi.fn() }));
vi.mock("@/lib/wiki/updatePoliticianPageOnElection", () => ({
  updatePoliticianPagesAfterElection: vi.fn(),
}));

const uri = process.env.FEDERATION_TEST_MONGO_URI;
describe.skipIf(!uri)("US presidential nomination on isolated Mongo", () => {
  let client: MongoClient;
  let name: string;
  beforeAll(async () => {
    const address = new URL(uri!);
    if (address.protocol !== "mongodb:" || !["localhost", "127.0.0.1"].includes(address.hostname))
      throw new Error("Loopback test database required");
    client = new MongoClient(uri!);
    await client.connect();
  });
  beforeEach(async () => {
    name = `ahd_test_nomination_${new ObjectId().toHexString()}`;
    await ensureBoundedNpcCandidateGuards(client.db(name));
  });
  afterEach(async () => {
    await client.db(name).dropDatabase();
  });
  afterAll(async () => {
    await client?.close();
  });
  it("withdraws and cleans an open Senate race atomically and tolerates replay", async () => {
    const db = client.db(name),
      presidentElection = new ObjectId(),
      senateElection = new ObjectId();
    const person = new ObjectId(),
      president = new ObjectId(),
      senate = new ObjectId();
    const now = new Date("2026-01-01");
    await db
      .collection("gameState")
      .insertOne({ _id: "current" as never, usDualCandidacyEnabled: false });
    await db.collection("elections").insertOne({
      _id: presidentElection,
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryEndTurn: 10,
    });
    await db.collection("elections").insertOne({
      _id: senateElection,
      countryId: "US",
      electionType: "senate",
      status: "active",
    });
    await db.collection("electionCandidates").insertMany([
      {
        _id: president,
        electionId: presidentElection,
        characterId: person,
        status: "active",
        candidacyException: "us_presidential_primary",
      },
      {
        _id: senate,
        electionId: senateElection,
        characterId: person,
        status: "active",
        candidacyException: "us_senate",
      },
    ]);
    await db
      .collection("campaigns")
      .insertOne({ electionId: senateElection, candidateId: person, status: "active" });
    await db
      .collection("electedOfficials")
      .insertOne({ characterId: person, officeType: "senator" });
    await db.collection("electionVoteTallies").insertOne({
      electionId: senateElection,
      state: "CA",
      totalVotes: { [senate.toString()]: 100 },
      candidateNames: { [senate.toString()]: "Candidate" },
      candidateParties: { [senate.toString()]: "1" },
    });
    expect(
      await finalizeUsPresidentialNominees(
        db,
        presidentElection,
        [president],
        [president.toString()],
        "turn:10",
        {},
        now,
        9
      )
    ).toEqual([senate]);
    expect(
      await finalizeUsPresidentialNominees(
        db,
        presidentElection,
        [president],
        [president.toString()],
        "turn:10",
        {},
        now,
        9
      )
    ).toEqual([]);
    expect(await db.collection("electionCandidates").findOne({ _id: senate })).toMatchObject({
      status: "withdrawn",
      withdrawalReason: "presidential_nomination",
    });
    expect(await db.collection("electionCandidates").findOne({ _id: president })).toMatchObject({
      status: "active",
      presidentialNomineeAt: now,
    });
    expect(
      await db.collection("elections").findOne({
        _id: presidentElection,
        countryId: "US",
        electionType: "president",
        status: "active",
        primaryEndTurn: 10,
      })
    ).toMatchObject({
      usPrimaryNomination: { boundary: "turn:10", winnerIds: [president.toString()] },
    });
    await expect(
      finalizeUsPresidentialNominees(
        db,
        presidentElection,
        [president],
        [new ObjectId().toString()],
        "turn:10",
        {},
        now,
        9
      )
    ).rejects.toThrow("nomination changed");
    expect(
      (await db.collection("electionCandidates").findOne({ _id: president }))?.candidacyException
    ).toBeUndefined();
    expect(await db.collection("campaigns").findOne({ electionId: senateElection })).toMatchObject({
      status: "archived",
    });
    expect(await db.collection("electedOfficials").findOne({ characterId: person })).toMatchObject({
      officeType: "senator",
    });
    expect(
      await db.collection("electionVoteTallies").findOne({ electionId: senateElection })
    ).toMatchObject({ totalVotes: {} });
    await expect(
      db.collection("electionCandidates").insertOne({
        electionId: new ObjectId(),
        characterId: person,
        status: "active",
        candidacyException: "us_senate",
      })
    ).rejects.toMatchObject({ code: 11000 });
  });
  it("leaves a closed Senate ballot intact while awaiting certification", async () => {
    const db = client.db(name),
      presidential = new ObjectId(),
      senateRace = new ObjectId();
    const person = new ObjectId(),
      nominee = new ObjectId(),
      senate = new ObjectId();
    await db.collection("elections").insertOne({
      _id: presidential,
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryEndTurn: 10,
    });
    await db
      .collection("elections")
      .insertOne({ _id: senateRace, countryId: "US", electionType: "senate", status: "completed" });
    await db.collection("electionCandidates").insertMany([
      {
        _id: nominee,
        electionId: presidential,
        characterId: person,
        status: "active",
        candidacyException: "us_presidential_primary",
      },
      {
        _id: senate,
        electionId: senateRace,
        characterId: person,
        status: "active",
        candidacyException: "us_senate",
      },
    ]);
    await expect(
      finalizeUsPresidentialNominees(
        db,
        presidential,
        [nominee],
        [nominee.toString()],
        "turn:10",
        {},
        new Date(),
        9
      )
    ).resolves.toEqual([]);
    expect(await db.collection("electionCandidates").findOne({ _id: senate })).toMatchObject({
      status: "active",
    });
    expect(await db.collection("electionCandidates").findOne({ _id: nominee })).toMatchObject({
      candidacyException: "us_presidential_primary",
      presidentialNomineeAt: expect.any(Date),
    });
    await finishFinalizedElectionCleanup(
      db,
      { _id: senateRace, countryId: "US", electionType: "senate" } as Election,
      { seatsEstimate: { [senate.toString()]: 1 } } as ElectionVoteTally,
      new Date()
    );
    expect(await db.collection("electionCandidates").findOne({ _id: nominee })).toMatchObject({
      status: "active",
      presidentialNomineeAt: expect.any(Date),
      candidacyException: "us_presidential_primary",
    });
    await db.collection("gameState").insertOne({
      _id: "current" as never,
      currentTurn: 9,
      isProcessing: false,
      usDualCandidacyEnabled: true,
    });
    const newSenate = new ObjectId();
    await db.collection("elections").insertOne({
      _id: newSenate,
      countryId: "US",
      electionType: "senate",
      status: "active",
      primaryEndTurn: 20,
    });
    await expect(
      fileUsDualCandidacy(
        db,
        {
          electionId: newSenate,
          countryId: "US",
          characterId: person,
          characterName: "Candidate",
          party: "1",
          status: "active",
          enteredAt: new Date(),
        },
        9
      )
    ).rejects.toThrow();
  });
  it("preserves a closed Senate ballot while nominating a president", async () => {
    const db = client.db(name),
      presidential = new ObjectId(),
      senateRace = new ObjectId(),
      person = new ObjectId(),
      nominee = new ObjectId(),
      senate = new ObjectId();
    await db.collection("elections").insertMany([
      {
        _id: presidential,
        countryId: "US",
        electionType: "president",
        status: "active",
        primaryEndTurn: 10,
      },
      { _id: senateRace, countryId: "US", electionType: "senate", status: "active", endTurn: 9 },
    ]);
    await db.collection("electionCandidates").insertMany([
      {
        _id: nominee,
        electionId: presidential,
        characterId: person,
        status: "active",
        candidacyException: "us_presidential_primary",
      },
      {
        _id: senate,
        electionId: senateRace,
        characterId: person,
        status: "active",
        candidacyException: "us_senate",
      },
    ]);
    await expect(
      finalizeUsPresidentialNominees(
        db,
        presidential,
        [nominee],
        [nominee.toString()],
        "turn:10",
        {},
        new Date(),
        9
      )
    ).resolves.toEqual([]);
    expect(await db.collection("electionCandidates").findOne({ _id: senate })).toMatchObject({
      status: "active",
    });
    expect(await db.collection("electionCandidates").findOne({ _id: nominee })).toMatchObject({
      presidentialNomineeAt: expect.any(Date),
      candidacyException: "us_presidential_primary",
    });
  });
  it("does not admit a Senate filing after a concurrently committed nomination", async () => {
    const db = client.db(name);
    const presidential = new ObjectId(),
      senateRace = new ObjectId(),
      person = new ObjectId(),
      nominee = new ObjectId();
    await db.collection("elections").insertOne({
      _id: presidential,
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryEndTurn: 10,
    });
    await db
      .collection("elections")
      .insertOne({ _id: senateRace, countryId: "US", electionType: "senate", status: "active" });
    await db.collection("electionCandidates").insertOne({
      _id: nominee,
      electionId: presidential,
      characterId: person,
      status: "active",
      candidacyException: "us_presidential_primary",
    });
    const [nomination] = await Promise.allSettled([
      finalizeUsPresidentialNominees(
        db,
        presidential,
        [nominee],
        [nominee.toString()],
        "turn:10",
        {},
        new Date(),
        9
      ),
      db.collection("electionCandidates").insertOne({
        electionId: senateRace,
        characterId: person,
        status: "active",
        candidacyException: "us_senate",
      }),
    ]);
    if (nomination.status === "rejected")
      await finalizeUsPresidentialNominees(
        db,
        presidential,
        [nominee],
        [nominee.toString()],
        "turn:10",
        {},
        new Date(),
        9
      );
    expect(
      await db
        .collection("electionCandidates")
        .countDocuments({ electionId: senateRace, characterId: person, status: "active" })
    ).toBe(0);
    expect(await db.collection("electionCandidates").findOne({ _id: nominee })).toHaveProperty(
      "presidentialNomineeAt"
    );
  });
  it("qualifies a legacy Senate row for presidential entry without weakening other races", async () => {
    const db = client.db(name),
      senate = new ObjectId(),
      person = new ObjectId();
    const election = {
      _id: new ObjectId(),
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryEndTurn: 10,
    } as Election;
    await db
      .collection("gameState")
      .insertOne({ _id: "current" as never, usDualCandidacyEnabled: true });
    await db
      .collection("elections")
      .insertOne({ _id: senate, countryId: "US", electionType: "senate", status: "active" });
    await db
      .collection("electionCandidates")
      .insertOne({ electionId: senate, characterId: person, status: "active" });
    expect(
      await prepareCompatibleLegacyCandidacy(db, person, {
        election,
        currentTurn: 9,
        now: new Date(),
      })
    ).toBe(true);
    expect(
      await db.collection("electionCandidates").findOne({ characterId: person })
    ).toMatchObject({ candidacyException: "us_senate" });
    await db.collection("electionCandidates").insertOne({
      electionId: election._id,
      characterId: person,
      status: "active",
      candidacyException: "us_presidential_primary",
    });
    await expect(
      db
        .collection("electionCandidates")
        .insertOne({ electionId: new ObjectId(), characterId: person, status: "active" })
    ).rejects.toMatchObject({ code: 11000 });
  });
  it("routes an unmarked admitted pair but leaves a standalone tagged presidential race alone", async () => {
    const db = client.db(name),
      presidential = new ObjectId(),
      senate = new ObjectId(),
      person = new ObjectId();
    const president = {
      _id: presidential,
      countryId: "US",
      electionType: "president",
      status: "active",
    } as Election;
    await db
      .collection("elections")
      .insertOne({ _id: senate, countryId: "US", electionType: "senate", status: "active" });
    await db.collection("electionCandidates").insertOne({
      electionId: presidential,
      characterId: person,
      status: "active",
      candidacyException: "us_presidential_primary",
    });
    expect(await findUsPresidentialPairIds(db, [president])).toEqual([]);
    await db.collection("electionCandidates").insertOne({
      electionId: senate,
      characterId: person,
      status: "active",
      candidacyException: "us_senate",
    });
    expect(await findUsPresidentialPairIds(db, [president])).toEqual([presidential]);
  });
  it.each(["senate", "president"])(
    "files the approved pair starting with %s and fences turns",
    async (first) => {
      const db = client.db(name),
        person = new ObjectId(),
        senate = new ObjectId(),
        president = new ObjectId();
      await db
        .collection("gameState")
        .insertOne({ _id: "current" as never, currentTurn: 9, isProcessing: false });
      await db.collection("elections").insertMany([
        {
          _id: senate,
          countryId: "US",
          electionType: "senate",
          status: "active",
          primaryEndTurn: 20,
        },
        {
          _id: president,
          countryId: "US",
          electionType: "president",
          status: "active",
          primaryEndTurn: 10,
        },
      ]);
      const candidate = (kind: string) =>
        ({
          electionId: kind === "senate" ? senate : president,
          countryId: "US",
          characterId: person,
          characterName: "Candidate",
          party: "1",
          status: "active",
          enteredAt: new Date(),
          candidacyException: kind === "senate" ? "us_senate" : "us_presidential_primary",
        }) as Omit<ElectionCandidate, "_id">;
      await fileUsDualCandidacy(db, candidate(first), 9);
      await expect(
        fileUsDualCandidacy(db, candidate(first === "senate" ? "president" : "senate"), 9)
      ).rejects.toThrow();
      await db
        .collection("gameState")
        .updateOne({ _id: "current" as never }, { $set: { usDualCandidacyEnabled: true } });
      await fileUsDualCandidacy(db, candidate(first === "senate" ? "president" : "senate"), 9);
      expect(
        await db
          .collection("electionCandidates")
          .countDocuments({ characterId: person, status: "active" })
      ).toBe(2);
      await db
        .collection("gameState")
        .updateOne({ _id: "current" as never }, { $set: { isProcessing: true } });
      await expect(
        fileUsDualCandidacy(db, { ...candidate("senate"), characterId: new ObjectId() }, 9)
      ).rejects.toThrow();
    }
  );
  it("rejects stale primary windows and a pending turn recovery", async () => {
    const db = client.db(name),
      person = new ObjectId(),
      president = new ObjectId();
    await db.collection("gameState").insertOne({
      _id: "current" as never,
      currentTurn: 10,
      isProcessing: false,
      usDualCandidacyEnabled: true,
    });
    await db.collection("elections").insertOne({
      _id: president,
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryEndTurn: 10,
    });
    const candidate = {
      electionId: president,
      countryId: "US",
      characterId: person,
      characterName: "Candidate",
      party: "1",
      status: "active",
      enteredAt: new Date(),
      candidacyException: "us_presidential_primary",
    } as Omit<ElectionCandidate, "_id">;
    await expect(fileUsDualCandidacy(db, candidate, 9)).rejects.toThrow();
    await db
      .collection("gameState")
      .updateOne(
        { _id: "current" as never },
        { $set: { currentTurn: 9, processingTargetTurn: 10 } }
      );
    await expect(fileUsDualCandidacy(db, candidate, 9)).rejects.toThrow();
    expect(await db.collection("electionCandidates").countDocuments({ characterId: person })).toBe(
      0
    );
  });
  it("rejects closed Senate primaries and generals but permits an open general-only race", async () => {
    const db = client.db(name),
      senate = new ObjectId(),
      person = new ObjectId();
    await db
      .collection("gameState")
      .insertOne({ _id: "current" as never, currentTurn: 10, isProcessing: false });
    await db.collection("elections").insertOne({
      _id: senate,
      countryId: "US",
      electionType: "senate",
      status: "active",
      primaryEndTurn: 10,
      endTurn: 20,
    });
    const candidate = {
      electionId: senate,
      countryId: "US",
      characterId: person,
      characterName: "Candidate",
      party: "1",
      status: "active",
      enteredAt: new Date(),
      candidacyException: "us_senate",
    } as Omit<ElectionCandidate, "_id">;
    await expect(fileUsDualCandidacy(db, candidate, 9)).rejects.toThrow();
    await db
      .collection("elections")
      .updateOne({ _id: senate }, { $unset: { primaryEndTurn: "" }, $set: { endTurn: 10 } });
    await expect(fileUsDualCandidacy(db, candidate, 9)).rejects.toThrow();
    await db.collection("elections").updateOne({ _id: senate }, { $set: { endTurn: 11 } });
    await expect(fileUsDualCandidacy(db, candidate, 9)).resolves.toHaveProperty("insertedId");
  });
  it("permits a general-only presidential race whose seed still stamps a primary boundary", async () => {
    const db = client.db(name),
      person = new ObjectId(),
      president = new ObjectId();
    await db.collection("gameState").insertOne({
      _id: "current" as never,
      currentTurn: 2,
      isProcessing: false,
      usDualCandidacyEnabled: true,
    });
    await db.collection("elections").insertOne({
      _id: president,
      countryId: "US",
      electionType: "president",
      status: "active",
      primaryDurationHours: 0,
      primaryEndTurn: 1,
      primaryEndTime: new Date("2026-12-28T01:30:00.000Z"),
      endTurn: 13,
    });
    const candidate = {
      electionId: president,
      countryId: "US",
      characterId: person,
      characterName: "Candidate",
      party: "1",
      status: "active",
      enteredAt: new Date(),
      candidacyException: "us_presidential_primary",
    } as Omit<ElectionCandidate, "_id">;
    await expect(fileUsDualCandidacy(db, candidate, 2)).resolves.toHaveProperty("insertedId");
    await db
      .collection("elections")
      .updateOne({ _id: president }, { $set: { endTurn: 2 } });
    await expect(
      fileUsDualCandidacy(db, { ...candidate, characterId: new ObjectId() }, 2)
    ).rejects.toThrow();
  });
  it("retries against a forced primary close that races the actual filing transaction", async () => {
    const db = client.db(name),
      senate = new ObjectId(),
      person = new ObjectId();
    await db.collection("gameState").insertOne({
      _id: "current" as never,
      currentTurn: 9,
      isProcessing: false,
      usDualCandidacyEnabled: true,
    });
    await db.collection("elections").insertOne({
      _id: senate,
      countryId: "US",
      electionType: "senate",
      status: "active",
      primaryEndTurn: 10,
      endTurn: 20,
    });
    const candidate = {
      electionId: senate,
      countryId: "US",
      characterId: person,
      characterName: "Candidate",
      party: "1",
      status: "active",
      enteredAt: new Date(),
    } as Omit<ElectionCandidate, "_id">;
    let release!: () => void,
      signal!: () => void,
      first = true;
    const ready = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const filing = fileUsDualCandidacy(db, candidate, 9, {
      afterElectionRead: async () => {
        if (first) {
          first = false;
          signal();
          await proceed;
        }
      },
    });
    await ready;
    await db.collection("elections").updateOne({ _id: senate }, { $set: { primaryEndTurn: 9 } });
    release();
    await expect(filing).rejects.toThrow();
    expect(await db.collection("electionCandidates").countDocuments({ characterId: person })).toBe(
      0
    );
  });
  it("keeps standalone filing untagged and available during a turn while the gate is disabled", async () => {
    const db = client.db(name),
      senate = new ObjectId(),
      person = new ObjectId();
    await db
      .collection("gameState")
      .insertOne({ _id: "current" as never, currentTurn: 9, isProcessing: true });
    await db.collection("elections").insertOne({
      _id: senate,
      countryId: "US",
      electionType: "senate",
      status: "active",
      primaryEndTurn: 10,
      endTurn: 20,
    });
    await fileUsDualCandidacy(
      db,
      {
        electionId: senate,
        countryId: "US",
        characterId: person,
        characterName: "Candidate",
        party: "1",
        status: "active",
        enteredAt: new Date(),
      },
      9
    );
    expect(
      (await db.collection("electionCandidates").findOne({ characterId: person }))
        ?.candidacyException
    ).toBeUndefined();
  });
  it("reopens a completed unresolved presidential nomination with its full general window", async () => {
    const db = client.db(name),
      electionId = new ObjectId();
    const now = new Date("2026-01-01");
    await db.collection("elections").insertOne({
      _id: electionId,
      countryId: "US",
      electionType: "president",
      status: "completed",
      primaryEndTurn: 6,
      endTurn: 10,
      usDualNominationPending: true,
    });
    await db.collection("electionCandidates").insertOne({
      electionId,
      characterId: new ObjectId(),
      status: "active",
      candidacyException: "us_presidential_primary",
    });
    await recoverUsNominationWindows(db, now, 12);
    expect(await db.collection("elections").findOne({ _id: electionId })).toMatchObject({
      status: "active",
      endTurn: 16,
      usDualNominationPending: true,
    });
    await recoverUsNominationWindows(db, now, 12);
    expect(await db.collection("elections").findOne({ _id: electionId })).toMatchObject({
      endTurn: 16,
    });
    await recoverUsNominationWindows(db, now, 16);
    expect(await db.collection("elections").findOne({ _id: electionId })).toMatchObject({
      endTurn: 20,
    });
  });
});
