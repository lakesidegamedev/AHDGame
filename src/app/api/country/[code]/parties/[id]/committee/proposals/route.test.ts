import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { notifyRemovalVoteOpened } from "@/lib/parties/officeRemovalNotifications";
import { GET, POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/db/partyLookup", () => ({ findPartyBySequentialId: vi.fn() }));
vi.mock("@/lib/parties/officeRemovalNotifications", () => ({
  notifyRemovalVoteOpened: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/parties/expelMember", () => ({
  notifyExpelVoteOpened: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/time/gameTime", () => ({ getGameTime: async () => ({ currentTurn: 10 }) }));

let db: ReturnType<typeof createMockDb>;
const chairId = new ObjectId();
const source = { _id: new ObjectId(), sequentialId: 1, countryId: "US", chairId, committeeIds: [] };
const target = { _id: new ObjectId(), sequentialId: 2, countryId: "US" };
beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: {
      userId: "test",
      isAdmin: false,
      character: { _id: chairId, countryId: "US", party: "1" },
    },
  } as never);
  vi.mocked(findPartyBySequentialId).mockResolvedValue(source as never);
  db.collection("politicalParties").findOne.mockResolvedValue(target);
  db.collection("states").find.mockReturnValue({
    toArray: async () => [{ _id: "CA" }, { _id: "OR" }, { _id: "WA" }],
  });
  db.collection("committeeProposals").insertOne.mockResolvedValue({ insertedId: new ObjectId() });
});
async function request() {
  return POST(
    new Request("http://localhost/api/proposals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "merge", targetPartyId: target._id.toString() }),
    }),
    { params: Promise.resolve({ code: "us", id: "1" }) }
  );
}
describe("merger proposal geography", () => {
  it.each([
    ["CA", 200],
    ["OR", 200],
    ["WA", 400],
  ] as const)("target in %s returns %s", async (region, status) => {
    db.collection("characters").find.mockReturnValue({
      toArray: async () => [
        { party: "1", homeState: "CA" },
        { party: "2", homeState: region },
      ],
    });
    const response = await request();
    expect(response.status, await response.clone().text()).toBe(status);
    if (status === 400) {
      expect((await response.json()).error).toContain("adjacent region");
      expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
    } else expect(db.collection("committeeProposals").insertOne).toHaveBeenCalledOnce();
  });
  it("does not exempt an admin from merger geography", async () => {
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: {
        userId: "admin",
        isAdmin: true,
        character: { _id: chairId, countryId: "US", party: "1" },
      },
    } as never);
    expect((await request()).status).toBe(400);
    expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
  });
});

it.each(["US", "CA"])("blocks default-party rename submission in %s", async (countryId) => {
  vi.mocked(findPartyBySequentialId).mockResolvedValue({
    ...source,
    countryId,
    isDefault: true,
  } as never);
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: { userId: "test", character: { _id: chairId, countryId, party: "1" } },
  } as never);
  const response = await POST(
    new Request("http://localhost/api/proposals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "rename", newName: "Changed Name", newAbbreviation: "NEW" }),
    }),
    { params: Promise.resolve({ code: countryId.toLowerCase(), id: "1" }) }
  );
  expect(response.status).toBe(400);
  expect((await response.json()).error).toContain("Default parties cannot");
  expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
  expect(db.collection("politicalParties").updateOne).not.toHaveBeenCalled();
});

describe("office removal proposal", () => {
  it("tells the targeted office holder the vote is open, excluding them from the count", async () => {
    const committeeMember = new ObjectId();
    const targetChair = new ObjectId();
    const viceChair = new ObjectId();
    const party = {
      ...source,
      chairId: targetChair,
      viceChairId: viceChair,
      treasurerId: null,
      committeeIds: [committeeMember, new ObjectId(), new ObjectId()],
    };
    vi.mocked(findPartyBySequentialId).mockResolvedValue(party as never);
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "test", character: { _id: committeeMember, countryId: "US", party: "1" } },
    } as never);
    const insertedId = new ObjectId();
    db.collection("committeeProposals").insertOne.mockResolvedValue({ insertedId });

    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "removeOfficeHolder",
          role: "chair",
          targetCharacterId: targetChair.toString(),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );

    expect(response.status).toBe(200);
    expect(notifyRemovalVoteOpened).toHaveBeenCalledOnce();
    const arg = vi.mocked(notifyRemovalVoteOpened).mock.calls[0]![0];
    expect(arg.proposalId).toBe(insertedId);
    expect(arg.role).toBe("chair");
    expect(arg.targetCharacterId.equals(targetChair)).toBe(true);
    // Three committee members plus the vice chair; the targeted chair is excluded.
    expect(arg.eligibleVoters).toBe(4);
    expect(arg.yesNeeded).toBe(3);
    expect(arg.expiresAtTurn).toBe(34);
  });

  it("sends no removal notice for other proposal types", async () => {
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "test", character: { _id: chairId, countryId: "US", party: "1" } },
    } as never);
    db.collection("characters").find.mockReturnValue({
      toArray: async () => [
        { party: "1", homeState: "CA" },
        { party: "2", homeState: "OR" },
      ],
    });
    expect((await request()).status).toBe(200);
    expect(notifyRemovalVoteOpened).not.toHaveBeenCalled();
  });
});

