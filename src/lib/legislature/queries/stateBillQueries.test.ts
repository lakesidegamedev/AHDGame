import { describe, it, expect, beforeEach, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getStateLegislatureBillDetail, listStateLegislatureBills } from "./stateBillQueries";
import { STATE_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";

describe("listStateLegislatureBills — regional budget gate", () => {
  let db: MockDb;

  beforeEach(() => {
    db = createMockDb();
  });

  it("US (no regional model) does NOT query regionalBudgets and returns null budget", async () => {
    // Pre-create the collection so the spy exists even though the code should
    // never touch it for the US.
    db.collection("regionalBudgets");

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "AZ",
      authUser: null,
    });

    expect(page.budget).toBeNull();
    expect(db.collectionMocks["regionalBudgets"]!.findOne).not.toHaveBeenCalled();
  });

  it("UK (regional model) queries regionalBudgets and surfaces the budget", async () => {
    // Pre-create the collection so we can stub its findOne.
    db.collection("regionalBudgets");
    db.collectionMocks["regionalBudgets"]!.findOne.mockResolvedValue({
      _id: "SCT",
      totalBudget: 100,
      enactedBillCosts: 10,
      surplus: 90,
      isOverBudget: false,
      turnsOverBudget: 0,
    });

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "UK",
      stateId: "SCT",
      authUser: null,
    });

    expect(db.collectionMocks["regionalBudgets"]!.findOne).toHaveBeenCalledWith({ _id: "SCT" });
    expect(page.budget?.totalBudget).toBe(100);
  });

  it("fetches legislation types named by provisions, not just each bill's headline type", async () => {
    // A bill's provisions can name a different law from its headline type.
    // Fetching only the headline type left those provisions unresolved, so the
    // card had no law name to show for them.
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.find.mockReturnValue({
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([
        {
          _id: new ObjectId(),
          stateId: "AZ",
          countryId: "US",
          title: "Omnibus",
          summary: "Two laws",
          sponsorName: "Jo",
          sponsorParty: "1",
          status: "active",
          votesFor: 0,
          votesAgainst: 0,
          votesAbstain: 0,
          votes: {},
          proposedAt: new Date("2026-06-07T00:00:00Z"),
          legislationTypeId: "headline_law",
          provisions: [{ legislationTypeId: "other_law", effectDirection: 1 }],
        },
      ]),
    });
    db.collection("legislationTypes");

    await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "AZ",
      authUser: null,
    });

    const filter = db.collectionMocks["legislationTypes"]!.find.mock.calls[0]?.[0] as {
      _id: { $in: string[] };
    };
    expect(filter._id.$in).toContain("headline_law");
    expect(filter._id.$in).toContain("other_law");
  });
});

describe("getStateLegislatureBillDetail — provision descriptions", () => {
  const BILL_ID = "507f1f77bcf86cd799439011";

  const legType = {
    _id: "ie_electoral_reform",
    name: "Electoral Commission and Seanad Reform Act",
    policyDomain: "governance",
    effectTargetsWeighted: [
      { metricCategoryId: "governance", metricId: "voterTurnout", weight: 0.6 },
    ],
    policyOptions: [
      {
        id: "ie_electoral_reform_opt_0",
        name: "Direct Democracy Expansion Act",
        explanation: "_Acht_ — citizens' assembly",
        stance: "left",
        effectDirection: 1,
        economic: -3,
        social: -4,
      },
      {
        id: "ie_electoral_reform_opt_1",
        name: "Statutory Electoral Commission Act",
        explanation: "Maintain current remit",
        stance: "center",
        effectDirection: 0,
        economic: 0,
        social: 0,
      },
    ],
  };

  const bill = {
    _id: BILL_ID,
    stateId: "ie_dublin",
    countryId: "IE",
    title: "Reform Bill",
    summary: "A reform",
    sponsorName: "Jo",
    sponsorParty: "1",
    status: "voting",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    proposedAt: new Date("2026-06-07T00:00:00Z"),
    legislationTypeId: "ie_electoral_reform",
    provisions: [
      {
        legislationTypeId: "ie_electoral_reform",
        policyOptionId: "ie_electoral_reform_opt_0",
        effectDirection: 1,
      },
    ],
  };

  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  it("populates proposed + current option names, descriptions, and effects", async () => {
    const db = createMockDb();
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue(bill);
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue(cursorOf([legType]));
    db.collection("statePolicies");
    db.collectionMocks["statePolicies"]!.find.mockReturnValue(
      cursorOf([
        { stateId: "ie_dublin", legislationTypeId: "ie_electoral_reform", policyOptionIndex: 1 },
      ])
    );

    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "IE",
      stateId: "ie_dublin",
      billId: BILL_ID,
      authUser: null,
    });

    expect(detail).not.toBeNull();
    const prov = detail!.provisions[0]!;
    expect(prov.proposed).toEqual({
      name: "Direct Democracy Expansion Act",
      explanation: "_Acht_ — citizens' assembly",
    });
    expect(prov.current).toEqual({
      name: "Statutory Electoral Commission Act",
      explanation: "Maintain current remit",
    });
    expect(prov.economic).toBe(-3);
    expect(prov.social).toBe(-4);
    expect(prov.effects && prov.effects.length).toBeGreaterThan(0);
  });
});

