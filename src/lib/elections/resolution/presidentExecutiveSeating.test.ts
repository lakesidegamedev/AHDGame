vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

/**
 * Unit tests for seatPresidentialExecutive — focused on the invariant that a
 * newly-seated President/VP must not remain an active candidate in any other
 * (down-ballot) race. A lingering candidacy could otherwise resolve later and
 * seat the executive into a second office (the IL phantom-senator failure mode).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { seatPresidentialExecutive } from "./presidentExecutiveSeating";

vi.mock("@/lib/cabinetTransition", () => ({
  clearCabinetOnTransition: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/singleplayer", () => ({ isSingleplayer: vi.fn(() => true) }));

const NOW = new Date("2025-11-15T00:00:00Z");

function makeElection(overrides: Partial<Election> = {}): Election {
  return {
    _id: new ObjectId(),
    countryId: "US",
    electionType: "president",
    cycle: 1,
    status: "completed",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as Election;
}

let db: MockDb;

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  for (const name of ["electedOfficials", "characters", "npps", "electionCandidates"]) {
    db.collection(name);
  }
  db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue(null);
  // Both the winner-character and VP-character lookups read from characters.findOne.
  db.collectionMocks["characters"]!.findOne.mockImplementation(async (filter) =>
    (filter as Record<string, unknown>).singleplayerHeadOfState
      ? null
      : {
          _id: new ObjectId(),
          name: "Exec",
          party: "1",
          careerHistory: [],
          executiveTermsServed: 0,
        }
  );
});

describe("seatPresidentialExecutive", () => {
  it.each([
    ["NPP to player", true, false, false],
    ["player to NPP", false, true, false],
    ["player A to player B", false, false, false],
    ["same player incumbent", false, false, true],
    ["same NPP incumbent", true, true, true],
  ] as const)(
    "handles %s presidential transition and cabinet policy",
    async (_label, priorIsNpp, winnerIsNpp, samePerson) => {
      const priorId = new ObjectId();
      const winnerId = samePerson ? priorId : new ObjectId();
      const election = makeElection();
      db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
        countryId: "US",
        officeType: "president",
        characterId: priorIsNpp ? null : priorId,
        nppId: priorIsNpp ? priorId : null,
      });
      if (winnerIsNpp) {
        db.collectionMocks["npps"]!.findOne.mockResolvedValue({
          _id: winnerId,
          name: "Winner",
          party: "2",
        });
      }
      const winnerCandidate = {
        _id: new ObjectId(),
        isNPP: winnerIsNpp,
        characterId: winnerIsNpp ? undefined : winnerId,
        nppId: winnerIsNpp ? winnerId : undefined,
        characterName: "Winner",
        party: "2",
      } as unknown as ElectionCandidate;

      await seatPresidentialExecutive(db as unknown as Db, {
        election,
        winnerCandidate,
        now: NOW,
      });

      expect(clearCabinetOnTransition).toHaveBeenCalledTimes(samePerson ? 0 : 1);
      expect(db.collectionMocks["electedOfficials"]!.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ officeType: "president" }),
        expect.objectContaining({
          $set: expect.objectContaining({
            party: "2",
            isNPP: winnerIsNpp,
            characterId: winnerIsNpp ? null : winnerId,
            nppId: winnerIsNpp ? winnerId : undefined,
          }),
        }),
        { upsert: true }
      );
      const actorCollection = winnerIsNpp ? "npps" : "characters";
      expect(db.collectionMocks[actorCollection]!.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: winnerId }),
        expect.objectContaining({
          $set: expect.objectContaining({ currentOffice: { type: "president" } }),
        })
      );
      expect(db.collection("governmentFormations").updateOne).toHaveBeenCalledWith(
        { _id: "US" },
        {
          $set: expect.objectContaining({
            governingPartyId: "2",
            formationType: null,
            pmCharacterId: winnerIsNpp ? null : winnerId,
            pmNppId: winnerIsNpp ? winnerId : null,
          }),
        }
      );
    }
  );

  it("withdraws the President's and VP's still-active candidacies in other races", async () => {
    const presId = new ObjectId();
    const vpId = new ObjectId();
    const election = makeElection();
    const winnerCandidate = {
      _id: new ObjectId(),
      isNPP: false,
      characterId: presId,
      characterName: "President Pat",
      party: "1",
    } as unknown as ElectionCandidate;

    await seatPresidentialExecutive(db as unknown as Db, {
      election,
      winnerCandidate,
      vpCharId: vpId,
      now: NOW,
    });

    const withdrawCall = db.collectionMocks["electionCandidates"]!.updateMany.mock.calls.find(
      (c) => c[0]?.status === "active" && c[1]?.$set?.status === "withdrawn"
    );
    expect(withdrawCall).toBeDefined();
    const orClause = withdrawCall![0].$or as Array<Record<string, unknown>>;
    const ids = orClause
      .map((o) => (o.characterId as ObjectId | undefined)?.toString())
      .filter(Boolean);
    expect(ids).toContain(presId.toString());
    expect(ids).toContain(vpId.toString());
  });

  it("country-corrects the transition for a non-US (BR) election", async () => {
    const presId = new ObjectId();
    const election = makeElection({ countryId: "BR" });
    const winnerCandidate = {
      _id: new ObjectId(),
      isNPP: false,
      characterId: presId,
      characterName: "Presidente Paulo",
      party: "1",
    } as unknown as ElectionCandidate;

    await seatPresidentialExecutive(db as unknown as Db, {
      election,
      winnerCandidate,
      now: NOW,
    });

    // Cabinet clears for the election's own country, not a hardcoded US.
    expect(clearCabinetOnTransition).toHaveBeenCalledWith(expect.anything(), "BR");

    // Executive term counter increments under the BR key, not US.
    const winnerUpdate = db.collectionMocks["characters"]!.updateOne.mock.calls.find(
      (c) =>
        (c[0] as Record<string, unknown>)?._id === presId && (c[1] as { $push?: unknown })?.$push
    );
    expect(winnerUpdate).toBeDefined();
    const set = (winnerUpdate![1] as { $set: Record<string, unknown> }).$set;
    expect(set["executiveTermsServed.BR"]).toBe(1);
    expect(set["executiveTermsServed.US"]).toBeUndefined();
  });

  it.each([
    [0, true],
    [1, false],
  ] as const)("marks founding term status for cycle %i", async (cycle, foundingTerm) => {
    const presId = new ObjectId();
    const election = makeElection({ cycle });
    const winnerCandidate = {
      _id: new ObjectId(),
      isNPP: false,
      characterId: presId,
      characterName: "Winner",
      party: "1",
    } as unknown as ElectionCandidate;

    await seatPresidentialExecutive(db as unknown as Db, {
      election,
      winnerCandidate,
      now: NOW,
    });

    const winnerUpdate = db.collectionMocks["characters"]!.updateOne.mock.calls.find(
      (c) =>
        (c[0] as Record<string, unknown>)?._id === presId && (c[1] as { $push?: unknown })?.$push
    );
    const event = (winnerUpdate![1] as { $push: { careerHistory: Record<string, unknown> } }).$push
      .careerHistory;
    expect(event.foundingTerm).toBe(foundingTerm ? true : undefined);
  });

  it("seats an acting president without counting a term or recording an election win", async () => {
    const presId = new ObjectId();
    const election = makeElection({ cycle: 0 });
    const winnerCandidate = {
      _id: new ObjectId(),
      isNPP: false,
      characterId: presId,
      characterName: "Acting Person",
      party: "1",
    } as unknown as ElectionCandidate;

    await seatPresidentialExecutive(db as unknown as Db, {
      election,
      winnerCandidate,
      now: NOW,
      acting: true,
    });

    const winnerUpdate = db.collectionMocks["characters"]!.updateOne.mock.calls.find(
      (c) =>
        (c[0] as Record<string, unknown>)?._id === presId && (c[1] as { $push?: unknown })?.$push
    );
    expect(winnerUpdate).toBeDefined();
    const update = winnerUpdate![1] as {
      $set: Record<string, unknown>;
      $push: { careerHistory: { type: string; officeLabel: string; foundingTerm?: boolean } };
    };
    expect(Object.keys(update.$set).some((k) => k.startsWith("executiveTermsServed"))).toBe(false);
    expect(update.$push.careerHistory.type).toBe("appointed");
    expect(update.$push.careerHistory.foundingTerm).toBeUndefined();
    expect(update.$push.careerHistory.officeLabel).toMatch(/^Acting /);
    const officialSet = db.collectionMocks["electedOfficials"]!.updateOne.mock.calls.find(
      (c) => (c[1] as { $set?: Record<string, unknown> })?.$set?.characterName === "Acting Person"
    );
    expect((officialSet![1] as { $set: Record<string, unknown> }).$set.isActing).toBe(true);
  });

  it.each([
    ["an elected NPP term", 1, false, true],
    ["a founding NPP term", 0, false, false],
    ["an acting NPP presidency", 1, true, false],
  ] as const)("counts %s toward the NPP's limit: %s", async (_label, cycle, acting, counts) => {
    const nppId = new ObjectId();
    const election = makeElection({ cycle });
    const winnerCandidate = {
      _id: new ObjectId(),
      isNPP: true,
      nppId,
      characterName: "NPP Winner",
      party: "1",
    } as unknown as ElectionCandidate;

    await seatPresidentialExecutive(db as unknown as Db, {
      election,
      winnerCandidate,
      now: NOW,
      acting,
    });

    const termWrite = db.collectionMocks["npps"]!.updateOne.mock.calls.find(
      (c) => (c[1] as { $inc?: unknown })?.$inc
    );
    if (!counts) {
      expect(termWrite).toBeUndefined();
      return;
    }
    expect(termWrite).toEqual([
      { _id: nppId, lastExecutiveTermElectionId: { $ne: election._id.toString() } },
      {
        $inc: { "executiveTermsServed.US": 1 },
        $set: { lastExecutiveTermElectionId: election._id.toString() },
      },
    ]);
  });

  it("keeps the local head of state seated when an election resolves", async () => {
    const pinnedId = new ObjectId();
    const winnerId = new ObjectId();
    db.collectionMocks["characters"]!.findOne.mockResolvedValue({
      _id: pinnedId,
      countryId: "US",
      name: "Permanent President",
      party: "1",
      singleplayerHeadOfState: true,
    });
    await seatPresidentialExecutive(db as unknown as Db, {
      election: makeElection(),
      winnerCandidate: {
        _id: new ObjectId(),
        isNPP: false,
        characterId: winnerId,
        characterName: "Election Winner",
        party: "2",
      } as unknown as ElectionCandidate,
      now: NOW,
    });

    expect(db.collectionMocks["characters"]!.updateOne).toHaveBeenCalledWith(
      { _id: pinnedId },
      expect.objectContaining({
        $set: expect.objectContaining({ currentOffice: { type: "president" } }),
      })
    );
    expect(db.collectionMocks["characters"]!.updateOne).not.toHaveBeenCalledWith(
      { _id: winnerId },
      expect.anything()
    );
  });
});
