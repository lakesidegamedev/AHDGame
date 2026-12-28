import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

// Non-admin viewers go through the enabled-country gate, which opens its own
// DB handle; the preview tests below are non-admin so the gate is stubbed.
vi.mock("@/lib/countryAccess", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/countryAccess")>();
  return { ...actual, getEnabledCountryIds: vi.fn().mockResolvedValue(["US"]) };
});
import {
  getNationalBillDetail,
  listNationalLegislatureBills,
  nationalBillListTallies,
} from "./nationalBillQueries";
import type { Bill } from "@/lib/db/types/legislation";
import { getCountryConfigForRuntime } from "@/lib/constants/countries";
import type { ScopedVoteOfficial } from "@/lib/congress/billVoting";

describe("getNationalBillDetail — frozen snapshot for concluded bills (#0982)", () => {
  it("uses the origin voteSnapshot for a signed bill instead of re-scoping to the new chamber", async () => {
    const charFor = new ObjectId();
    const charAgainst = new ObjectId();
    const charAbstain = new ObjectId();
    const billId = new ObjectId();

    const bill = {
      _id: billId,
      countryId: "US",
      title: "Signed Act",
      summary: "A concluded bill",
      category: "appropriations",
      supplyPlan: { kind: "annual", periodStart: 1, lines: [] },
      status: "signed",
      originChamber: "house",
      currentChamber: "senate",
      sponsorId: new ObjectId(),
      sponsorName: "Jo",
      sponsorParty: "1",
      coSponsors: [],
      // Stored aggregate deliberately wrong to prove the snapshot wins.
      votesFor: 999,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {
        [charFor.toString()]: "for",
        [charAgainst.toString()]: "against",
        [charAbstain.toString()]: "abstain",
      },
      voteSnapshot: {
        // Self-consistent snapshot (totals derived from the weighted map).
        votes: {
          [charFor.toString()]: "for",
          [charAgainst.toString()]: "against",
          [charAbstain.toString()]: "abstain",
        },
        weights: {
          [charFor.toString()]: 260,
          [charAgainst.toString()]: 170,
          [charAbstain.toString()]: 5,
        },
        totals: { for: 260, against: 170, abstain: 5 },
        resolvedAtTurn: 12,
      },
      proposedAt: new Date("2026-06-07T00:00:00Z"),
    };

    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill);
    // electedOfficials is left EMPTY on purpose: a live re-scope would find no
    // current holders and collapse the tally. The snapshot must override that.

    const detail = await getNationalBillDetail(db as unknown as Db, billId.toString(), null);

    expect(detail).not.toBeNull();
    // Frozen origin-chamber result, not the collapsed live scope nor the bad aggregate.
    expect(detail!.supplyPlan).toEqual(bill.supplyPlan);
    expect(detail).not.toHaveProperty("supplyStatement");
    expect(detail!.votesFor).toBe(260);
    expect(detail!.votesAgainst).toBe(170);
    expect(detail!.votesAbstain).toBe(5);
  });
});

describe("listNationalLegislatureBills — chamber tabs", () => {
  it("lists a concurrent bill in the upper chamber's tab and keeps the UK country scope", async () => {
    const db = createMockDb();
    db.collection("bills");
    // The function calls bills.find twice with different chains — the paged list
    // (project/sort/skip/limit) and a flat provisions scan.
    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: async () => [],
      project: () => ({
        sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
      }),
    });
    db.collectionMocks["bills"]!.countDocuments.mockResolvedValue(0);
    for (const name of ["politicalParties", "legislationTypes", "electedOfficials"]) {
      db.collection(name);
      db.collectionMocks[name]!.find.mockReturnValue({ toArray: async () => [] });
    }

    await listNationalLegislatureBills(db as unknown as Db, {
      countryId: "UK",
      chamber: "lords",
      authUser: { isAdmin: true, userId: new ObjectId().toString() } as never,
    });

    const filter = db.collectionMocks["bills"]!.find.mock.calls[0]![0] as Record<string, unknown>;
    const clause = (filter.$and as { $or: Record<string, unknown>[] }[])[0]!.$or;
    // The upper chamber's tab must reach a bill whose currentChamber is the lower one.
    expect(clause).toContainEqual({ status: "active_both" });
    expect(clause).toContainEqual({ currentChamber: "lords" });
    // ...without displacing the UK scope, which is itself an $or on the same object.
    expect(filter.$or).toBeDefined();
  });
});

