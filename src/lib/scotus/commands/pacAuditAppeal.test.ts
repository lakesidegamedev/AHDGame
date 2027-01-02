import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: async () => 100 }));
vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn(async () => undefined) }));
vi.mock("@/lib/discordWebhooks", () => ({
  sendNewsEvent: vi.fn(async () => undefined),
  DISCORD_COLORS: {},
}));

import {
  fileConstitutionalChallenge,
  listChallengeableTargets,
  settlePendingConstitutionalChallenges,
} from "./constitutionalChallenge";
import { fileNppConstitutionalChallenge } from "./nppChallenge";

const head = { _id: new ObjectId(), name: "PAC Head", countryId: "US" };
const groupId = new ObjectId();
let memory: ReturnType<typeof createInMemoryDb>;
let db: Db;

const appeal = () =>
  fileConstitutionalChallenge(db, head, {
    targetType: "pac_audit",
    targetId: groupId.toString(),
  });
const readGroup = () => memory.collection("politicalGroups").findOne({ _id: groupId });
const seatBench = (economicLean: number) =>
  memory.seed(
    "supremeCourtSeats",
    [1, 2, 3].map((seatNumber) => ({
      _id: new ObjectId(),
      countryId: "US",
      seatNumber,
      justiceMode: "npp",
      justiceNppId: new ObjectId(),
      economicLean,
      socialLean: 0,
    }))
  );

beforeEach(() => {
  memory = createInMemoryDb();
  db = memory as unknown as Db;
  memory.seed("politicalGroups", [
    {
      _id: groupId,
      name: "Example PAC",
      countryId: "US",
      headCharacterId: head._id,
      treasury: 900,
      scrutiny: 60,
      restrictedUntilTurn: 120,
      lastAudit: { turn: 96, fineAmount: 100 },
    },
  ]);
});

describe("appealing a PAC audit", () => {
  it("refunds the fine and lifts the freeze when the court quashes it", async () => {
    seatBench(3);
    const filed = await appeal();
    expect(filed).toMatchObject({
      ok: true,
      challenge: { filedByRole: "pac_head", votingClosesAtTurn: 119 },
    });
    expect(await settlePendingConstitutionalChallenges(db, 101, new Date())).toBe(1);
    expect(await readGroup()).toMatchObject({
      treasury: 1_000,
      restrictedUntilTurn: null,
      lastAudit: null,
      scrutiny: 30,
    });
    expect(memory.collection("politicalGroupLedger").docs[0]).toMatchObject({
      type: "audit_refund",
      amount: 100,
    });
  });

  it("leaves the penalty standing when the court upholds it, with no second appeal", async () => {
    seatBench(-3);
    expect((await listChallengeableTargets(db, "US", [], head._id))[0]?.targetType).toBe(
      "pac_audit"
    );
    await appeal();
    await settlePendingConstitutionalChallenges(db, 101, new Date());
    expect(await readGroup()).toMatchObject({ treasury: 900, restrictedUntilTurn: 120 });
    expect(await listChallengeableTargets(db, "US", [], head._id)).toEqual([]);
  });

  it("is open only to the head of the audited PAC", async () => {
    memory.seed("politicalParties", [
      { _id: new ObjectId(), countryId: "US", chairId: new ObjectId() },
    ]);
    const chairId = (await memory.collection("politicalParties").findOne({}))!.chairId as ObjectId;
    expect(
      await fileConstitutionalChallenge(
        db,
        { _id: chairId, name: "Chair", countryId: "US" },
        { targetType: "pac_audit", targetId: groupId.toString() }
      )
    ).toMatchObject({ ok: false, status: 404 });
  });
});

describe("NPP governors at the Supreme Court", () => {
  it("files against a rival party's order once, in time for a ruling", async () => {
    const issuer = new ObjectId();
    const governor = new ObjectId();
    const orderId = new ObjectId();
    memory.seed("characters", [{ _id: issuer, party: "1" }]);
    memory.seed("politicalParties", [
      { _id: new ObjectId(), countryId: "US", sequentialId: 1, economicPosition: -2 },
      { _id: new ObjectId(), countryId: "US", sequentialId: 2, economicPosition: 2 },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "US",
        officeType: "governor",
        state: "TX",
        party: "2",
        nppId: governor,
        characterName: "Gov NPP",
      },
    ]);
    memory.seed("governorExecutiveOrders", [
      {
        _id: orderId,
        countryId: "US",
        stateId: "CA",
        issuedByCharacterId: issuer,
        issuedByName: "Gov Player",
        legislationTypeId: "law",
        effectDirection: -1,
        issuedAtTurn: 99,
        expiresAtTurn: 123,
        status: "active",
      },
    ]);
    expect(await fileNppConstitutionalChallenge(db, 100)).toMatchObject({
      targetId: orderId.toString(),
      filedByNppId: governor,
      filedByName: "Gov NPP",
      votingClosesAtTurn: 122,
    });
    expect(await fileNppConstitutionalChallenge(db, 101)).toBeNull();
  });
});