describe("proposal page data for a removal vote", () => {
  it("shows when the vote can pass and counts the target out of the voter set", async () => {
    const targetChair = new ObjectId();
    const committee = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      ...source,
      chairId: targetChair,
      viceChairId: null,
      treasurerId: null,
      committeeIds: committee,
    } as never);
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "test", character: { _id: committee[0], countryId: "US", party: "1" } },
    } as never);
    const createdAt = new Date(Date.now() - 60 * 60 * 1000);
    const removal = {
      _id: new ObjectId(),
      type: "removeOfficeHolder",
      status: "open",
      partyId: source._id,
      proposedBy: committee[0],
      createdAt,
      createdAtTurn: 9,
      expiresAtTurn: 33,
      proposingVotes: [],
      removeOfficeHolder: { role: "chair", targetCharacterId: targetChair },
    };
    db.collection("committeeProposals")
      .find.mockReturnValueOnce({ sort: () => ({ toArray: async () => [removal] }) })
      .mockReturnValueOnce({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) })
      .mockReturnValueOnce({ sort: () => ({ toArray: async () => [] }) });

    const response = await GET(new Request("http://localhost/api/proposals"), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });
    const body = await response.json();
    const view = body.openProposals[0];

    expect(view.earliestPassAt).toBe(
      new Date(createdAt.getTime() + 24 * 60 * 60 * 1000).toISOString()
    );
    expect(view.canPassNow).toBe(false);
    // Five seats on the party, four once the targeted chair is left out: three yes needed.
    expect(view.proposingVoteSummary.notVoted).toBe(4);
    expect(view.proposingVoteSummary.yesNeeded).toBe(3);
  });
});

describe("removal vote cooldown", () => {
  const committeeMember = new ObjectId();
  const targetChair = new ObjectId();
  const partyDoc = () => ({
    ...source,
    chairId: targetChair,
    viceChairId: null,
    treasurerId: null,
    committeeIds: [committeeMember, new ObjectId(), new ObjectId()],
  });

  beforeEach(() => {
    vi.mocked(findPartyBySequentialId).mockResolvedValue(partyDoc() as never);
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "test", character: { _id: committeeMember, countryId: "US", party: "1" } },
    } as never);
    // Current turn is 10 (gameTime mock); the chair won their seat at turn 5.
    db.collection("nationalPartyElections").find.mockReturnValue({
      toArray: async () => [{ position: "chair", winnerId: targetChair, endTurn: 5 }],
    });
  });

  it("refuses to open a removal vote inside 24 turns of the holder taking the seat", async () => {
    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "removeOfficeHolder",
          role: "chair",
          targetCharacterId: targetChair.toString(),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("took the National Chair seat at turn 5");
    expect(body.error).toContain("from turn 29");
    expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
    expect(notifyRemovalVoteOpened).not.toHaveBeenCalled();
  });

  it("lists the lock with its reason and unlock turn for the proposal form", async () => {
    db.collection("committeeProposals")
      .find.mockReturnValueOnce({ sort: () => ({ toArray: async () => [] }) })
      .mockReturnValueOnce({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) })
      .mockReturnValueOnce({ sort: () => ({ toArray: async () => [] }) });

    const response = await GET(new Request("http://localhost/api/proposals"), {
      params: Promise.resolve({ code: "us", id: "1" }),
    });
    const body = await response.json();

    expect(body.removalLocks).toEqual([
      {
        characterId: targetChair.toString(),
        role: "chair",
        reason: "recently_seated",
        sinceTurn: 5,
        unlocksAtTurn: 29,
        message: expect.stringContaining("from turn 29"),
      },
    ]);
  });
});

describe("funds policy proposals", () => {
  it("records the requested scope, local-currency limit and approval method", async () => {
    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "fundsApprovalPolicy",
          scope: "send",
          policy: { threshold: 1500, method: "leadership_or_vote" },
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );
    expect(response.status).toBe(200);
    expect(
      db.collection("committeeProposals").insertOne.mock.calls[0][0].fundsApprovalPolicy
    ).toEqual({ scope: "send", policy: { threshold: 1500, method: "leadership_or_vote" } });
  });
  it("rejects negative limits", async () => {
    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "fundsApprovalPolicy",
          scope: "request",
          policy: { threshold: -1, method: "leadership" },
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );
    expect(response.status).toBe(400);
    expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
  });
});

