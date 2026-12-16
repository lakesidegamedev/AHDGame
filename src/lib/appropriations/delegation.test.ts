import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { Bill } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { proposeNationalBill } from "@/lib/legislature/commands/proposeNationalBill";
import { performNationalBillAction } from "@/lib/legislature/commands/nationalBillActions";
import { amendUsOmnibusBill } from "./amendments";
import { docketSponsorsAndAuthority } from "./docketSponsors";
import {
  listUsDelegateCandidates,
  resolveNationalOmnibusAuthority,
  resolveUsOmnibusAuthority,
  setNationalOmnibusDelegate,
  setUsOmnibusDelegate,
} from "./delegation";
import { OMNIBUS_YEARS } from "./rules";

vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: Db, work: (db: Db) => unknown) => work(db),
  boundSession: () => undefined,
  afterCommit: vi.fn(),
}));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: async () => ["US", "UK"] }));

function seedWorld() {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const president = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    name: "President Alpha",
    countryId: "US",
    actions: 50,
    party: "1",
  };
  const treasurySec = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    name: "Secretary Beta",
    countryId: "US",
    actions: 50,
    party: "1",
    currentOffice: "Secretary of the Treasury",
  };
  const houseRep = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    name: "Rep Gamma",
    countryId: "US",
    actions: 50,
    party: "2",
  };
  const senator = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    name: "Sen Delta",
    countryId: "US",
    actions: 50,
    politicalInfluence: 50,
    party: "2",
  };
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: 39,
      currentYear: 2027,
      startingYear: 2027,
      preset: "2027-default",
    },
  ]);
  memory.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      economicFactors: { gdpGrowth: 2.5, inflationRate: 2.5 },
      spending: {
        total: 320,
        debtInterest: 20,
        byCategory: { education: 300 },
        supplyPrograms: [
          {
            programId: "us.education.universalSchooling.primary",
            annual: 300,
            category: "education",
            protected: false,
          },
        ],
      },
    },
  ]);
  memory.seed("enactedLaws", [
    {
      _id: new ObjectId(),
      countryId: "US",
      scope: "national",
      legislationTypeId: "us.education.universalSchooling.primary",
      title: "Federal Schools",
      budgetCategory: "education",
      annualCostUsd: 300,
    },
  ]);
  memory.seed("characters", [president, treasurySec, houseRep, senator]);
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "US", officeType: "president", characterId: president._id },
    { _id: new ObjectId(), countryId: "US", officeType: "house", characterId: houseRep._id },
    { _id: new ObjectId(), countryId: "US", officeType: "senate", characterId: senator._id },
  ]);
  const asUser = (char: typeof president) =>
    ({
      userId: char.userId.toHexString(),
      isAdmin: false,
      character: char,
    }) as unknown as AuthUserWithCharacter;
  return { memory, db, president, treasurySec, houseRep, senator, asUser };
}

