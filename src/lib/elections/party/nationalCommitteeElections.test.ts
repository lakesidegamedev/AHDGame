vi.mock("./leadershipVoterFilter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./leadershipVoterFilter")>()),
  leadershipEligibilityFilters: async () => ({ voterFilter: {}, candidateFilter: {} }),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(),
  createNotifications: vi.fn(),
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const committeeElectionId = new ObjectId();
const newMemberId = new ObjectId();
const returningMemberId = new ObjectId();
const partyDocId = new ObjectId();

interface SetupOptions {
  method?: "committee" | "party" | "influence";
  openElections?: Array<Record<string, unknown>>;
  previousCommitteeIds?: ObjectId[];
}

async function setup(options: SetupOptions = {}) {
  const db = createMockDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  const partyId = "2";
  const party = {
    _id: partyDocId,
    sequentialId: 2,
    countryId: "US",
    name: "Democratic Party",
    leadershipElectionMethod: options.method ?? "committee",
    committeeIds: options.previousCommitteeIds ?? [returningMemberId],
  };

  db.collection("nationalCommitteeElections");
  db.collectionMocks.nationalCommitteeElections.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: committeeElectionId,
        partyId,
        countryId: "US",
        status: "voting",
        endTurn: 10,
      },
    ]),
  });

  db.collection("nationalCommitteeCandidates");
  db.collectionMocks.nationalCommitteeCandidates.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: new ObjectId(),
        electionId: committeeElectionId,
        characterId: newMemberId,
        characterName: "New Member",
        partyId,
        countryId: "US",
        enteredAt: new Date("2026-01-01T00:00:00Z"),
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId: committeeElectionId,
        characterId: returningMemberId,
        characterName: "Returning Member",
        partyId,
        countryId: "US",
        enteredAt: new Date("2026-01-02T00:00:00Z"),
        status: "active",
      },
    ]),
  });

  db.collection("nationalCommitteeVotes");
  db.collectionMocks.nationalCommitteeVotes.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([
      {
        _id: new ObjectId(),
        electionId: committeeElectionId,
        voterId: new ObjectId(),
        candidateIds: [newMemberId, returningMemberId],
        votedAt: new Date("2026-01-03T00:00:00Z"),
      },
    ]),
  });

  db.collection("politicalParties");
  db.collectionMocks.politicalParties.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([party]),
  });
  db.collectionMocks.politicalParties.findOne.mockResolvedValue(party);

  db.collection("nationalPartyElections");
  db.collectionMocks.nationalPartyElections.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(
      options.openElections ?? [
        {
          _id: new ObjectId(),
          partyId,
          countryId: "US",
          position: "chair",
          status: "voting",
          endTurn: 50,
        },
      ]
    ),
  });

  db.collection("characters");
  db.collectionMocks.characters.findOne.mockImplementation(async (filter: { _id: ObjectId }) => ({
    _id: filter._id,
    userId: new ObjectId(),
  }));

  db.collection("users");
  return db;
}

async function runResolution() {
  const { processCompletedCommitteeElections } = await import("./nationalCommitteeElections");
  return processCompletedCommitteeElections(10, new Date("2026-01-04T00:00:00Z"));
}

async function sentNotifications() {
  const { createNotification } = await import("@/lib/notifications");
  return vi.mocked(createNotification).mock.calls.map((call) => call[0]);
}

describe("committee election leadership ballot notification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("notifies a newly seated member of an open committee-method leadership race", async () => {
    await setup();
    const resolved = await runResolution();
    expect(resolved).toBe(1);

    const notifications = await sentNotifications();
    const ballots = notifications.filter((n) => n.type === "committee_leadership_vote_eligible");
    expect(ballots).toHaveLength(1);
    expect(ballots[0].metadata?.recipientCharacterId).toBe(newMemberId.toString());
    expect(ballots[0].title).toBe("National Chair Election Open to Your Vote");
    expect(ballots[0].message).toContain("Democratic Party");
    expect(ballots[0].message).toContain("by committee");

    const elected = notifications.filter((n) => n.type === "committee_elected");
    expect(elected).toHaveLength(2);
  });

  it("does not remind a re-elected committee member who was already seated", async () => {
    await setup({ previousCommitteeIds: [newMemberId, returningMemberId] });
    await runResolution();

    const notifications = await sentNotifications();
    const ballots = notifications.filter((n) => n.type === "committee_leadership_vote_eligible");
    expect(ballots).toHaveLength(0);
    expect(notifications.filter((n) => n.type === "committee_elected")).toHaveLength(2);
  });

  it("skips parties that do not elect leadership by committee", async () => {
    await setup({ method: "party" });
    await runResolution();

    const notifications = await sentNotifications();
    expect(
      notifications.filter((n) => n.type === "committee_leadership_vote_eligible")
    ).toHaveLength(0);
  });

  it("skips when the party has no open leadership election", async () => {
    await setup({ openElections: [] });
    await runResolution();

    const notifications = await sentNotifications();
    expect(
      notifications.filter((n) => n.type === "committee_leadership_vote_eligible")
    ).toHaveLength(0);
  });

  it("skips a leadership election whose voting window has already closed", async () => {
    await setup({
      openElections: [
        {
          _id: new ObjectId(),
          partyId: "2",
          countryId: "US",
          position: "chair",
          status: "voting",
          endTurn: 10,
        },
      ],
    });
    await runResolution();

    const notifications = await sentNotifications();
    expect(
      notifications.filter((n) => n.type === "committee_leadership_vote_eligible")
    ).toHaveLength(0);
  });
});