describe("nationalBillListTallies — ticket #1075", () => {
  it("live-scopes an open House bill so The Count cannot exceed 435 after a seat transfer", () => {
    const player = new ObjectId();
    const nppOld = new ObjectId();
    const nppDem = new ObjectId();
    const nppFlp = new ObjectId();
    const bill = {
      _id: new ObjectId(),
      countryId: "US",
      title: "Federal Sales and Excise Tax Act",
      status: "active",
      originChamber: "house",
      currentChamber: "house",
      votesFor: 250,
      votesAgainst: 215,
      votesAbstain: 0,
      votes: {
        [`npp_${nppOld.toString()}`]: "for",
        [player.toString()]: "for",
        [`npp_${nppDem.toString()}`]: "for",
        [`npp_${nppFlp.toString()}`]: "against",
      },
    } as unknown as Bill;
    const officials: ScopedVoteOfficial[] = [
      { characterId: player, countryId: "US", officeType: "house", seatsHeld: 30 },
      { characterId: null, nppId: nppDem, countryId: "US", officeType: "house", seatsHeld: 190 },
      { characterId: null, nppId: nppFlp, countryId: "US", officeType: "house", seatsHeld: 215 },
    ];

    const { origin } = nationalBillListTallies(bill, officials, "US", "house", "senate");

    expect(origin).toEqual({ for: 220, against: 215, abstain: 0 });
    expect(origin.for + origin.against + origin.abstain).toBe(435);
  });
});

describe("listNationalLegislatureBills — ticket #1075 live-scoped The Count", () => {
  it("returns scoped origin totals on the list card, not the inflated stored aggregate", async () => {
    const player = new ObjectId();
    const nppOld = new ObjectId();
    const nppDem = new ObjectId();
    const nppFlp = new ObjectId();
    const billId = new ObjectId();
    const bill = {
      _id: billId,
      countryId: "US",
      title: "Federal Sales and Excise Tax Act",
      summary: "A tax bill",
      status: "active",
      originChamber: "house",
      currentChamber: "house",
      sponsorId: new ObjectId(),
      sponsorName: "Saucy Santana",
      sponsorParty: "1",
      category: "tax",
      proposedAt: new Date("2026-08-12T00:00:00Z"),
      votesFor: 250,
      votesAgainst: 215,
      votesAbstain: 0,
      votes: {
        [`npp_${nppOld.toString()}`]: "for",
        [player.toString()]: "for",
        [`npp_${nppDem.toString()}`]: "for",
        [`npp_${nppFlp.toString()}`]: "against",
      },
    };

    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: async () => [bill],
      project: () => ({
        sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [bill] }) }) }),
      }),
    });
    db.collectionMocks["bills"]!.countDocuments.mockResolvedValue(1);
    db.collection("politicalParties");
    db.collectionMocks["politicalParties"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collection("legislationTypes");
    db.collectionMocks["legislationTypes"]!.find.mockReturnValue({ toArray: async () => [] });
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: async () => [
        { characterId: player, countryId: "US", officeType: "house", seatsHeld: 30 },
        { characterId: null, nppId: nppDem, countryId: "US", officeType: "house", seatsHeld: 190 },
        { characterId: null, nppId: nppFlp, countryId: "US", officeType: "house", seatsHeld: 215 },
      ],
    });
    db.collection("gameState");

    const page = await listNationalLegislatureBills(db as unknown as Db, {
      countryId: "US",
      chamber: "house",
      authUser: { isAdmin: true, userId: new ObjectId().toString() } as never,
    });

    expect(page.bills).toHaveLength(1);
    expect(page.bills[0]!.votesFor).toBe(220);
    expect(page.bills[0]!.votesAgainst).toBe(215);
    expect(page.bills[0]!.votesFor + page.bills[0]!.votesAgainst).toBe(435);
  });
});