describe("US presidential omnibus drafting, delegation, direct House vote, and filibuster exemption", () => {
  beforeEach(() => vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1"));
  afterEach(() => vi.unstubAllEnvs());

  it("lets the President introduce a four-year omnibus directly into the House with no amendments or floor gate", async () => {
    const { db, president, houseRep, asUser } = seedWorld();

    // Ordinary House member cannot file the federal omnibus.
    const repAttempt = await proposeNationalBill(db, "US", asUser(houseRep), {
      title: "Rep Omnibus",
      summary: "House member attempt.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: OMNIBUS_YEARS,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [],
      },
    });
    expect(repAttempt.status).toBe(403);

    // President cannot originate the omnibus in the Senate.
    const senateAttempt = await proposeNationalBill(db, "US", asUser(president), {
      title: "Senate Omnibus",
      summary: "Wrong chamber.",
      chamber: "senate",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: OMNIBUS_YEARS,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [],
      },
    });
    expect(senateAttempt.status).toBe(400);

    // President introduces the 4-year omnibus into the House: opens immediately as active (no floor gate).
    const filed = await proposeNationalBill(db, "US", asUser(president), {
      title: "Omnibus",
      summary: "Four-year federal spending bill.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: OMNIBUS_YEARS,
        periodStart: 40,
        escalation: { mode: "preset", annualPercent: 5 },
        lines: [{ programId: "us.education.universalSchooling.primary", percent: 150 }],
      },
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const bill = await db.collection<Bill>("bills").findOne({ countryId: "US" });
    expect(bill).toMatchObject({
      originChamber: "house",
      currentChamber: "house",
      status: "active",
      sponsorId: president._id,
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "preset", annualPercent: 5 },
      },
    });
    expect(bill?.floorLeadershipGate).toBeUndefined();
    expect(bill?.supplyStatement?.multiYearSchedule?.years).toHaveLength(4);
    expect(bill?.supplyStatement?.proposedTotal).toBe(470); // 300 * 1.5 + 20 debt interest
  });

  it("lets the President delegate any US player to draft and introduce, and auto-expires delegation on a new President", async () => {
    const { db, president, treasurySec, houseRep, asUser } = seedWorld();

    // Non-president cannot list candidates or assign delegation.
    expect((await listUsDelegateCandidates(db, asUser(houseRep))).status).toBe(403);
    expect(
      (await setUsOmnibusDelegate(db, asUser(houseRep), treasurySec._id.toString(), 39)).status
    ).toBe(403);

    // President lists candidates and delegates Secretary Beta.
    const candidates = await listUsDelegateCandidates(db, asUser(president), "Beta");
    expect(candidates.status).toBe(200);
    expect(candidates.body.candidates).toEqual([
      expect.objectContaining({ id: treasurySec._id.toString(), name: "Secretary Beta" }),
    ]);

    const delegated = await setUsOmnibusDelegate(
      db,
      asUser(president),
      treasurySec._id.toString(),
      39
    );
    expect(delegated.status).toBe(200);
    expect(delegated.body.delegation).toMatchObject({
      presidentCharacterId: president._id.toString(),
      delegateCharacterId: treasurySec._id.toString(),
      delegateName: "Secretary Beta",
    });

    // Delegated drafter introduces the omnibus directly into the House.
    const filed = await proposeNationalBill(db, "US", asUser(treasurySec), {
      title: "Delegated Omnibus",
      summary: "Drafted by delegation.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "economic" },
        lines: [{ programId: "us.education.universalSchooling.primary", percent: 50 }],
      },
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const bill = await db.collection<Bill>("bills").findOne({ countryId: "US" });
    expect(bill).toMatchObject({
      originChamber: "house",
      currentChamber: "house",
      status: "active",
      sponsorId: treasurySec._id,
      supplyPlan: { kind: "omnibus", escalation: { mode: "economic" } },
    });

    // A new President takes office -> previous President's delegation automatically expires.
    const newPresidentId = new ObjectId();
    await db.collection("characters").insertOne({
      _id: newPresidentId,
      userId: new ObjectId(),
      name: "President Omega",
      countryId: "US",
    });
    await db
      .collection("electedOfficials")
      .updateOne({ officeType: "president" }, { $set: { characterId: newPresidentId } });
    const budget = await db
      .collection<{ _id: string; legislativeSupply?: import("./rules").SupplyState }>(
        "federalBudget"
      )
      .findOne({ _id: "federal" });
    const afterTransition = await resolveUsOmnibusAuthority(
      db,
      treasurySec,
      budget?.legislativeSupply
    );
    expect(afterTransition.canDraft).toBe(false);
    expect(afterTransition.activeDelegation).toBeNull();
  });

  it("blocks Senate filibuster on appropriations omnibus bills", async () => {
    const { db, president, senator, asUser } = seedWorld();
    const filed = await proposeNationalBill(db, "US", asUser(president), {
      title: "Omnibus",
      summary: "Four-year federal spending bill.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [],
      },
    });
    expect(filed.status).toBe(201);
    const billId = new ObjectId(String(filed.body.billId));
    // Advance bill into the Senate.
    await db
      .collection("bills")
      .updateOne({ _id: billId }, { $set: { status: "active_other", currentChamber: "senate" } });
    const bill = (await db.collection<Bill>("bills").findOne({ _id: billId }))!;
    const filibuster = await performNationalBillAction(db, {
      authUser: asUser(senator),
      character: senator as never,
      bill,
      countryId: "US",
      input: { action: "filibuster" },
    });
    expect(filibuster.status).toBe(400);
    expect(filibuster.body.error).toContain("exempt from the Senate filibuster");
  });

  it("allows an admin override to introduce and floor-amend the federal omnibus", async () => {
    const { db, treasurySec, asUser } = seedWorld();
    const adminUser = { ...asUser(treasurySec), isAdmin: true };

    const sponsorInfo = await docketSponsorsAndAuthority(
      db,
      "US",
      undefined,
      treasurySec as never,
      undefined,
      true
    );
    expect(sponsorInfo.sponsors).toHaveLength(1);
    expect(sponsorInfo.sponsors[0].adminOverride).toBe(true);

    const filed = await proposeNationalBill(db, "US", adminUser, {
      title: "Admin Test Omnibus",
      summary: "Four-year federal spending bill.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [{ programId: "us.education.universalSchooling.primary", percent: 125 }],
      },
    });
    expect(filed.status).toBe(201);
    const billId = new ObjectId(String(filed.body.billId));
    const bill = (await db.collection<Bill>("bills").findOne({ _id: billId }))!;
    expect(bill.adminProposed).toBe(true);

    const amended = await amendUsOmnibusBill(db, {
      character: treasurySec as never,
      bill,
      countryId: "US",
      isAdmin: true,
      input: {
        lines: [{ programId: "us.education.universalSchooling.primary", percent: 150 }],
        escalation: { mode: "none" },
        note: "Admin test floor adjustment",
      },
    });
    expect(amended.status).toBe(200);
    const updated = (await db.collection<Bill>("bills").findOne({ _id: billId }))!;
    expect(updated.amendmentRevision).toBe(1);
    expect(updated.supplyPlan?.lines).toEqual([
      {
        programId: "us.education.universalSchooling.primary",
        percent: 150,
        title: "Federal Schools",
      },
    ]);
  });

  it("lets a parliamentary Prime Minister (UK) delegate 5-year Finance Bill drafting and auto-expires on a new PM", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const pm = {
      _id: new ObjectId(),
      userId: new ObjectId(),
      name: "PM Starmer",
      countryId: "UK",
      actions: 50,
      party: "1",
    };
    const chancellor = {
      _id: new ObjectId(),
      userId: new ObjectId(),
      name: "Chancellor Reeves",
      countryId: "UK",
      actions: 50,
      party: "1",
    };
    const backbencher = {
      _id: new ObjectId(),
      userId: new ObjectId(),
      name: "MP Backbench",
      countryId: "UK",
      actions: 50,
      party: "2",
    };
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 39,
        currentYear: 2027,
        startingYear: 2027,
        preset: "2027-default",
      },
    ]);
    memory.seed("characters", [pm, chancellor, backbencher]);
    memory.seed("governmentFormations", [{ _id: "UK", status: "formed", pmCharacterId: pm._id }]);
    memory.seed("electedOfficials", [
      { _id: new ObjectId(), countryId: "UK", officeType: "commons", characterId: pm._id },
      { _id: new ObjectId(), countryId: "UK", officeType: "commons", characterId: chancellor._id },
      { _id: new ObjectId(), countryId: "UK", officeType: "commons", characterId: backbencher._id },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "UK",
        countryId: "UK",
        currencyCode: "GBP",
        spending: { total: 500, byCategory: { education: 500 } },
      },
    ]);
    const asUser = (c: { _id: ObjectId; userId: ObjectId; name: string }) =>
      ({
        userId: c.userId.toHexString(),
        isAdmin: false,
        character: c,
      }) as unknown as AuthUserWithCharacter;

    // Backbencher cannot introduce UK Finance Bill.
    const blocked = await proposeNationalBill(db, "UK", asUser(backbencher), {
      title: "Unauthorized UK Budget",
      summary: "Attempt",
      chamber: "commons",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 5,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [],
      },
    });
    expect(blocked.status).toBe(403);

    // Sitting UK PM delegates to Chancellor.
    const delegated = await setNationalOmnibusDelegate(
      db,
      "UK",
      asUser(pm),
      chancellor._id.toHexString(),
      39
    );
    expect(delegated.status).toBe(200);

    const filed = await proposeNationalBill(db, "UK", asUser(chancellor), {
      title: "Five-Year Finance and Supply Bill",
      summary: "UK five-year spending bill.",
      chamber: "commons",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 5,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [],
      },
    });
    expect(filed.status).toBe(201);
    const bill = await db
      .collection<Bill>("bills")
      .findOne({ _id: new ObjectId(String(filed.body.billId)) });
    expect(bill).toMatchObject({
      countryId: "UK",
      originChamber: "commons",
      currentChamber: "commons",
      status: "active",
      supplyPlan: { kind: "omnibus", durationYears: 5 },
    });

    // When a new PM takes office, previous delegation automatically expires.
    await db
      .collection("governmentFormations")
      .updateOne({ _id: "UK" as never }, { $set: { pmCharacterId: backbencher._id } });
    const budget = await db.collection("federalBudget").findOne({ _id: "UK" as never });
    const afterAuth = await resolveNationalOmnibusAuthority(
      db,
      "UK",
      chancellor,
      budget?.legislativeSupply
    );
    expect(afterAuth.canDraft).toBe(false);
    expect(afterAuth.activeDelegation).toBeNull();
  });
});