describe("getStateLegislatureBillDetail — vote tally scoped to current chamber", () => {
  const BILL_ID = "507f1f77bcf86cd799439099";
  const charStaying = new ObjectId();
  const charDeparted = new ObjectId();
  const charAgainst = new ObjectId();

  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  it("drops a departed voter and re-weights survivors so totals stay within seat count (bug #0836)", async () => {
    // Pre-election chamber: charStaying held 19, charDeparted held 8, charAgainst
    // held 4 — and the stored aggregate banked all of them (35 across a 31-seat
    // chamber). After the state legislature election charStaying holds 14,
    // charAgainst holds 17, and charDeparted lost their seat entirely.
    const bill = {
      _id: BILL_ID,
      stateId: "AZ",
      countryId: "US",
      title: "Roads Bill",
      summary: "Fix the roads",
      sponsorName: "Jo",
      sponsorParty: "1",
      status: "active",
      votesFor: 27,
      votesAgainst: 4,
      votesAbstain: 0,
      votes: {
        [charStaying.toString()]: "for",
        [charDeparted.toString()]: "for",
        [charAgainst.toString()]: "against",
      },
      proposedAt: new Date("2026-06-07T00:00:00Z"),
      provisions: [],
    };

    const db = createMockDb();
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue(bill);
    db.collection("states");
    db.collectionMocks["states"]!.findOne.mockResolvedValue({ stateSenateSeats: 31 });
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockReturnValue(
      cursorOf([
        { sequentialId: 1, name: "Reform Party", abbreviation: "RP", color: "#0000ff" },
        { sequentialId: 2, name: "Republican Party", abbreviation: "GOP", color: "#ff0000" },
      ])
    );
    db.collection("characters");
    db.collectionMocks["characters"]!.find.mockReturnValue(
      cursorOf([
        { _id: charStaying, party: "1" },
        { _id: charDeparted, party: "1" },
        { _id: charAgainst, party: "2" },
      ])
    );
    db.collection("npps");
    db.collectionMocks["npps"]!.find.mockReturnValue(cursorOf([]));
    // CURRENT chamber officials — charDeparted is intentionally absent.
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      cursorOf([
        { characterId: charStaying, countryId: "US", officeType: "stateSenate", seatsHeld: 14 },
        { characterId: charAgainst, countryId: "US", officeType: "stateSenate", seatsHeld: 17 },
      ])
    );

    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "US",
      stateId: "AZ",
      billId: BILL_ID,
      authUser: null,
    });

    expect(detail).not.toBeNull();
    // Headline totals reflect CURRENT seats (14 for / 17 against), not the stale
    // stored aggregate (27 / 4) that crossed the election boundary.
    expect(detail!.votesFor).toBe(14);
    expect(detail!.votesAgainst).toBe(17);
    expect(detail!.votesAbstain).toBe(0);
    const tallyTotal = detail!.voteByParty.reduce((sum, p) => sum + p.total, 0);
    expect(tallyTotal).toBe(31);
    expect(tallyTotal).toBeLessThanOrEqual(detail!.eligibleSeats);
  });
});