describe("getNationalBillDetail — concurrent bicameral vote", () => {
  it("scopes the second tally to the upper chamber, not to currentChamber", async () => {
    const senatorFor = new ObjectId();
    const senatorAgainst = new ObjectId();
    const billId = new ObjectId();

    // A concurrent bill carries the LOWER chamber in `currentChamber` — a display
    // default. Scoping the second tally by it resolves to house officials, matches
    // no senator, and empties the upper-chamber result the Senate just voted.
    const bill = {
      _id: billId,
      countryId: "US",
      title: "Join the Conflict",
      summary: "Both chambers vote at once",
      status: "active_both",
      originChamber: "house",
      currentChamber: "house",
      sponsorId: new ObjectId(),
      sponsorName: "Jo",
      sponsorParty: "1",
      coSponsors: [],
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      // Stored aggregates deliberately wrong so a fallback cannot masquerade as a pass.
      otherChamberVotesFor: 999,
      otherChamberVotesAgainst: 999,
      otherChamberVotesAbstain: 0,
      otherChamberVotes: {
        [senatorFor.toString()]: "for",
        [senatorAgainst.toString()]: "against",
      },
      proposedAt: new Date("2026-08-10T00:00:00Z"),
    };

    const db = createMockDb();
    db.collection("bills");
    db.collection("electedOfficials");
    db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill);
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      project: () => ({
        toArray: async () => [
          {
            characterId: senatorFor,
            nppId: null,
            officeType: "senate",
            countryId: "US",
            seatsHeld: 1,
          },
          {
            characterId: senatorAgainst,
            nppId: null,
            officeType: "senate",
            countryId: "US",
            seatsHeld: 1,
          },
        ],
      }),
    });

    const detail = await getNationalBillDetail(db as unknown as Db, billId.toString(), null);

    expect(detail).not.toBeNull();
    expect(detail!.otherChamberVotesFor).toBe(1);
    expect(detail!.otherChamberVotesAgainst).toBe(1);
  });
});

