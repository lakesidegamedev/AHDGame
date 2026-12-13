import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { Bill, Character } from "@/lib/db/types";
import { JP_NATIONAL_CONFIG } from "@/lib/countries/jp/elections/billLifecycle";
import { UK_NATIONAL_CONFIG } from "@/lib/countries/uk/elections/billLifecycle";
import { US_NATIONAL_CONFIG } from "@/lib/countries/us/elections/billLifecycle";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { proposeNationalBill } from "@/lib/legislature/commands/proposeNationalBill";
import { performNationalBillAction } from "@/lib/legislature/commands/nationalBillActions";
import { issueNationalPartyWhip } from "@/lib/partyWhips/commands/issueNationalPartyWhip";
import { runBillLifecycle } from "@/lib/turn/billLifecycle/engine";
import { fiscalPeriod } from "./rules";
import { loadNationalSupplyExpirationSummary, loadUsSupplyExpirationSummary } from "./expiration";

vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: async () => ["US", "UK", "JP"] }));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(async () => undefined),
  createNotifications: vi.fn(async () => undefined),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/news", () => ({ createSystemNewsPost: vi.fn(async () => undefined) }));

function createTestWorld(currentTurn = 10) {
  const { db, memory } = createTransactionalMemoryDb();

  const presidentId = new ObjectId();
  const houseLeaderId = new ObjectId();
  const senateLeaderId = new ObjectId();
  const houseMemberId = new ObjectId();
  const houseNppId = new ObjectId();
  const senateNppId = new ObjectId();

  const presidentDoc = {
    _id: presidentId,
    userId: new ObjectId(),
    name: "President Alpha",
    countryId: "US" as const,
    party: "2",
    homeState: "TX",
    actions: 20,
    stats: { statecraft: 80 },
  };
  const houseLeaderDoc = {
    _id: houseLeaderId,
    userId: new ObjectId(),
    name: "House Leader Dem",
    countryId: "US" as const,
    party: "1",
    homeState: "CA",
    actions: 20,
    stats: { statecraft: 95 },
  };
  const senateLeaderDoc = {
    _id: senateLeaderId,
    userId: new ObjectId(),
    name: "Senate Leader Dem",
    countryId: "US" as const,
    party: "1",
    homeState: "NY",
    actions: 20,
    stats: { statecraft: 95 },
  };
  const houseMemberDoc = {
    _id: houseMemberId,
    userId: new ObjectId(),
    name: "Backbench Rep",
    countryId: "US" as const,
    party: "1",
    homeState: "IL",
    actions: 20,
  };
  const president = presidentDoc as unknown as Character;
  const houseLeader = houseLeaderDoc as unknown as Character;
  const senateLeader = senateLeaderDoc as unknown as Character;
  const houseMember = houseMemberDoc as unknown as Character;

  memory.seed("gameState", [
    { _id: "current", currentTurn, currentYear: 2027, preset: "2027-default" },
  ]);
  memory.seed("countryState", [{ _id: "US", countryId: "US", governmentType: "presidential" }]);
  memory.seed("politicalParties", [
    {
      _id: new ObjectId(),
      countryId: "US",
      sequentialId: 1,
      name: "Democratic Party",
      color: "#2563eb",
      chairId: houseLeaderId,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      sequentialId: 2,
      name: "Republican Party",
      color: "#dc2626",
      chairId: presidentId,
    },
  ]);
  memory.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      fiscalYear: 2027,
      economicFactors: { gdpGrowth: 2.5, inflationRate: 2.0 },
      spending: {
        total: 1000,
        debtInterest: 100,
        stateGrants: 100,
        byCategory: { education: 300, infrastructure: 500 },
        supplyPrograms: [
          { programId: "education", category: "education", annual: 300, protected: false },
          {
            programId: "infrastructure",
            category: "infrastructure",
            annual: 500,
            protected: false,
          },
        ],
      },
    },
  ]);
  memory.seed("enactedLaws", [
    {
      _id: new ObjectId(),
      scope: "national",
      countryId: "US",
      legislationTypeId: "education",
      title: "Education Funding",
      budgetCategory: "education",
      annualCostUsd: 300,
    },
    {
      _id: new ObjectId(),
      scope: "national",
      countryId: "US",
      legislationTypeId: "infrastructure",
      title: "Infrastructure Program",
      budgetCategory: "infrastructure",
      annualCostUsd: 500,
    },
  ]);
  memory.seed("characters", [presidentDoc, houseLeaderDoc, senateLeaderDoc, houseMemberDoc]);
  memory.seed("npps", [
    {
      _id: houseNppId,
      countryId: "US",
      name: "Dem House Bloc",
      party: "1",
      homeState: "CA",
      retiredAt: null,
      personality: { loyalty: 100, stubbornness: 0 },
    },
    {
      _id: senateNppId,
      countryId: "US",
      name: "Dem Senate Bloc",
      party: "1",
      homeState: "NY",
      retiredAt: null,
      personality: { loyalty: 100, stubbornness: 0 },
    },
  ]);
  memory.seed("electedOfficials", [
    { _id: new ObjectId(), countryId: "US", officeType: "president", characterId: presidentId },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "house",
      state: "CA",
      party: "1",
      characterId: houseLeaderId,
      seatsHeld: 1,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "house",
      state: "IL",
      party: "1",
      characterId: houseMemberId,
      seatsHeld: 1,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "house",
      state: "CA",
      party: "1",
      isNPP: true,
      nppId: houseNppId,
      characterId: null,
      seatsHeld: 220,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "senate",
      state: "NY",
      party: "1",
      characterId: senateLeaderId,
      seatsHeld: 1,
    },
    {
      _id: new ObjectId(),
      countryId: "US",
      officeType: "senate",
      state: "NY",
      party: "1",
      isNPP: true,
      nppId: senateNppId,
      characterId: null,
      seatsHeld: 55,
    },
  ]);
  memory.seed("congressLeaders", [
    {
      _id: new ObjectId(),
      role: "majority_leader_house",
      characterId: houseLeaderId,
      party: "1",
    },
    {
      _id: new ObjectId(),
      role: "majority_leader_senate",
      characterId: senateLeaderId,
      party: "1",
    },
  ]);

  const asUser = (character: Character): AuthUserWithCharacter => ({
    userId: character.userId.toString(),
    username: character.name,
    email: `${character.name.toLowerCase().replace(/\s+/g, ".")}@example.com`,
    role: "user",
    isAdmin: false,
    hasCharacter: true,
    character,
  });

  return {
    db,
    memory,
    president,
    houseLeader,
    senateLeader,
    houseMember,
    houseNppId,
    senateNppId,
    asUser,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("US omnibus Majority Leader amendments, binding FOR whip, and bicameral ping-pong", () => {
  it("allows the active Majority Leader to amend spending without restarting the 24h clock and whips FOR even after normal whips are exhausted", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const { db, memory, president, houseLeader, senateLeader, houseMember, houseNppId, asUser } =
      createTestWorld(10);

    const filed = await proposeNationalBill(db, "US", asUser(president), {
      title: "FY 2028 Federal Omnibus",
      summary: "Four-year federal spending bill.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [{ programId: "education", percent: 50 }],
      },
    });
    expect(filed.status).toBe(201);
    const billId = new ObjectId(String(filed.body.billId));

    // Record an existing player vote AGAINST and exhaust BOTH normal NPP whips + player whip AGAINST.
    const loadBill = async () =>
      (await db.collection<Bill>("bills").findOne({ _id: billId })) as Bill;
    await db.collection("bills").updateOne(
      { _id: billId },
      {
        $set: { [`votes.${houseMember._id.toString()}`]: "against" },
        $inc: { votesAgainst: 1 },
      }
    );

    const demParty = await db
      .collection("politicalParties")
      .findOne({ countryId: "US", sequentialId: 1 });
    for (let attempt = 1; attempt <= 2; attempt++) {
      const whipRes = await issueNationalPartyWhip({
        db,
        countryId: "US",
        party: demParty as never,
        character: houseLeader,
        request: {
          targetType: "bill",
          targetId: billId.toString(),
          chamber: "house",
          direction: "against",
          mode: "hard",
          audience: "npp",
        },
      });
      expect(whipRes.ok).toBe(true);
    }
    // 3rd ordinary NPP whip must be blocked (whips exhausted).
    const exhausted = await issueNationalPartyWhip({
      db,
      countryId: "US",
      party: demParty as never,
      character: houseLeader,
      request: {
        targetType: "bill",
        targetId: billId.toString(),
        chamber: "house",
        direction: "for",
        mode: "hard",
        audience: "npp",
      },
    });
    expect(exhausted.ok).toBe(false);

    // Exhaust player whip too.
    const playerWhip = await issueNationalPartyWhip({
      db,
      countryId: "US",
      party: demParty as never,
      character: houseLeader,
      request: {
        targetType: "bill",
        targetId: billId.toString(),
        chamber: "house",
        direction: "against",
        mode: "soft",
        audience: "character",
      },
    });
    expect(playerWhip.ok).toBe(true);

    const beforeBill = await loadBill();
    expect(beforeBill.votes[`npp_${houseNppId.toString()}`]).toBe("against");
    const originalDeadlineTurn = beforeBill.votingEndsOnTurn;
    const originalDeadlineAt = beforeBill.votingEndsAt?.getTime();

    // Non-leader, President, and Senate Majority Leader cannot amend while bill is in the House.
    for (const actor of [houseMember, president, senateLeader]) {
      const denied = await performNationalBillAction(db, {
        authUser: asUser(actor),
        character: actor,
        bill: beforeBill,
        countryId: "US",
        input: {
          action: "amend_omnibus",
          lines: [{ programId: "education", percent: 150 }],
        },
      });
      expect(denied.status).toBe(403);
    }

    // House Majority Leader amends spending levels and adds +5%/yr auto-increase.
    const amended = await performNationalBillAction(db, {
      authUser: asUser(houseLeader),
      character: houseLeader,
      bill: beforeBill,
      countryId: "US",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 150 }],
        escalation: { mode: "preset", annualPercent: 5 },
        note: "Restored education funding to secure House Democratic votes.",
      },
    });
    expect(amended.status).toBe(200);
    expect(amended.body).toMatchObject({ success: true, revision: 1, changedPrograms: 1 });

    const afterBill = await loadBill();
    // 24-hour clock did NOT restart.
    expect(afterBill.votingEndsOnTurn).toBe(originalDeadlineTurn);
    expect(afterBill.votingEndsAt?.getTime()).toBe(originalDeadlineAt);
    // Existing player vote was preserved.
    expect(afterBill.votes[houseMember._id.toString()]).toBe("against");
    // Binding FOR whip bypassed exhausted limits and flipped party House NPPs FOR!
    expect(afterBill.votes[`npp_${houseNppId.toString()}`]).toBe("for");
    expect(afterBill.votesFor).toBe(220);
    expect(afterBill.amendmentRevision).toBe(1);
    expect(afterBill.supplyPlan).toMatchObject({
      kind: "omnibus",
      escalation: { mode: "preset", annualPercent: 5 },
      lines: [{ programId: "education", percent: 150 }],
    });
    // Updated statement reconciles to 150% education (450) + 100% infra (500) + fixed (200) = 1150.
    expect(afterBill.supplyStatement?.proposedTotal).toBe(1150);
    expect(afterBill.supplyAmendments).toHaveLength(1);
    expect(afterBill.supplyAmendments?.[0]).toMatchObject({
      revision: 1,
      chamber: "house",
      round: 0,
      changedLines: [{ programId: "education", fromPercent: 50, toPercent: 150 }],
      whipSummary: {
        partyId: "1",
        fellInLine: 1,
        ignored: 0,
        nppWhipAttemptNumber: 3,
      },
    });

    // Second amendment during the same House floor vote is rejected.
    const secondAttempt = await performNationalBillAction(db, {
      authUser: asUser(houseLeader),
      character: houseLeader,
      bill: afterBill,
      countryId: "US",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 160 }],
      },
    });
    expect(secondAttempt.status).toBe(409);

    // Budget expiration timer still shows maintained opening funding through turn 39.
    const expiration = await loadUsSupplyExpirationSummary(db, 10);
    expect(expiration).toMatchObject({
      status: "opening",
      fundedThrough: 39,
      expiresOnTurn: 40,
      turnsRemaining: 30,
      expired: false,
      activeOmnibusBillId: billId.toString(),
      activeOmnibusChamber: "house",
      activeOmnibusRevision: 1,
    });
    expect(memory.collection("billWhips").docs.some((w) => w.amendmentRevision === 1)).toBe(true);
  });

  it("bounces an amended omnibus back and forth between Senate and House until both pass identical text", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const { db, memory, president, houseLeader, senateLeader, houseNppId, senateNppId, asUser } =
      createTestWorld(10);

    const filed = await proposeNationalBill(db, "US", asUser(president), {
      title: "FY 2028 Federal Omnibus",
      summary: "Four-year federal spending bill.",
      chamber: "house",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [{ programId: "education", percent: 50 }],
      },
    });
    const billId = new ObjectId(String(filed.body.billId));
    const loadBill = async () =>
      (await db.collection<Bill>("bills").findOne({ _id: billId })) as Bill;

    // Round 1 House: passes Rev 0 without amending -> advances to Senate.
    await db
      .collection("bills")
      .updateOne({ _id: billId }, { $set: { [`votes.npp_${houseNppId.toString()}`]: "for" } });
    await runBillLifecycle(db, US_NATIONAL_CONFIG, new Date(1000), 34, "2027-default");
    let bill = await loadBill();
    expect(bill.status).toBe("active_other");
    expect(bill.currentChamber).toBe("senate");
    expect(bill.chamberApprovedRevision).toEqual({ house: 0 });
    const senateDeadlineTurn = bill.otherChamberVotingEndsOnTurn!;
    expect(senateDeadlineTurn).toBe(58);

    // Round 1 Senate (turn 35): Senate Majority Leader amends education to 125% -> auto-whips Senate NPPs FOR!
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 35 } });
    const senateAmend = await performNationalBillAction(db, {
      authUser: asUser(senateLeader),
      character: senateLeader,
      bill,
      countryId: "US",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 125 }],
      },
    });
    expect(senateAmend.status).toBe(200);
    bill = await loadBill();
    expect(bill.amendmentRevision).toBe(1);
    expect(bill.otherChamberVotingEndsOnTurn).toBe(senateDeadlineTurn);
    expect(bill.otherChamberVotes?.[`npp_${senateNppId.toString()}`]).toBe("for");

    // Senate passes Rev 1 at turn 58 -> bounces BACK to House with fresh 24h vote and cleared House ballots!
    await runBillLifecycle(db, US_NATIONAL_CONFIG, new Date(2000), 58, "2027-default");
    bill = await loadBill();
    expect(bill.status).toBe("active");
    expect(bill.currentChamber).toBe("house");
    expect(bill.pingPongRound).toBe(1);
    expect(bill.chamberApprovedRevision).toEqual({ house: 0, senate: 1 });
    expect(bill.votingEndsOnTurn).toBe(82);
    expect(bill.votes).toEqual({});
    expect(bill.voteSnapshot).toBeUndefined();

    // At turn 59 (past opening fundedThrough=39), expiration timer flags expired/shutdown while still negotiating!
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 59 } });
    const expiredTimer = await loadUsSupplyExpirationSummary(db, 59);
    expect(expiredTimer).toMatchObject({
      status: "shutdown",
      expired: true,
      turnsRemaining: 0,
      activeOmnibusBillId: billId.toString(),
      activeOmnibusChamber: "house",
      activeOmnibusRevision: 1,
      activeOmnibusPingPongRound: 1,
    });

    // Round 2 House (turn 59): House Majority Leader makes a counter-amendment (education 140%) -> auto-whips House NPPs FOR!
    const houseCounter = await performNationalBillAction(db, {
      authUser: asUser(houseLeader),
      character: houseLeader,
      bill,
      countryId: "US",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 140 }],
      },
    });
    expect(houseCounter.status).toBe(200);
    bill = await loadBill();
    expect(bill.amendmentRevision).toBe(2);
    expect(bill.votingEndsOnTurn).toBe(82);
    expect(bill.votes[`npp_${houseNppId.toString()}`]).toBe("for");

    // House passes Rev 2 at turn 82 -> bounces BACK to Senate with fresh 24h vote and cleared Senate ballots!
    await runBillLifecycle(db, US_NATIONAL_CONFIG, new Date(3000), 82, "2027-default");
    bill = await loadBill();
    expect(bill.status).toBe("active_other");
    expect(bill.currentChamber).toBe("senate");
    expect(bill.pingPongRound).toBe(2);
    expect(bill.chamberApprovedRevision).toEqual({ house: 2, senate: 1 });
    expect(bill.otherChamberVotingEndsOnTurn).toBe(106);
    expect(bill.otherChamberVotes).toEqual({});
    expect(bill.otherChamberVoteSnapshot).toBeUndefined();

    // Round 2 Senate approves Rev 2 without further amendments -> BOTH chambers agree -> enrolled at President's desk!
    await db
      .collection("bills")
      .updateOne(
        { _id: billId },
        { $set: { [`otherChamberVotes.npp_${senateNppId.toString()}`]: "for" } }
      );
    await runBillLifecycle(db, US_NATIONAL_CONFIG, new Date(4000), 106, "2027-default");
    bill = await loadBill();
    expect(bill.status).toBe("enrolled");
    expect(bill.chamberApprovedRevision).toEqual({ house: 2, senate: 2 });
    expect(bill.supplyPlan?.lines).toEqual([
      { programId: "education", percent: 140, title: "Education Funding" },
    ]);
  });

  it("allows the largest-party Chair in UK Commons to amend a 5-year Finance Bill with a binding FOR whip while rejecting minority Chairs", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const { db, memory } = createTransactionalMemoryDb();

    const pmId = new ObjectId();
    const labourChairId = new ObjectId();
    const toryChairId = new ObjectId();
    const labourNppId = new ObjectId();
    const toryNppId = new ObjectId();

    const pmDoc = {
      _id: pmId,
      userId: new ObjectId(),
      name: "UK Prime Minister",
      countryId: "UK" as const,
      party: "1",
      actions: 20,
      stats: { statecraft: 85 },
    };
    const labourChairDoc = {
      _id: labourChairId,
      userId: new ObjectId(),
      name: "Labour Chair",
      countryId: "UK" as const,
      party: "1",
      actions: 20,
      stats: { statecraft: 95 },
    };
    const toryChairDoc = {
      _id: toryChairId,
      userId: new ObjectId(),
      name: "Tory Chair",
      countryId: "UK" as const,
      party: "2",
      actions: 20,
      stats: { statecraft: 90 },
    };

    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 10,
        currentYear: 2027,
        startingYear: 2027,
        preset: "2027-default",
      },
    ]);
    memory.seed("characters", [pmDoc, labourChairDoc, toryChairDoc]);
    memory.seed("politicalParties", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        sequentialId: 1,
        name: "Labour Party",
        chairId: labourChairId,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        sequentialId: 2,
        name: "Conservative Party",
        chairId: toryChairId,
      },
    ]);
    memory.seed("governmentFormations", [{ _id: "UK", status: "formed", pmCharacterId: pmId }]);
    memory.seed("npps", [
      { _id: labourNppId, name: "Labour MP NPP", countryId: "UK", party: "1", retiredAt: null },
      { _id: toryNppId, name: "Tory MP NPP", countryId: "UK", party: "2", retiredAt: null },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        officeType: "commons",
        characterId: pmId,
        party: "1",
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        officeType: "commons",
        characterId: labourChairId,
        party: "1",
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        officeType: "commons",
        nppId: labourNppId,
        isNPP: true,
        party: "1",
        seatsHeld: 350,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        officeType: "commons",
        characterId: toryChairId,
        party: "2",
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        officeType: "commons",
        nppId: toryNppId,
        isNPP: true,
        party: "2",
        seatsHeld: 150,
      },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "UK",
        countryId: "UK",
        currencyCode: "GBP",
        spending: {
          total: 1_000_000,
          byCategory: { education: 1_000_000 },
          supplyPrograms: [
            { programId: "education", category: "education", annual: 1_000_000, protected: false },
          ],
        },
      },
    ]);
    memory.seed("enactedLaws", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        scope: "national",
        legislationTypeId: "education",
        title: "UK Schools",
        budgetCategory: "education",
        annualCostUsd: 1_000_000,
      },
    ]);

    const asUser = (c: { _id: ObjectId; userId: ObjectId; name: string }) =>
      ({
        userId: c.userId.toHexString(),
        isAdmin: false,
        character: c,
      }) as unknown as AuthUserWithCharacter;

    const filed = await proposeNationalBill(db, "UK", asUser(pmDoc), {
      title: "Five-Year Finance and Supply Bill",
      summary: "UK five-year budget.",
      chamber: "commons",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 5,
        periodStart: 40,
        escalation: { mode: "none" },
        lines: [{ programId: "education", percent: 80 }],
      },
    });
    expect(filed.status).toBe(201);
    const billId = new ObjectId(String(filed.body.billId));
    const loadBill = async () => (await db.collection<Bill>("bills").findOne({ _id: billId }))!;
    let bill = await loadBill();
    const originalDeadline = bill.votingEndsOnTurn!;

    // Minority party Chair (Tory) is rejected.
    const minorityAttempt = await performNationalBillAction(db, {
      authUser: asUser(toryChairDoc),
      character: toryChairDoc as unknown as Character,
      bill,
      countryId: "UK",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 60 }],
      },
    });
    expect(minorityAttempt.status).toBe(403);

    // Largest-party Chair (Labour) amends spending without restarting the clock & whips Labour Commons NPPs FOR.
    const labourAmend = await performNationalBillAction(db, {
      authUser: asUser(labourChairDoc),
      character: labourChairDoc as unknown as Character,
      bill,
      countryId: "UK",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 130 }],
        note: "Boosted UK schools funding",
      },
    });
    expect(labourAmend.status).toBe(200);
    bill = await loadBill();
    expect(bill.amendmentRevision).toBe(1);
    expect(bill.votingEndsOnTurn).toBe(originalDeadline);
    expect(bill.votes?.[`npp_${labourNppId.toString()}`]).toBe("for");

    // Expiration summary shows authentic UK metadata.
    const ukTimer = await loadNationalSupplyExpirationSummary(db, "UK", 10, "2027-default");
    expect(ukTimer).toMatchObject({
      countryId: "UK",
      docketUrl: "/country/uk/budget/appropriations",
      activeOmnibusChamber: "commons",
      activeOmnibusChamberLabel: "Commons",
      activeOmnibusRevision: 1,
    });

    // Passes Commons -> unicameral immediate enactment (no upper-chamber bounce).
    await runBillLifecycle(
      db,
      UK_NATIONAL_CONFIG,
      new Date(2000),
      originalDeadline,
      "2027-default",
      () => 0.99
    );
    bill = await loadBill();
    expect(bill.status).toBe("signed");
    expect(bill.supplyOutcome).toBe("enacted");
  });

  it("bounces an amended Japan General Account Budget between Shugiin and Sangiin and enacts directly upon concurrence", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const { db, memory } = createTransactionalMemoryDb();

    const pmId = new ObjectId();
    const sangiinChairId = new ObjectId();
    const shugiinNppId = new ObjectId();
    const sangiinNppId = new ObjectId();

    const pmDoc = {
      _id: pmId,
      userId: new ObjectId(),
      name: "JP Prime Minister",
      countryId: "JP" as const,
      party: "1",
      actions: 20,
      stats: { statecraft: 85 },
    };
    const sangiinChairDoc = {
      _id: sangiinChairId,
      userId: new ObjectId(),
      name: "CDP Chair",
      countryId: "JP" as const,
      party: "2",
      actions: 20,
      stats: { statecraft: 95 },
    };

    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 10,
        currentYear: 2027,
        startingYear: 2027,
        preset: "2027-default",
      },
    ]);
    memory.seed("characters", [pmDoc, sangiinChairDoc]);
    memory.seed("politicalParties", [
      { _id: new ObjectId(), countryId: "JP", sequentialId: 1, name: "LDP", chairId: pmId },
      {
        _id: new ObjectId(),
        countryId: "JP",
        sequentialId: 2,
        name: "CDP",
        chairId: sangiinChairId,
      },
    ]);
    memory.seed("governmentFormations", [{ _id: "JP", status: "formed", pmCharacterId: pmId }]);
    memory.seed("npps", [
      { _id: shugiinNppId, name: "LDP Shugiin NPP", countryId: "JP", party: "1", retiredAt: null },
      { _id: sangiinNppId, name: "CDP Sangiin NPP", countryId: "JP", party: "2", retiredAt: null },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId: "JP",
        officeType: "shugiin",
        characterId: pmId,
        party: "1",
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "JP",
        officeType: "shugiin",
        nppId: shugiinNppId,
        isNPP: true,
        party: "1",
        seatsHeld: 260,
      },
      {
        _id: new ObjectId(),
        countryId: "JP",
        officeType: "sangiin",
        characterId: sangiinChairId,
        party: "2",
        seatsHeld: 1,
      },
      {
        _id: new ObjectId(),
        countryId: "JP",
        officeType: "sangiin",
        nppId: sangiinNppId,
        isNPP: true,
        party: "2",
        seatsHeld: 140,
      },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "JP",
        countryId: "JP",
        currencyCode: "JPY",
        spending: {
          total: 1_000_000,
          byCategory: { education: 1_000_000 },
          supplyPrograms: [
            { programId: "education", category: "education", annual: 1_000_000, protected: false },
          ],
        },
      },
    ]);
    memory.seed("enactedLaws", [
      {
        _id: new ObjectId(),
        countryId: "JP",
        scope: "national",
        legislationTypeId: "education",
        title: "JP Education",
        budgetCategory: "education",
        annualCostUsd: 1_000_000,
      },
    ]);

    const asUser = (c: { _id: ObjectId; userId: ObjectId; name: string }) =>
      ({
        userId: c.userId.toHexString(),
        isAdmin: false,
        character: c,
      }) as unknown as AuthUserWithCharacter;

    const jpPeriod = fiscalPeriod(
      10,
      getFiscalCalendarConfig("JP").startTurnInYear
    ).nextPeriodStart;
    const filed = await proposeNationalBill(db, "JP", asUser(pmDoc), {
      title: "Four-Year General Account Budget Bill",
      summary: "Japan four-year budget.",
      chamber: "shugiin",
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        periodStart: jpPeriod,
        escalation: { mode: "none" },
        lines: [{ programId: "education", percent: 75 }],
      },
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const billId = new ObjectId(String(filed.body.billId));
    const loadBill = async () => (await db.collection<Bill>("bills").findOne({ _id: billId }))!;
    let bill = await loadBill();

    // Pass Shugiin at Rev 0 -> moves to Sangiin.
    await db
      .collection("bills")
      .updateOne({ _id: billId }, { $set: { [`votes.npp_${shugiinNppId.toString()}`]: "for" } });
    await runBillLifecycle(
      db,
      JP_NATIONAL_CONFIG,
      new Date(1000),
      bill.votingEndsOnTurn!,
      "2027-default"
    );
    bill = await loadBill();
    expect(bill.status).toBe("active_other");
    expect(bill.currentChamber).toBe("sangiin");
    expect(bill.chamberApprovedRevision).toEqual({ shugiin: 0 });

    // Sangiin largest-party Chair amends education to 120% -> whips Sangiin NPPs FOR.
    const sangiinTurn = bill.otherChamberVotingEndsOnTurn!;
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: sangiinTurn - 2 } });
    const sangiinAmend = await performNationalBillAction(db, {
      authUser: asUser(sangiinChairDoc),
      character: sangiinChairDoc as unknown as Character,
      bill,
      countryId: "JP",
      input: {
        action: "amend_omnibus",
        lines: [{ programId: "education", percent: 120 }],
      },
    });
    expect(sangiinAmend.status).toBe(200);
    bill = await loadBill();
    expect(bill.amendmentRevision).toBe(1);
    expect(bill.otherChamberVotes?.[`npp_${sangiinNppId.toString()}`]).toBe("for");

    // Sangiin passes Rev 1 -> bounces back to Shugiin for concurrence!
    await runBillLifecycle(db, JP_NATIONAL_CONFIG, new Date(2000), sangiinTurn, "2027-default");
    bill = await loadBill();
    expect(bill.status).toBe("active");
    expect(bill.currentChamber).toBe("shugiin");
    expect(bill.pingPongRound).toBe(1);
    expect(bill.chamberApprovedRevision).toEqual({ shugiin: 0, sangiin: 1 });
    expect(bill.votes).toEqual({});

    // Shugiin passes Rev 1 -> both chambers agree -> parliamentary direct enactment (signed, no veto stage)!
    await db
      .collection("bills")
      .updateOne({ _id: billId }, { $set: { [`votes.npp_${shugiinNppId.toString()}`]: "for" } });
    await runBillLifecycle(
      db,
      JP_NATIONAL_CONFIG,
      new Date(3000),
      bill.votingEndsOnTurn!,
      "2027-default"
    );
    bill = await loadBill();
    expect(bill.status).toBe("signed");
    expect(bill.supplyOutcome).toBe("enacted");
    expect(bill.chamberApprovedRevision).toEqual({ shugiin: 1, sangiin: 1 });
    expect(bill.supplyPlan?.lines).toEqual([
      { programId: "education", percent: 120, title: "JP Education" },
    ]);
  });
});