describe("getStateLegislatureBillDetail — frozen snapshot for concluded bills (#0982)", () => {
  const BILL_ID = "507f1f77bcf86cd7994390aa";
  const charForStaying = new ObjectId();
  const charAgainstDeparted = new ObjectId();

  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  function seedDb() {
    // Bill was signed into law 14 for / 17 against. After a state election the
    // "for" voter kept their seat but the "against" bloc departed — so live
    // re-scoping would collapse the record to "14 … 0" (the reported #0982 bug).
    const bill = {
      _id: BILL_ID,
      stateId: "AZ",
      countryId: "US",
      title: "Too many prisons",
      summary: "State prisons are expensive",
      category: "appropriations",
      supplyPlan: { kind: "annual", periodStart: 1, lines: [] },
      supplyStatement: {
        asOfTurn: 3,
        currencyCode: "USD",
        proposalPeriodStart: 1,
        proposedTotal: 148,
        lines: [{ id: "prisons", title: "Correctional services", proposedAnnual: 148 }],
      },
      sponsorName: "Jo",
      sponsorParty: "1",
      status: "enacted",
      votesFor: 14,
      votesAgainst: 17,
      votesAbstain: 0,
      votes: {
        [charForStaying.toString()]: "for",
        [charAgainstDeparted.toString()]: "against",
      },
      voteSnapshot: {
        votes: {
          [charForStaying.toString()]: "for",
          [charAgainstDeparted.toString()]: "against",
        },
        weights: {
          [charForStaying.toString()]: 14,
          [charAgainstDeparted.toString()]: 17,
        },
        totals: { for: 14, against: 17, abstain: 0 },
        resolvedAtTurn: 5,
      },
      proposedAt: new Date("2026-06-07T00:00:00Z"),
      provisions: [],
    };

    const db = createMockDb();
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue(bill);
    db.collection("states");
    db.collectionMocks["states"]!.findOne.mockResolvedValue({ stateSenateSeats: 31 });
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockReturnValue(
      cursorOf([
        { sequentialId: 1, name: "Reform Party", abbreviation: "RP", color: "#0000ff" },
        { sequentialId: 2, name: "Republican Party", abbreviation: "GOP", color: "#ff0000" },
      ])
    );
    db.collection("characters");
    db.collectionMocks["characters"]!.find.mockReturnValue(
      cursorOf([
        { _id: charForStaying, party: "1" },
        { _id: charAgainstDeparted, party: "2" },
      ])
    );
    db.collection("npps");
    db.collectionMocks["npps"]!.find.mockReturnValue(cursorOf([]));
    // Post-election chamber: only the "for" voter is still seated. Live scoping
    // would therefore drop the 17 "against" votes and collapse the tally.
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      cursorOf([
        { characterId: charForStaying, countryId: "US", officeType: "stateSenate", seatsHeld: 14 },
      ])
    );
    return { db, bill };
  }

  it("shows the frozen snapshot tally, not a live-scoped collapse, after chamber turnover", async () => {
    const { db, bill } = seedDb();

    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "US",
      stateId: "AZ",
      billId: BILL_ID,
      authUser: null,
    });

    expect(detail).not.toBeNull();
    // Frozen result — NOT the collapsed 14 / 0 a live re-scope would produce.
    expect(detail!.supplyStatement).toEqual(bill.supplyStatement);
    expect(detail!.votesFor).toBe(14);
    expect(detail!.votesAgainst).toBe(17);
    expect(detail!.votesAbstain).toBe(0);
    // Per-party breakdown derives from the same snapshot, so it agrees with the headline.
    const partySum = detail!.voteByParty.reduce((n, p) => n + p.for + p.against + p.abstain, 0);
    expect(partySum).toBe(31);
  });

  it("scopes the same tally in the list view from the snapshot", async () => {
    const { db, bill } = seedDb();
    // The list view loads bills via find().sort().limit().toArray().
    db.collectionMocks["stateBills"]!.find.mockReturnValue(cursorOf([bill]));

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "AZ",
      authUser: null,
    });

    const card = page.bills.find((b) => b.id === BILL_ID);
    expect(card).toBeDefined();
    expect(card!.votesFor).toBe(14);
    expect(card!.votesAgainst).toBe(17);
  });
});