describe("voteShiftPreview — what Aye and Nay would do to the viewer", () => {
  const viewerId = new ObjectId();
  const userId = new ObjectId().toString();
  const viewer = {
    _id: viewerId,
    userId: new ObjectId(userId),
    party: "1",
    countryId: "US",
    policies: { economic: 1, social: 0 },
  };
  const official = {
    characterId: viewerId,
    nppId: null,
    countryId: "US",
    officeType: "house",
    seatsHeld: 1,
  };
  const emptyCursor = () => ({
    toArray: async () => [],
    project: () => ({
      toArray: async () => [],
      sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
    }),
    sort: () => ({
      toArray: async () => [],
      limit: () => ({ toArray: async () => [] }),
      skip: () => ({ limit: () => ({ toArray: async () => [] }) }),
    }),
    limit: () => ({ toArray: async () => [] }),
  });

  function activeBill(billId: ObjectId) {
    return {
      _id: billId,
      countryId: "US",
      title: "Public Works Act",
      summary: "Spend",
      status: "active",
      originChamber: "house",
      currentChamber: "house",
      sponsorId: new ObjectId(),
      sponsorName: "Jo",
      sponsorParty: "1",
      coSponsors: [],
      category: "economic",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      provisions: [{ legislationTypeId: "lt-1", effectDirection: -1, economic: -3, social: 2 }],
      proposedAt: new Date("2026-08-10T00:00:00Z"),
      votingEndsOnTurn: 999,
    };
  }

  it("the list carries a preview for a seated viewer who can vote", async () => {
    const billId = new ObjectId();
    const bill = activeBill(billId);
    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: async () => [bill],
      project: () => ({
        sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [bill] }) }) }),
      }),
    });
    db.collectionMocks["bills"]!.countDocuments.mockResolvedValue(1);
    for (const name of ["politicalParties", "legislationTypes", "users", "gameState"]) {
      db.collection(name);
      db.collectionMocks[name]!.find.mockReturnValue(emptyCursor());
    }
    db.collection("characters");
    db.collectionMocks["characters"]!.findOne.mockResolvedValue(viewer);
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: async () => [official],
      project: () => ({ toArray: async () => [official] }),
    });

    const page = await listNationalLegislatureBills(db as unknown as Db, {
      countryId: "US",
      chamber: "house",
      authUser: { isAdmin: false, userId } as never,
    });

    expect(page.bills[0]!.canVoteOrigin).toBe(true);
    expect(page.bills[0]!.voteShiftPreview).toEqual({
      current: { economic: 1, social: 0 },
      aye: { economic: -0.25, social: 0.25 },
      nay: { economic: 0.25, social: -0.25 },
    });
  });

  it("the list carries no preview for a spectator", async () => {
    const billId = new ObjectId();
    const bill = activeBill(billId);
    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: async () => [bill],
      project: () => ({
        sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [bill] }) }) }),
      }),
    });
    db.collectionMocks["bills"]!.countDocuments.mockResolvedValue(1);
    for (const name of ["politicalParties", "legislationTypes", "electedOfficials"]) {
      db.collection(name);
      db.collectionMocks[name]!.find.mockReturnValue(emptyCursor());
    }

    const page = await listNationalLegislatureBills(db as unknown as Db, {
      countryId: "US",
      chamber: "house",
      authUser: null,
    });

    expect(page.bills[0]!.voteShiftPreview ?? null).toBeNull();
  });

  it("the detail carries a preview measured from the ledger baseline after a vote", async () => {
    const billId = new ObjectId();
    const bill = {
      ...activeBill(billId),
      votes: { [viewerId.toString()]: "for" },
      policyShiftLedger: {
        [viewerId.toString()]: {
          baseline: { economic: 1, social: 0 },
          applied: { economic: -0.25, social: 0.25 },
        },
      },
    };
    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill);
    db.collectionMocks["bills"]!.find.mockReturnValue(emptyCursor());
    for (const name of [
      "politicalParties",
      "legislationTypes",
      "billWhips",
      "npps",
      "users",
      "gameState",
      "governmentFormations",
      "cabinetMembers",
    ]) {
      db.collection(name);
      db.collectionMocks[name]!.find.mockReturnValue(emptyCursor());
    }
    db.collection("characters");
    // Detail loads the viewer by userId and later batch-loads voters by _id.
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      ...viewer,
      policies: { economic: 0.75, social: 0.25 },
    });
    db.collectionMocks["characters"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [viewer] }),
      toArray: async () => [viewer],
    });
    db.collection("electedOfficials");
    db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
      toArray: async () => [official],
      project: () => ({ toArray: async () => [official] }),
    });

    const detail = await getNationalBillDetail(db as unknown as Db, billId.toString(), {
      isAdmin: false,
      userId,
    } as never);

    expect(detail).not.toBeNull();
    expect(detail!.canVoteOrigin).toBe(true);
    expect(detail!.voteShiftPreview).toEqual({
      current: { economic: 0.75, social: 0.25 },
      aye: { economic: 0, social: 0 },
      nay: { economic: 0.5, social: -0.5 },
    });
  });

  it.each([
    ["senate", "active_other", "senate"],
    ["house", "active", "house"],
    ["senate", "active_both", "house"],
  ])(
    "whip counts read the %s-stage whips for a %s bill (queries chamber %s)",
    async (currentChamber, status, expectedChamber) => {
      const billId = new ObjectId();
      const bill = { ...activeBill(billId), currentChamber, status };
      const db = createMockDb();
      db.collection("bills");
      db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill);
      db.collectionMocks["bills"]!.find.mockReturnValue(emptyCursor());
      for (const name of [
        "politicalParties",
        "legislationTypes",
        "billWhips",
        "npps",
        "users",
        "gameState",
        "governmentFormations",
        "cabinetMembers",
      ]) {
        db.collection(name);
        db.collectionMocks[name]!.find.mockReturnValue(emptyCursor());
      }
      db.collection("characters");
      db.collectionMocks["characters"]!.findOne.mockResolvedValue(viewer);
      db.collectionMocks["characters"]!.find.mockReturnValue({
        project: () => ({ toArray: async () => [viewer] }),
        toArray: async () => [viewer],
      });
      db.collection("electedOfficials");
      db.collectionMocks["electedOfficials"]!.find.mockReturnValue({
        toArray: async () => [official],
        project: () => ({ toArray: async () => [official] }),
      });

      await getNationalBillDetail(db as unknown as Db, billId.toString(), {
        isAdmin: false,
        userId,
      } as never);

      const nationalWhipQueries = db.collectionMocks["billWhips"]!.find.mock.calls.map(
        (call: unknown[]) => call[0] as { issuedBy?: string; chamber?: string }
      ).filter((filter) => filter.issuedBy === "nationalParty" && filter.chamber);
      expect(nationalWhipQueries.some((f) => f.chamber === expectedChamber)).toBe(true);
    }
  );
});