describe("interim chair proposal", () => {
  it.each([true, false])(
    "enforces the selected vacancy identity (current: %s)",
    async (current) => {
      const nominee = new ObjectId();
      const vacancy = new ObjectId();
      const election = new ObjectId();
      vi.mocked(findPartyBySequentialId).mockResolvedValue({
        ...source,
        chairId: null,
        viceChairId: chairId,
        treasurerId: null,
        committeeIds: [nominee],
        interimChair: null,
        interimChairVacancy: { removalId: vacancy, openedAtTurn: 1 },
      } as never);
      db.collection("characters").findOne.mockResolvedValue({
        _id: nominee,
        party: "1",
        countryId: "US",
      });
      db.collection("nationalPartyElections").findOne.mockResolvedValue({
        _id: election,
        status: "voting",
        endTurn: 100,
      });
      const response = await POST(
        new Request("http://localhost/api/proposals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "interimChairAppointment",
            targetCharacterId: nominee.toString(),
            vacancyId: (current ? vacancy : new ObjectId()).toString(),
            electionId: election.toString(),
          }),
        }),
        { params: Promise.resolve({ code: "us", id: "1" }) }
      );
      expect(response.status).toBe(current ? 200 : 409);
      expect(db.collection("committeeProposals").insertOne).toHaveBeenCalledTimes(current ? 1 : 0);
    }
  );
});

describe("member expulsion and unban proposals", () => {
  it("opens an expelMember proposal for a regular member and notifies the target", async () => {
    const memberId = new ObjectId();
    db.collection("characters").findOne.mockResolvedValue({
      _id: memberId,
      party: "1",
      countryId: "US",
    });

    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "expelMember",
          targetCharacterId: memberId.toString(),
          reason: "Repeated sabotage",
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );

    expect(response.status).toBe(200);
    const inserted = db.collection("committeeProposals").insertOne.mock.calls[0][0];
    expect(inserted.type).toBe("expelMember");
    expect(inserted.expelMember).toEqual({
      targetCharacterId: memberId,
      reason: "Repeated sabotage",
    });

    const { notifyExpelVoteOpened } = await import("@/lib/parties/expelMember");
    expect(notifyExpelVoteOpened).toHaveBeenCalledOnce();
  });

  it("rejects expelMember against a seated committee member", async () => {
    const committeeMemberId = new ObjectId();
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      ...source,
      committeeIds: [committeeMemberId],
    } as never);
    db.collection("characters").findOne.mockResolvedValue({
      _id: committeeMemberId,
      party: "1",
      countryId: "US",
    });

    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "expelMember",
          targetCharacterId: committeeMemberId.toString(),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/committee members cannot be expelled/i);
    expect(db.collection("committeeProposals").insertOne).not.toHaveBeenCalled();
  });

  it("opens an unbanMember proposal only for currently banned characters", async () => {
    const bannedId = new ObjectId();
    vi.mocked(findPartyBySequentialId).mockResolvedValue({
      ...source,
      expelledMembers: [
        {
          characterId: bannedId,
          characterName: "Former Member",
          expelledAtTurn: 5,
          expelledAt: new Date("2026-12-01"),
          method: "purge",
        },
      ],
    } as never);

    const okResponse = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "unbanMember",
          targetCharacterId: bannedId.toString(),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );
    expect(okResponse.status).toBe(200);
    expect(db.collection("committeeProposals").insertOne.mock.calls[0][0].unbanMember).toEqual({
      targetCharacterId: bannedId,
    });

    const badResponse = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "unbanMember",
          targetCharacterId: new ObjectId().toString(),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "1" }) }
    );
    expect(badResponse.status).toBe(400);
    expect((await badResponse.json()).error).toMatch(/not currently banned/i);
  });
});

it.each([
  ["UK", 95, 400],
  ["UK", 96, 200],
  ["UK", 168, 200],
  ["UK", 420, 200],
  ["US", 96, 400],
  ["US", 168, 200],
] as const)(
  "validates %s leadership proposal at %i turns",
  async (countryId, durationTurns, status) => {
    vi.mocked(findPartyBySequentialId).mockResolvedValue({ ...source, countryId } as never);
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "test", character: { _id: chairId, countryId, party: "1" } },
    } as never);
    const response = await POST(
      new Request("http://localhost/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "electionDuration", durationTurns }),
      }),
      { params: Promise.resolve({ code: countryId.toLowerCase(), id: "1" }) }
    );
    expect(response.status).toBe(status);
    if (status === 200) {
      expect(db.collection("committeeProposals").insertOne).toHaveBeenCalledWith(
        expect.objectContaining({
          electionDuration:
            countryId === "UK" ? { durationTurns, leadershipOnly: true } : { durationTurns },
        })
      );
    }
  }
);