describe("getStateLegislatureBillDetail — an enacted bill keeps the law it replaced", () => {
  const BILL_ID = "507f1f77bcf86cd799439012";

  const legType = {
    _id: "ru_regional_health",
    name: "Regional Health Programme",
    policyDomain: "welfare",
    effectTargetsWeighted: [
      { metricCategoryId: "society", metricId: "healthcareQuality", weight: 1 },
    ],
    policyOptions: [
      {
        id: "o1",
        name: "Minimal",
        explanation: "Token funding.",
        stance: "right",
        effectDirection: 1,
        economic: 2,
        social: 0,
      },
      {
        id: "o2",
        name: "Universal",
        explanation: "Full coverage.",
        stance: "left",
        effectDirection: -1,
        economic: -2,
        social: 0,
      },
    ],
  };

  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  it("shows the pre-enactment law, not the bill's own outcome", async () => {
    // The reported bug. The bill has ALREADY enacted, so the live statePolicies
    // row now points at the option this very bill introduced. Resolving current
    // law live therefore rendered the bill's own outcome in the "Current law"
    // box, and the bill looked like it had re-passed the law already in force.
    const db = createMockDb();
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue({
      _id: BILL_ID,
      stateId: "MOW",
      countryId: "RU",
      title: "Moscow Health Act",
      summary: "Expand coverage.",
      sponsorName: "NPP",
      sponsorParty: "1",
      status: "enacted",
      votesFor: 10,
      votesAgainst: 2,
      votesAbstain: 0,
      votes: {},
      proposedAt: new Date("2026-06-07T00:00:00Z"),
      legislationTypeId: "ru_regional_health",
      provisions: [
        {
          legislationTypeId: "ru_regional_health",
          policyOptionId: "o2",
          effectDirection: -1,
          currentPolicyOptionIdSnapshot: "o1",
          currentPolicyOptionNameSnapshot: "Minimal",
          currentPolicyOptionExplanationSnapshot: "Token funding.",
          policyOptionNameSnapshot: "Universal",
          policyOptionExplanationSnapshot: "Full coverage.",
        },
      ],
    });
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue(cursorOf([legType]));
    db.collection("statePolicies");
    db.collectionMocks["statePolicies"]!.find.mockReturnValue(
      cursorOf([{ stateId: "MOW", legislationTypeId: "ru_regional_health", policyOptionIndex: 1 }])
    );
    db.collection("enactedLaws");
    db.collectionMocks["enactedLaws"]!.find.mockReturnValue(cursorOf([]));

    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "RU",
      stateId: "MOW",
      billId: BILL_ID,
      authUser: null,
    });

    const prov = detail!.provisions[0]!;
    expect(prov.current).toEqual({ name: "Minimal", explanation: "Token funding." });
    expect(prov.proposed).toEqual({ name: "Universal", explanation: "Full coverage." });
    expect(prov.current).not.toEqual(prov.proposed);
    // The ladder positions must differ too, or the effect chips read as a no-op.
    expect(prov.currentPolicyIndex).toBe(0);
    expect(prov.proposedPolicyIndex).toBe(1);
    expect(prov.effects?.length).toBeGreaterThan(0);
  });

  it("still falls back to the live law for a bill proposed before snapshots existed", async () => {
    // Pre-fix documents carry no snapshot at all. They must keep rendering
    // exactly as before rather than showing an empty current-law box.
    const db = createMockDb();
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue({
      _id: BILL_ID,
      stateId: "MOW",
      countryId: "RU",
      title: "Legacy Bill",
      summary: "No snapshots.",
      sponsorName: "NPP",
      sponsorParty: "1",
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      proposedAt: new Date("2026-06-07T00:00:00Z"),
      legislationTypeId: "ru_regional_health",
      provisions: [
        { legislationTypeId: "ru_regional_health", policyOptionId: "o2", effectDirection: -1 },
      ],
    });
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue(cursorOf([legType]));
    db.collection("statePolicies");
    db.collectionMocks["statePolicies"]!.find.mockReturnValue(
      cursorOf([{ stateId: "MOW", legislationTypeId: "ru_regional_health", policyOptionIndex: 0 }])
    );
    db.collection("enactedLaws");
    db.collectionMocks["enactedLaws"]!.find.mockReturnValue(cursorOf([]));

    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "RU",
      stateId: "MOW",
      billId: BILL_ID,
      authUser: null,
    });

    const prov = detail!.provisions[0]!;
    expect(prov.current).toEqual({ name: "Minimal", explanation: "Token funding." });
    expect(prov.proposed).toEqual({ name: "Universal", explanation: "Full coverage." });
  });
});