describe("Russian runtime bill tallies", () => {
  it.each([
    [{}, "unionCongress", "unionCongressDeputy"],
    [{ ruSovietSuccessionSinceTurn: 4 }, "congressOfPeoplesDeputies", "congressDeputy"],
    [{ ruFederalAssemblySinceTurn: 4 }, "stateDuma", "dumaDeputy"],
  ] as const)("counts active Russian office mandates for %j", (markers, chamber, officeType) => {
    const active = new ObjectId();
    const stale = new ObjectId();
    const foreign = new ObjectId();
    const bill = {
      countryId: "RU",
      status: "active",
      originChamber: chamber,
      currentChamber: officeType,
      votes: { [`npp_${active}`]: "for", [`npp_${stale}`]: "for", [`npp_${foreign}`]: "for" },
      votesFor: 900,
      votesAgainst: 0,
      votesAbstain: 0,
    } as unknown as Bill;
    const officials: ScopedVoteOfficial[] = [
      { countryId: "RU", officeType, nppId: active, characterId: null, seatsHeld: 3 },
      {
        countryId: "RU",
        officeType: "obsoleteDeputy",
        nppId: stale,
        characterId: null,
        seatsHeld: 100,
      },
      { countryId: "CS", officeType, nppId: foreign, characterId: null, seatsHeld: 100 },
    ];
    const config = getCountryConfigForRuntime("RU", "1991-default", markers);
    expect(nationalBillListTallies(bill, officials, "RU", chamber, null, config).origin).toEqual({
      for: 3,
      against: 0,
      abstain: 0,
    });
  });
});

describe("getNationalBillDetail — active character for multi-character accounts (#2060)", () => {
  it("shows vote controls for the active UK MP rather than the account's older character", async () => {
    const userId = new ObjectId();
    const oldCharId = new ObjectId();
    const mpId = new ObjectId();
    const billId = new ObjectId();
    const bill = {
      _id: billId,
      countryId: "UK",
      title: "Budget 2045",
      summary: "Spending",
      status: "active",
      originChamber: "commons",
      currentChamber: "commons",
      sponsorId: new ObjectId(),
      sponsorName: "Jo",
      sponsorParty: "1",
      coSponsors: [],
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      proposedAt: new Date("2026-12-20T00:00:00Z"),
    };

    const db = createMockDb();
    db.collection("bills");
    db.collectionMocks["bills"]!.findOne.mockResolvedValue(bill);
    const emptyCursor = () => ({
      toArray: async () => [],
      project: () => ({
        toArray: async () => [],
        sort: () => ({ skip: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
      }),
      sort: () => ({ toArray: async () => [], limit: () => ({ toArray: async () => [] }) }),
      limit: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks["bills"]!.find.mockReturnValue(emptyCursor());
    for (const name of [
      "politicalParties",
      "legislationTypes",
      "billWhips",
      "npps",
      "gameState",
      "governmentFormations",
      "cabinetMembers",
      "electedOfficials",
    ]) {
      db.collection(name);
      db.collectionMocks[name]!.find.mockReturnValue(emptyCursor());
    }
    db.collection("users");
    db.collectionMocks["users"]!.findOne.mockResolvedValue({
      _id: userId,
      activeCharacterId: mpId,
    });
    db.collection("characters");
    // A userId-only lookup would land on the older US character; only the
    // active-character query returns the seated UK MP.
    const olderCharacter = {
      _id: oldCharId,
      userId,
      name: "John A. Macdonald",
      party: "2",
      countryId: "US",
      homeState: "LA",
      policies: { economic: 0.5, social: -0.5 },
    };
    const mpCharacter = {
      _id: mpId,
      userId,
      name: "Eleanor Whitmore",
      party: "50",
      countryId: "UK",
      homeState: "LON",
      policies: { economic: -0.25, social: 0.25 },
    };
    db.collectionMocks["characters"]!.findOne.mockImplementation(
      async (query: { _id?: ObjectId }) =>
        query._id?.toString() === mpId.toString() ? mpCharacter : olderCharacter
    );
    db.collectionMocks["characters"]!.find.mockReturnValue({
      project: () => ({ toArray: async () => [mpCharacter] }),
      toArray: async () => [mpCharacter],
    });
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);
    const mpOfficial = {
      characterId: mpId,
      nppId: null,
      countryId: "UK",
      officeType: "commons",
      seatsHeld: 1,
    };
    db.collectionMocks["electedOfficials"]!.find.mockImplementation(
      (filter: { characterId?: ObjectId }) => {
        const rows = filter.characterId?.toString() === mpId.toString() ? [mpOfficial] : [];
        return {
          toArray: async () => rows,
          project: () => ({ toArray: async () => rows }),
        };
      }
    );

    const detail = await getNationalBillDetail(db as unknown as Db, billId.toString(), {
      isAdmin: false,
      userId: userId.toString(),
      activeCharacterId: mpId.toString(),
    } as never);

    expect(detail).not.toBeNull();
    expect(detail!.canVoteOrigin).toBe(true);
    // The viewer is the active MP, not the older US character.
    expect(detail!.voteShiftPreview?.current).toEqual({ economic: -0.25, social: 0.25 });
  });
});