describe("voteShiftPreview — what Aye and Nay would do to the viewer", () => {
  const BILL_ID = "507f1f77bcf86cd7994390aa";
  const viewerId = new ObjectId();
  const userId = new ObjectId().toString();
  const viewer = {
    _id: viewerId,
    userId: new ObjectId(userId),
    policies: { economic: 0, social: 0 },
  };
  const official = {
    characterId: viewerId,
    nppId: null,
    countryId: "US",
    officeType: "stateSenate",
    state: "TX",
    seatsHeld: 2,
  };
  const bill = {
    _id: new ObjectId(BILL_ID),
    stateId: "TX",
    countryId: "US",
    title: "School Funding Act",
    summary: "Fund schools",
    sponsorName: "Jo",
    sponsorParty: "1",
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    proposedAt: new Date("2026-06-07T00:00:00Z"),
    votingEndsOnTurn: 999,
    provisions: [{ legislationTypeId: "lt-1", effectDirection: 1, economic: 2, social: -2 }],
  };
  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  function wire(db: MockDb) {
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue(bill);
    db.collectionMocks["stateBills"]!.find.mockReturnValue(cursorOf([bill]));
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockReturnValue(cursorOf([]));
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue(cursorOf([]));
    db.collection("statePolicies");
    db.collectionMocks["statePolicies"]!.find.mockReturnValue(cursorOf([]));
    db.collection("characters");
    db.collectionMocks["characters"]!.findOne.mockResolvedValue(viewer);
    db.collectionMocks["characters"]!.find.mockReturnValue(cursorOf([viewer]));
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(official);
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(cursorOf([official]));
  }

  it("the detail carries a preview for a seated viewer", async () => {
    const db = createMockDb();
    wire(db);
    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "US",
      stateId: "TX",
      billId: BILL_ID,
      authUser: { isAdmin: false, userId } as never,
    });
    expect(detail!.canVote).toBe(true);
    expect(detail!.voteShiftPreview).toEqual({
      current: { economic: 0, social: 0 },
      aye: { economic: 0.25, social: -0.25 },
      nay: { economic: -0.25, social: 0.25 },
    });
  });

  it("the detail carries no preview for a spectator", async () => {
    const db = createMockDb();
    wire(db);
    const detail = await getStateLegislatureBillDetail(db as unknown as Db, {
      countryId: "US",
      stateId: "TX",
      billId: BILL_ID,
      authUser: null,
    });
    expect(detail!.voteShiftPreview ?? null).toBeNull();
  });

  it("the list carries a preview on an active bill for a seated viewer", async () => {
    const db = createMockDb();
    wire(db);
    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "TX",
      authUser: { isAdmin: false, userId } as never,
    });
    expect(page.bills[0]!.voteShiftPreview).toEqual({
      current: { economic: 0, social: 0 },
      aye: { economic: 0.25, social: -0.25 },
      nay: { economic: -0.25, social: 0.25 },
    });
  });

  it("the list carries no preview for a viewer with no seat in this chamber", async () => {
    const db = createMockDb();
    wire(db);
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(cursorOf([]));
    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "TX",
      authUser: { isAdmin: false, userId } as never,
    });
    expect(page.bills[0]!.voteShiftPreview ?? null).toBeNull();
  });
});

describe("listStateLegislatureBills — viewer active state bill flag", () => {
  const viewerId = new ObjectId();
  const userId = new ObjectId().toString();
  const cursorOf = (rows: unknown[]) => ({
    toArray: vi.fn().mockResolvedValue(rows),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
  });

  function wire(db: MockDb, activeBill: unknown) {
    db.collection("stateBills");
    db.collectionMocks["stateBills"]!.find.mockReturnValue(cursorOf([]));
    db.collectionMocks["stateBills"]!.findOne.mockResolvedValue(activeBill);
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockReturnValue(cursorOf([]));
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue(cursorOf([]));
    db.collection("characters");
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: viewerId,
      policies: { economic: 0, social: 0 },
    });
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue(
      cursorOf([
        {
          characterId: viewerId,
          countryId: "US",
          officeType: "stateSenate",
          state: "FL",
          seatsHeld: 1,
        },
      ])
    );
  }

  it("flags a viewer with a passed bill still awaiting the governor", async () => {
    const db = createMockDb();
    wire(db, { _id: new ObjectId(), status: "passed" });

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "FL",
      authUser: { isAdmin: false, userId } as never,
    });

    expect(page.hasActiveBill).toBe(true);
    expect(db.collectionMocks["stateBills"]!.findOne).toHaveBeenCalledWith({
      $or: [{ sponsorId: viewerId }, { proposalPayerId: viewerId }],
      stateId: "FL",
      status: { $nin: STATE_TERMINAL_STATUSES },
    });
  });

  it("does not flag a viewer with no in-flight bill", async () => {
    const db = createMockDb();
    wire(db, null);

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "FL",
      authUser: { isAdmin: false, userId } as never,
    });

    expect(page.hasActiveBill).toBe(false);
  });

  it("does not flag or query for an anonymous viewer", async () => {
    const db = createMockDb();
    wire(db, null);

    const page = await listStateLegislatureBills(db as unknown as Db, {
      countryId: "US",
      stateId: "FL",
      authUser: null,
    });

    expect(page.hasActiveBill).toBe(false);
    expect(db.collectionMocks["stateBills"]!.findOne).not.toHaveBeenCalled();
  });
});
