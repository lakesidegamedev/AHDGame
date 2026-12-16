vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeEach, describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, assertSetFields, type MockCollection } from "@/lib/test-utils/mockDb";
import {
  applyElectionDurationEffect,
  applyElectionMethodEffect,
  applyPositionShiftEffect,
  applyCampaignerAppointmentEffect,
  applyRemoveOfficeHolderEffect,
  applyTransactionApprovalModeEffect,
  attemptResolution,
  castVote,
  checkResolution,
  expireOpenProposals,
  clampPosition,
  isPositionShiftLocked,
  isProposalTypeLocked,
  processMergeProposal,
  setProposalCooldown,
  withdrawVote,
} from "./proposals";
import type { PoliticalParty } from "@/lib/db/types/party";
import { POSITION_SHIFT_COOLDOWN_TURNS, PROPOSAL_COOLDOWN_TURNS } from "./proposalConstants";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import * as gameTimeModule from "@/lib/time/gameTime";
import { getPartyNppCapacity } from "@/lib/npp/partyCapacity";
import { assertMergeEligibility } from "./mergeEligibility";
import { notifyRemovedByCommittee } from "./officeRemovalNotifications";

vi.mock("./mergeEligibility", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mergeEligibility")>()),
  assertMergeEligibility: vi.fn(),
}));

vi.mock("@/lib/npp/partyCapacity", () => ({ getPartyNppCapacity: vi.fn() }));
vi.mock("./officeRemovalNotifications", () => ({
  notifyRemovedByCommittee: vi.fn().mockResolvedValue(undefined),
}));
beforeEach(() => {
  vi.mocked(assertMergeEligibility).mockResolvedValue(undefined);
  vi.mocked(getPartyNppCapacity).mockResolvedValue({
    activeMemberCount: 5,
    maxNpps: 25,
    ceiling: 25,
  });
});

vi.mock("@/lib/time/gameTime", async () => {
  const actual = await vi.importActual<typeof gameTimeModule>("@/lib/time/gameTime");
  return {
    ...actual,
    getGameTime: vi.fn(),
  };
});

vi.mock("@/lib/coalitions/absorbParty", () => ({
  absorbPartyIntoCoalitions: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/turn/parliamentaryGovernment", () => ({
  updateParliamentaryGovernmentSeats: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/governors/senateVacancy", () => ({
  notifyGovernorOfSenateVacancy: vi.fn().mockResolvedValue(undefined),
}));

function mockGameTime(currentTurn: number, effectiveNow: Date) {
  vi.mocked(gameTimeModule.getGameTime).mockResolvedValue({
    currentTurn,
    lastTurnProcessed: effectiveNow,
    isActive: true,
    pausedAt: null,
    effectiveNow,
    startingYear: 2019,
  });
}

// Resolution rule per the 2026-05-22 amendments-via-CommitteeProposal
// redesign: PASS requires yes >= ceil(0.6 * committeeSize). REJECT early
// when remaining undecided voters can't lift yes to the threshold. On
// `expired: true`, abstainers count as nay → final verdict on yes-count.
describe("checkResolution (60% threshold, abstain = nay at expiry)", () => {
  describe("standard 9-voter committee (full leadership + 6 committee)", () => {
    // 9 × 0.6 = 5.4 → ceil → 6 yes needed.
    it("passes once 6 yes votes are in", () => {
      expect(checkResolution(6, 0, 9)).toBe("passed");
    });

    it("stays open with 5 yes (not enough yet, 4 abstainers could swing)", () => {
      expect(checkResolution(5, 0, 9)).toBe("open");
    });

    it("rejects early when no votes lock out the threshold", () => {
      // 4 no → only 5 remaining slots → max possible yes = 5 < 6.
      expect(checkResolution(0, 4, 9)).toBe("rejected");
    });

    it("stays open at the boundary", () => {
      // 3 no → 6 remaining could all vote yes → still reachable.
      expect(checkResolution(0, 3, 9)).toBe("open");
    });
  });

  describe("small committee sizes", () => {
    // Chair only — committeeSize = 1, yesNeeded = ceil(0.6) = 1.
    it("single voter yes → passed", () => {
      expect(checkResolution(1, 0, 1)).toBe("passed");
    });

    // 3 leadership only — yesNeeded = ceil(1.8) = 2.
    it("3-voter committee passes at 2 yes", () => {
      expect(checkResolution(2, 0, 3)).toBe("passed");
    });

    it("3-voter committee rejects early at 2 no", () => {
      // 2 no → 1 remaining → max yes = 1 < 2 → rejected.
      expect(checkResolution(0, 2, 3)).toBe("rejected");
    });
  });

  describe("expiry: abstain = nay", () => {
    it("at expiry, 5 yes / 0 no / 4 abstain in a 9-voter committee → rejected", () => {
      // Threshold is 6 yes. Abstain → nay → final yes = 5 < 6.
      expect(checkResolution(5, 0, 9, { expired: true })).toBe("rejected");
    });

    it("at expiry, 6 yes / 0 no / 3 abstain in a 9-voter committee → passed", () => {
      expect(checkResolution(6, 0, 9, { expired: true })).toBe("passed");
    });

    it("at expiry, all abstain (0/0) in a 9-voter committee → rejected", () => {
      expect(checkResolution(0, 0, 9, { expired: true })).toBe("rejected");
    });
  });

  describe("edge cases", () => {
    it("zero-voter committee rejects (no one eligible)", () => {
      expect(checkResolution(0, 0, 0)).toBe("rejected");
    });

    it("zero votes on a populated committee stays open during voting", () => {
      expect(checkResolution(0, 0, 9)).toBe("open");
    });

    it("4 yes + 5 no in a 9-voter committee rejects (can't reach 6)", () => {
      expect(checkResolution(4, 5, 9)).toBe("rejected");
    });
  });
});

describe("clampPosition", () => {
  it("allows shift within range", () => {
    expect(clampPosition(3, 1)).toBe(4);
    expect(clampPosition(-3, -1)).toBe(-4);
  });

  it("clamps at +5", () => {
    expect(clampPosition(5, 1)).toBe(5);
  });

  it("clamps at -5", () => {
    expect(clampPosition(-5, -1)).toBe(-5);
  });

  it("shifts from 0", () => {
    expect(clampPosition(0, 1)).toBe(1);
    expect(clampPosition(0, -1)).toBe(-1);
  });
});

// Election row shape used by the applyElectionDurationEffect tests below.
// Kept narrow — only the fields the helper reads + writes are required.
interface ElectionRow {
  _id: ObjectId;
  partyId: string;
  countryId: string;
  startTurn: number;
  endTurn: number;
  startTime: Date;
  endTime: Date;
  durationTurns: number;
  status: "voting" | "completed" | "cancelled";
}

interface NationalVoteRow {
  _id: ObjectId;
  electionId: ObjectId;
  voterId: ObjectId;
  voterPartyInfluence?: number;
}

// Captures DB writes so we can assert what gets written without standing up
// a real Mongo. Supports `politicalParties.findOne/updateOne` plus
// `find/bulkWrite` on the two election collections.
function makeDbStub(opts: {
  party?: Record<string, unknown> | null;
  officerElections?: ElectionRow[];
  committeeElections?: ElectionRow[];
  nationalVotes?: NationalVoteRow[];
  characters?: Array<{ _id: ObjectId; partyInfluence?: number }>;
}) {
  const updates: Array<{ collection: string; filter: unknown; update: unknown }> = [];
  const bulkOps: Record<string, Array<{ filter: unknown; update: unknown }>> = {
    nationalPartyElections: [],
    nationalCommitteeElections: [],
    nationalPartyVotes: [],
  };
  const officerRows = opts.officerElections ?? [];
  const committeeRows = opts.committeeElections ?? [];

  const collection = vi.fn().mockImplementation((name: string) => {
    if (name === "politicalParties") {
      return {
        findOne: vi.fn().mockResolvedValue(opts.party ?? null),
        updateOne: vi.fn().mockImplementation((filter: unknown, update: unknown) => {
          updates.push({ collection: name, filter, update });
          return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
        }),
      };
    }
    if (name === "nationalPartyElections" || name === "nationalCommitteeElections") {
      const rows = name === "nationalPartyElections" ? officerRows : committeeRows;
      return {
        find: vi.fn().mockImplementation((filter: Record<string, unknown>) => ({
          toArray: () =>
            Promise.resolve(
              rows.filter(
                (r) =>
                  (filter.partyId === undefined || r.partyId === filter.partyId) &&
                  (filter.countryId === undefined || r.countryId === filter.countryId) &&
                  (filter.status === undefined || r.status === filter.status)
              )
            ),
        })),
        bulkWrite: vi
          .fn()
          .mockImplementation((ops: Array<{ updateOne: { filter: unknown; update: unknown } }>) => {
            for (const op of ops) bulkOps[name].push(op.updateOne);
            return Promise.resolve({ modifiedCount: ops.length });
          }),
      };
    }
    if (name === "nationalPartyVotes") {
      return {
        find: vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue(opts.nationalVotes ?? []),
        }),
        bulkWrite: vi
          .fn()
          .mockImplementation((ops: Array<{ updateOne: { filter: unknown; update: unknown } }>) => {
            for (const op of ops) bulkOps.nationalPartyVotes.push(op.updateOne);
            return Promise.resolve({ modifiedCount: ops.length });
          }),
      };
    }
    if (name === "characters") {
      return {
        find: vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue(opts.characters ?? []),
        }),
      };
    }
    return {};
  });
  return { db: { collection } as unknown as Db, updates, bulkOps };
}

describe("applyElectionMethodEffect (ticket #1196)", () => {
  it("snapshots existing voters' influence when an active election becomes influence-weighted", async () => {
    const partyId = makePartyId();
    const electionId = new ObjectId();
    const voterId = new ObjectId();
    const { db, bulkOps } = makeDbStub({
      party: { _id: partyId, sequentialId: 2, countryId: "UK" },
      officerElections: [
        {
          _id: electionId,
          partyId: "2",
          countryId: "UK",
          startTurn: 410,
          endTurn: 482,
          startTime: new Date("2026-08-26T18:00:00.000Z"),
          endTime: new Date("2026-08-29T18:00:00.000Z"),
          durationTurns: 72,
          status: "voting",
        },
      ],
      nationalVotes: [{ _id: new ObjectId(), electionId, voterId }],
      characters: [{ _id: voterId, partyInfluence: 289.6 }],
    });

    await applyElectionMethodEffect(db, {
      type: "electionMethod",
      partyId,
      electionMethod: { method: "influence" },
    } as unknown as CommitteeProposal);

    expect(bulkOps.nationalPartyVotes).toHaveLength(1);
    expect(bulkOps.nationalPartyVotes[0]).toMatchObject({
      filter: { electionId, voterId },
      update: { $set: { voterPartyInfluence: 289.6 } },
    });
  });
});

function makePartyId(): ObjectId {
  return new ObjectId();
}

describe("applyPositionShiftEffect (4-axis support)", () => {
  it("writes economicPosition when axis = economic", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, economicPosition: 2, socialPosition: 0 },
    });
    await applyPositionShiftEffect(db, {
      type: "positionShift",
      partyId,
      positionShift: { axis: "economic", direction: 1 },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.economicPosition).toBe(3);
  });

  it("writes socialPosition when axis = social", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, economicPosition: 0, socialPosition: -3 },
    });
    await applyPositionShiftEffect(db, {
      type: "positionShift",
      partyId,
      positionShift: { axis: "social", direction: -1 },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.socialPosition).toBe(-4);
  });

  it("no-ops on a retired axis instead of throwing (ticket #1032)", async () => {
    // `foreignPolicy` / `culture` can no longer be proposed, but a proposal
    // created before they were retired could still be sitting open. Applying
    // it must not throw — that would wedge proposal resolution for the party.
    for (const axis of ["foreignPolicy", "culture"] as const) {
      const partyId = makePartyId();
      const { db, updates } = makeDbStub({ party: { _id: partyId } });
      await expect(
        applyPositionShiftEffect(db, {
          type: "positionShift",
          partyId,
          positionShift: { axis, direction: 1 },
        } as unknown as CommitteeProposal)
      ).resolves.toBeUndefined();
      expect(updates).toHaveLength(0);
    }
  });

  it("recovers from a party row stuck at NaN (legacy bug pre-2026-05-22 redesign)", async () => {
    // Pre-redesign applyPositionShiftEffect could persist NaN when the
    // field was absent: clampPosition(undefined, 1) = NaN. Subsequent
    // proposals re-read NaN → NaN + direction = NaN → still NaN. The
    // proposal "passed" but the position never moved. Number.isFinite
    // guard recovers the party by treating non-finite as 0.
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, economicPosition: Number.NaN },
    });
    await applyPositionShiftEffect(db, {
      type: "positionShift",
      partyId,
      positionShift: { axis: "economic", direction: 1 },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    // NaN treated as neutral 0 → 0 + 1 = 1.
    expect(setOp.economicPosition).toBe(1);
  });

  it("clamps at ±5", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, economicPosition: 5 },
    });
    await applyPositionShiftEffect(db, {
      type: "positionShift",
      partyId,
      positionShift: { axis: "economic", direction: 1 },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.economicPosition).toBe(5);
  });
});

describe("setProposalCooldown", () => {
  it("locks the affected axis for POSITION_SHIFT_COOLDOWN_TURNS on positionShift pass", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({});
    await setProposalCooldown(
      db,
      {
        type: "positionShift",
        partyId,
        positionShift: { axis: "social", direction: 1 },
      } as unknown as CommitteeProposal,
      100
    );
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp["positionShiftCooldowns.social.lockedUntilTurn"]).toBe(
      100 + POSITION_SHIFT_COOLDOWN_TURNS
    );
    // Doesn't touch other axes.
    expect(setOp["positionShiftCooldowns.economic.lockedUntilTurn"]).toBeUndefined();
  });

  it("locks the type cooldown for PROPOSAL_COOLDOWN_TURNS on non-positionShift pass", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({});
    await setProposalCooldown(
      db,
      {
        type: "rename",
        partyId,
        rename: { newName: "X", newAbbreviation: "X" },
      } as unknown as CommitteeProposal,
      200
    );
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp["proposalCooldowns.rename.lockedUntilTurn"]).toBe(200 + PROPOSAL_COOLDOWN_TURNS);
  });

  it("locks all proposal-cooldown types independently", async () => {
    const types = [
      "rename",
      "merge",
      "electionMethod",
      "electionDuration",
      "removeOfficeHolder",
      "transactionApprovalMode",
    ] as const;
    for (const type of types) {
      const { db, updates } = makeDbStub({});
      await setProposalCooldown(
        db,
        { type, partyId: makePartyId() } as unknown as CommitteeProposal,
        50
      );
      const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
      expect(setOp[`proposalCooldowns.${type}.lockedUntilTurn`]).toBe(50 + PROPOSAL_COOLDOWN_TURNS);
    }
  });
});

describe("isPositionShiftLocked", () => {
  it("returns false when the cooldown map is absent", () => {
    expect(
      isPositionShiftLocked({} as Pick<PoliticalParty, "positionShiftCooldowns">, "economic", 100)
    ).toBe(false);
  });

  it("returns false when the axis entry is absent", () => {
    expect(
      isPositionShiftLocked(
        { positionShiftCooldowns: { social: { lockedUntilTurn: 999 } } },
        "economic",
        100
      )
    ).toBe(false);
  });

  it("returns true when lockedUntilTurn > currentTurn", () => {
    expect(
      isPositionShiftLocked(
        { positionShiftCooldowns: { economic: { lockedUntilTurn: 500 } } },
        "economic",
        100
      )
    ).toBe(true);
  });

  it("returns false when lockedUntilTurn == currentTurn (lock has expired)", () => {
    expect(
      isPositionShiftLocked(
        { positionShiftCooldowns: { economic: { lockedUntilTurn: 100 } } },
        "economic",
        100
      )
    ).toBe(false);
  });

  it("locks each axis independently", () => {
    const party = {
      positionShiftCooldowns: {
        economic: { lockedUntilTurn: 500 },
        // social absent → unlocked
      },
    };
    expect(isPositionShiftLocked(party, "economic", 100)).toBe(true);
    expect(isPositionShiftLocked(party, "social", 100)).toBe(false);
  });
});

describe("isProposalTypeLocked", () => {
  it("returns false when the cooldown map is absent", () => {
    expect(
      isProposalTypeLocked({} as Pick<PoliticalParty, "proposalCooldowns">, "rename", 100)
    ).toBe(false);
  });

  it("returns true when lockedUntilTurn > currentTurn", () => {
    expect(
      isProposalTypeLocked(
        { proposalCooldowns: { rename: { lockedUntilTurn: 500 } } },
        "rename",
        100
      )
    ).toBe(true);
  });

  it("locks the four types independently", () => {
    const party = { proposalCooldowns: { rename: { lockedUntilTurn: 500 } } };
    expect(isProposalTypeLocked(party, "rename", 100)).toBe(true);
    expect(isProposalTypeLocked(party, "merge", 100)).toBe(false);
    expect(isProposalTypeLocked(party, "electionMethod", 100)).toBe(false);
    expect(isProposalTypeLocked(party, "electionDuration", 100)).toBe(false);
    expect(isProposalTypeLocked(party, "removeOfficeHolder", 100)).toBe(false);
  });
});

describe("applyRemoveOfficeHolderEffect", () => {
  it("clears chairId when role=chair and target matches the seated chair", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "chair", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { _id: ObjectId; chairId: ObjectId };
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(filter.chairId).toBe(targetId);
    expect(setOp.chairId).toBeNull();
  });

  it("clears viceChairId when role=viceChair and target matches", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "viceChair", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { _id: ObjectId; viceChairId: ObjectId };
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(filter.viceChairId).toBe(targetId);
    expect(setOp.viceChairId).toBeNull();
  });

  it("clears treasurerId when role=treasurer and target matches (tickets #1100/#285)", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "treasurer", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { _id: ObjectId; treasurerId: ObjectId };
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(filter.treasurerId).toBe(targetId);
    expect(setOp.treasurerId).toBeNull();
  });

  it("pulls from committeeIds array when role=committeeMember", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "committeeMember", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { _id: ObjectId; committeeIds: ObjectId };
    const update = updates[0]!.update as { $pull: Record<string, unknown>; $set: object };
    expect(filter.committeeIds).toBe(targetId);
    expect(update.$pull.committeeIds).toBe(targetId);
  });

  it("filter includes the target so it's a no-op when target has been replaced", async () => {
    // The filter requires the chairId === targetCharacterId. If the
    // chair is now someone else, updateOne matches nothing and the
    // wrong person isn't cleared.
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "chair", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { chairId: ObjectId };
    // The filter pins the chair to the target — Mongo will not match
    // a party whose chairId is different.
    expect(filter.chairId.equals(targetId)).toBe(true);
  });

  it("pulls from campaignerIds array when role=campaigner", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "campaigner", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    const filter = updates[0]!.filter as { _id: ObjectId; campaignerIds: ObjectId };
    const update = updates[0]!.update as { $pull: Record<string, unknown>; $set: object };
    expect(filter.campaignerIds).toBe(targetId);
    expect(update.$pull.campaignerIds).toBe(targetId);
  });

  it("tells the removed holder once the seat is actually cleared", async () => {
    vi.mocked(notifyRemovedByCommittee).mockClear();
    const partyId = makePartyId();
    const proposalId = new ObjectId();
    const targetId = new ObjectId();
    const { db } = makeDbStub({});
    await applyRemoveOfficeHolderEffect(db, {
      _id: proposalId,
      type: "removeOfficeHolder",
      partyId,
      removeOfficeHolder: { role: "chair", targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    expect(notifyRemovedByCommittee).toHaveBeenCalledTimes(1);
    expect(notifyRemovedByCommittee).toHaveBeenCalledWith({
      partyId,
      proposalId,
      role: "chair",
      targetCharacterId: targetId,
    });
  });

  it("sends nothing when the seat had already changed hands", async () => {
    vi.mocked(notifyRemovedByCommittee).mockClear();
    const db = {
      collection: vi.fn().mockReturnValue({
        updateOne: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
      }),
    } as unknown as Db;
    await applyRemoveOfficeHolderEffect(db, {
      _id: new ObjectId(),
      type: "removeOfficeHolder",
      partyId: makePartyId(),
      removeOfficeHolder: { role: "treasurer", targetCharacterId: new ObjectId() },
    } as unknown as CommitteeProposal);
    expect(notifyRemovedByCommittee).not.toHaveBeenCalled();
  });

  it("throws when proposal is not a removeOfficeHolder", async () => {
    const { db } = makeDbStub({});
    await expect(
      applyRemoveOfficeHolderEffect(db, {
        type: "rename",
        partyId: makePartyId(),
      } as unknown as CommitteeProposal)
    ).rejects.toThrow(/Not a removeOfficeHolder/);
  });
});

describe("applyTransactionApprovalModeEffect", () => {
  it("writes transactionApprovalMode: 'single' when proposal mode = 'single'", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({});
    await applyTransactionApprovalModeEffect(db, {
      type: "transactionApprovalMode",
      partyId,
      transactionApprovalMode: { mode: "single" },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.transactionApprovalMode).toBe("single");
  });

  it("writes 'double' when proposal mode = 'double'", async () => {
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({});
    await applyTransactionApprovalModeEffect(db, {
      type: "transactionApprovalMode",
      partyId,
      transactionApprovalMode: { mode: "double" },
    } as unknown as CommitteeProposal);
    const setOp = (updates[0]!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.transactionApprovalMode).toBe("double");
  });

  it("throws when the proposal isn't a transactionApprovalMode", async () => {
    const { db } = makeDbStub({});
    await expect(
      applyTransactionApprovalModeEffect(db, {
        type: "rename",
        partyId: makePartyId(),
      } as unknown as CommitteeProposal)
    ).rejects.toThrow(/Not a transactionApprovalMode/);
  });
});

describe("applyElectionDurationEffect (retroactive in-flight extension)", () => {
  const T0 = new Date("2026-05-26T00:00:00.000Z");
  const turnHours = (n: number) => new Date(T0.getTime() + n * 60 * 60 * 1000);

  function makeOfficerRow(overrides: Partial<ElectionRow> = {}): ElectionRow {
    return {
      _id: new ObjectId(),
      partyId: "1",
      countryId: "US",
      startTurn: 100,
      endTurn: 196,
      startTime: T0,
      endTime: turnHours(96),
      durationTurns: 96,
      status: "voting",
      ...overrides,
    };
  }

  function makeCommitteeRow(overrides: Partial<ElectionRow> = {}): ElectionRow {
    return {
      _id: new ObjectId(),
      partyId: "1",
      countryId: "US",
      startTurn: 100,
      endTurn: 268,
      startTime: T0,
      endTime: turnHours(168),
      durationTurns: 168,
      status: "voting",
      ...overrides,
    };
  }

  it.each([96, 167, 168, 420])(
    "sets UK leadership-only duration %i without touching active ballots or committee settings",
    async (durationTurns) => {
      const partyId = makePartyId();
      const { db, updates, bulkOps } = makeDbStub({
        party: { _id: partyId, sequentialId: 1, countryId: "UK" },
        officerElections: [makeOfficerRow()],
        committeeElections: [makeCommitteeRow()],
      });
      await applyElectionDurationEffect(db, {
        type: "electionDuration",
        partyId,
        electionDuration: { durationTurns, leadershipOnly: true },
      } as unknown as CommitteeProposal);
      expect(updates).toEqual([
        expect.objectContaining({
          collection: "politicalParties",
          update: {
            $set: expect.objectContaining({ customUkLeadershipDurationTurns: durationTurns }),
          },
        }),
      ]);
      expect(bulkOps.nationalPartyElections).toHaveLength(0);
      expect(bulkOps.nationalCommitteeElections).toHaveLength(0);
    }
  );

  it("clears the UK short override when a later standard duration passes", async () => {
    mockGameTime(120, turnHours(20));
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "UK" },
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 168 },
    } as unknown as CommitteeProposal);
    expect(updates.find((item) => item.collection === "politicalParties")?.update).toEqual(
      expect.objectContaining({
        $set: expect.objectContaining({ customElectionDurationTurns: 168 }),
        $unset: { customUkLeadershipDurationTurns: "" },
      })
    );
  });

  it("writes customElectionDurationTurns on the party doc (existing behavior preserved)", async () => {
    mockGameTime(120, turnHours(20));
    const partyId = makePartyId();
    const { db, updates } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "US" },
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 420 },
    } as unknown as CommitteeProposal);
    const partyUpdate = updates.find((u) => u.collection === "politicalParties");
    const setOp = (partyUpdate!.update as { $set: Record<string, unknown> }).$set;
    expect(setOp.customElectionDurationTurns).toBe(420);
  });

  it("extends an in-flight officer election's endTurn and endTime", async () => {
    mockGameTime(120, turnHours(20));
    const partyId = makePartyId();
    const officer = makeOfficerRow();
    const { db, bulkOps } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "US" },
      officerElections: [officer],
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 420 },
    } as unknown as CommitteeProposal);
    expect(bulkOps.nationalPartyElections).toHaveLength(1);
    const setOp = (bulkOps.nationalPartyElections[0].update as { $set: Record<string, unknown> })
      .$set;
    // startTurn = 100, new duration = 420 → new endTurn = 520
    expect(setOp.endTurn).toBe(520);
    expect((setOp.endTime as Date).getTime()).toBe(turnHours(420).getTime());
    expect(setOp.durationTurns).toBe(420);
  });

  it("extends an in-flight committee election the same way", async () => {
    mockGameTime(120, turnHours(20));
    const partyId = makePartyId();
    const committee = makeCommitteeRow();
    const { db, bulkOps } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "US" },
      committeeElections: [committee],
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 420 },
    } as unknown as CommitteeProposal);
    expect(bulkOps.nationalCommitteeElections).toHaveLength(1);
    const setOp = (
      bulkOps.nationalCommitteeElections[0].update as {
        $set: Record<string, unknown>;
      }
    ).$set;
    expect(setOp.endTurn).toBe(520);
    expect(setOp.durationTurns).toBe(420);
  });

  it("skips a row when the shortened duration would close the election immediately (currentTurn >= new endTurn)", async () => {
    // Officer election started at turn 100, currentTurn = 250. Shrinking the
    // duration to 100 would set newEndTurn = 200, in the past — must skip.
    mockGameTime(250, turnHours(150));
    const partyId = makePartyId();
    const officer = makeOfficerRow({ startTurn: 100, endTurn: 196, durationTurns: 96 });
    const { db, bulkOps } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "US" },
      officerElections: [officer],
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 100 },
    } as unknown as CommitteeProposal);
    expect(bulkOps.nationalPartyElections).toHaveLength(0);
  });

  it("ignores completed and cancelled elections (find filter excludes them)", async () => {
    mockGameTime(120, turnHours(20));
    const partyId = makePartyId();
    const completed = makeOfficerRow({ status: "completed" });
    const cancelled = makeOfficerRow({ status: "cancelled" });
    const { db, bulkOps } = makeDbStub({
      party: { _id: partyId, sequentialId: 1, countryId: "US" },
      officerElections: [completed, cancelled],
    });
    await applyElectionDurationEffect(db, {
      type: "electionDuration",
      partyId,
      electionDuration: { durationTurns: 420 },
    } as unknown as CommitteeProposal);
    expect(bulkOps.nationalPartyElections).toHaveLength(0);
  });

  it("throws when the proposal isn't an electionDuration", async () => {
    const { db } = makeDbStub({});
    await expect(
      applyElectionDurationEffect(db, {
        type: "rename",
        partyId: makePartyId(),
      } as unknown as CommitteeProposal)
    ).rejects.toThrow(/Not an electionDuration/);
  });
});

describe("processMergeProposal (transfer semantics — seats + coalition)", () => {
  const proposingId = new ObjectId();
  const targetId = new ObjectId();
  const targetChairId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setup(opts: {
    govDoc?: Record<string, unknown> | null;
    orgRows?: Array<{
      _id?: string;
      countryId?: string;
      stateId: string;
      partyId?: string;
      organization: number;
      organizationUnits?: number;
      registration?: number;
    }>;
  }) {
    const db = createMockDb();
    const parties = db.collection("politicalParties") as unknown as MockCollection;
    db.collectionMocks.politicalParties = parties;

    if (opts.orgRows) {
      const statePartyOrg = db.collection("statePartyOrg") as unknown as MockCollection;
      db.collectionMocks.statePartyOrg = statePartyOrg;
      statePartyOrg.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue(opts.orgRows),
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        skip: vi.fn().mockReturnThis(),
        project: vi.fn().mockReturnThis(),
      });
    }
    parties.findOne.mockImplementation((filter: { _id: ObjectId }) => {
      if (filter._id?.equals?.(proposingId)) {
        return Promise.resolve({
          _id: proposingId,
          sequentialId: 1,
          countryId: "IE",
          treasury: 0,
          chairId: null,
          viceChairId: null,
        });
      }
      if (filter._id?.equals?.(targetId)) {
        return Promise.resolve({
          _id: targetId,
          sequentialId: 3,
          countryId: "IE",
          isDefunct: false,
          chairId: targetChairId,
          viceChairId: null,
        });
      }
      return Promise.resolve(null);
    });

    const gov = db.collection("governmentFormations") as unknown as MockCollection;
    db.collectionMocks.governmentFormations = gov;
    gov.findOne.mockResolvedValue(opts.govDoc ?? null);

    return db;
  }

  const proposal = {
    _id: new ObjectId(),
    type: "merge",
    partyId: proposingId,
    countryId: "IE",
    merge: { targetPartyId: targetId },
  } as unknown as CommitteeProposal;

  it("moves the absorbed party's live candidacies and campaigns to the target (ticket 1376)", async () => {
    const db = setup({ govDoc: null, orgRows: [{ stateId: "D", organization: 100 }] });
    const memberId = new ObjectId();
    const nppId = new ObjectId();
    const rows = (docs: unknown[]) => ({
      toArray: vi.fn().mockResolvedValue(docs),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    db.collection("characters");
    db.collectionMocks.characters!.find.mockImplementation((filter: { party?: string }) =>
      rows(filter.party === "1" ? [{ _id: memberId }] : [])
    );
    db.collection("npps");
    db.collectionMocks.npps!.find.mockImplementation((filter: { party?: string }) =>
      rows(
        filter.party === "1"
          ? [{ _id: nppId, homeState: "D", party: "1", favorability: 50, retiredAt: null }]
          : []
      )
    );

    await processMergeProposal(db as unknown as Db, proposal, 120);

    const candidacies = db.collection("electionCandidates").updateMany.mock.calls;
    expect(candidacies).toContainEqual([
      { party: "1", status: "active", characterId: { $in: [memberId, nppId] } },
      { $set: { party: "3" } },
    ]);
    const campaigns = db.collection("campaigns").updateMany.mock.calls[0];
    expect(campaigns?.[0]).toEqual({
      party: "1",
      candidateId: { $in: [memberId, nppId] },
      status: { $ne: "archived" },
    });
    expect((campaigns?.[1] as { $set: { party: string } }).$set.party).toBe("3");
  });

  it("re-points the absorbed party's elected officials to the target (country-scoped)", async () => {
    const db = setup({ govDoc: null });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const eo = db.collectionMocks.electedOfficials!.updateMany.mock.calls[0];
    expect(eo).toBeTruthy();
    expect(eo![0]).toEqual({ party: "1", countryId: "IE" });
    expect((eo![1] as { $set: { party: string } }).$set.party).toBe("3");
  });

  it("preserves absorbed members existing tenure and legacy missing join turns", async () => {
    const db = setup({ govDoc: null });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const call = db.collectionMocks.characters!.updateMany.mock.calls[0];
    expect(call).toBeTruthy();
    expect(call![0]).toEqual({ party: "1", countryId: "IE" });
    const pipeline = call![1] as Array<{ $set: Record<string, unknown> }>;
    expect(pipeline[0].$set.party).toBe("3");
    expect(pipeline[0].$set).not.toHaveProperty("partyJoinedTurn");
    expect(pipeline[0].$set).not.toHaveProperty("partyJoinedAt");
  });

  it("drops the founder marker from absorbed members (their party no longer exists)", async () => {
    const db = setup({ govDoc: null });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const call = db.collectionMocks.characters!.updateMany.mock.calls[0];
    const pipeline = call![1] as Array<Record<string, unknown>>;
    // A founder absorbed into the surviving party keeps no leadership tenure
    // exemption — not in the party that swallowed theirs (leadershipTenure.ts).
    expect(pipeline).toContainEqual({ $unset: "foundedPartyId" });
  });

  it("collapses the absorbed party out of its coalitions", async () => {
    const db = setup({ govDoc: null });
    const { absorbPartyIntoCoalitions } = await import("@/lib/coalitions/absorbParty");
    await processMergeProposal(db as unknown as Db, proposal, 120);

    expect(absorbPartyIntoCoalitions).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(absorbPartyIntoCoalitions).mock.calls[0]![1];
    expect(arg.countryId).toBe("IE");
    expect(arg.proposingParty.sequentialId).toBe(1);
    expect(arg.targetParty.sequentialId).toBe(3);
  });

  it("rebuilds the parliamentary seat snapshot when a government formation exists", async () => {
    const db = setup({ govDoc: { _id: "IE", governingPartyId: "2", coalitionPartyIds: null } });
    const { updateParliamentaryGovernmentSeats } =
      await import("@/lib/turn/parliamentaryGovernment");
    await processMergeProposal(db as unknown as Db, proposal, 120);

    expect(updateParliamentaryGovernmentSeats).toHaveBeenCalledWith(db, "IE");
  });

  it("skips the seat-snapshot rebuild when the country has no government formation", async () => {
    const db = setup({ govDoc: null });
    const { updateParliamentaryGovernmentSeats } =
      await import("@/lib/turn/parliamentaryGovernment");
    await processMergeProposal(db as unknown as Db, proposal, 120);

    expect(updateParliamentaryGovernmentSeats).not.toHaveBeenCalled();
  });

  it("re-points governing party / coalition references that named the absorbed party", async () => {
    const db = setup({
      govDoc: { _id: "IE", governingPartyId: "1", coalitionPartyIds: ["1", "6"] },
    });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    assertSetFields(db.collectionMocks.governmentFormations!.updateOne, {
      governingPartyId: "3",
      coalitionPartyIds: ["3", "6"],
    });
  });

  it("deletes the absorbed party's statePartyOrg rows (org remainder wiped)", async () => {
    const db = setup({
      govDoc: null,
      orgRows: [
        { stateId: "DUB", organization: 10, registration: 20 },
        { stateId: "COR", organization: 6, registration: 23 },
      ],
    });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const del = db.collectionMocks.statePartyOrg!.deleteMany.mock.calls[0];
    expect(del).toBeTruthy();
    expect(del![0]).toEqual({ partyId: "1", countryId: "IE" });
  });

  it("transfers half of the absorbed party's durable organization units", async () => {
    const db = setup({
      govDoc: null,
      orgRows: [
        {
          _id: "DUB_1",
          countryId: "IE",
          stateId: "DUB",
          partyId: "1",
          organization: 40,
          organizationUnits: 80,
        },
      ],
    });

    await processMergeProposal(db as unknown as Db, proposal, 120);

    expect(db.collectionMocks.statePartyOrg!.bulkWrite).toHaveBeenCalledWith(
      [
        {
          insertOne: {
            document: expect.objectContaining({
              _id: "DUB_3",
              organizationUnits: 40,
              lastOrganizationBuildTurn: 120,
            }),
          },
        },
      ],
      { ordered: false }
    );
  });

  it("releases the absorbed party's registration into each state's unregistered pool", async () => {
    const db = setup({
      govDoc: null,
      orgRows: [
        { stateId: "DUB", organization: 10, registration: 20 },
        { stateId: "COR", organization: 6, registration: 23 },
      ],
    });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    // One batched write for every released state.
    const bulk = db.collectionMocks.stateRegistrationPool!.bulkWrite.mock.calls;
    expect(bulk).toHaveLength(1);
    const ops = (
      bulk[0][0] as {
        updateOne: { filter: { _id: string }; update: { $inc: { unregistered: number } } };
      }[]
    ).map((op) => op.updateOne);
    const dub = ops.find((op) => op.filter._id === "IE_DUB");
    const cor = ops.find((op) => op.filter._id === "IE_COR");
    expect(dub!.update.$inc.unregistered).toBe(20);
    expect(cor!.update.$inc.unregistered).toBe(23);
  });

  it("does not release registration for rows with no registration value", async () => {
    const db = setup({
      govDoc: null,
      orgRows: [{ stateId: "DUB", organization: 10 }],
    });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    // No registration value → the reg pool collection is never touched.
    expect(db.collectionMocks.stateRegistrationPool).toBeUndefined();
  });
});

describe("processMergeProposal (NPP recruitment-cap enforcement)", () => {
  const proposingId = new ObjectId();
  const targetId = new ObjectId();

  function makeCursor(data: unknown[]) {
    return {
      toArray: vi.fn().mockResolvedValue(data),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    };
  }

  function setup(opts: {
    proposingActiveNpps: Array<Record<string, unknown>>;
    targetActiveNpps?: Array<Record<string, unknown>>;
    targetOrgRows?: Array<{ stateId: string; organization: number }>;
  }) {
    const db = createMockDb();

    const parties = db.collection("politicalParties") as unknown as MockCollection;
    db.collectionMocks.politicalParties = parties;
    parties.findOne.mockImplementation((filter: { _id: ObjectId }) => {
      if (filter._id?.equals?.(proposingId)) {
        return Promise.resolve({
          _id: proposingId,
          sequentialId: 1,
          countryId: "IE",
          treasury: 0,
          chairId: null,
          viceChairId: null,
        });
      }
      if (filter._id?.equals?.(targetId)) {
        return Promise.resolve({
          _id: targetId,
          sequentialId: 3,
          countryId: "IE",
          isDefunct: false,
          chairId: null,
          viceChairId: null,
        });
      }
      return Promise.resolve(null);
    });

    const npps = db.collection("npps") as unknown as MockCollection;
    db.collectionMocks.npps = npps;
    npps.find.mockImplementation((filter: { party?: string }) => {
      if (filter.party === "1") return makeCursor(opts.proposingActiveNpps);
      if (filter.party === "3") return makeCursor(opts.targetActiveNpps ?? []);
      return makeCursor([]);
    });

    const statePartyOrg = db.collection("statePartyOrg") as unknown as MockCollection;
    db.collectionMocks.statePartyOrg = statePartyOrg;
    statePartyOrg.find.mockImplementation((filter: { partyId?: string }) => {
      if (filter.partyId === "3") return makeCursor(opts.targetOrgRows ?? []);
      return makeCursor([]); // proposing org rows (step 4) — empty for these tests
    });

    const gov = db.collection("governmentFormations") as unknown as MockCollection;
    db.collectionMocks.governmentFormations = gov;
    gov.findOne.mockResolvedValue(null);

    return db;
  }

  const proposal = {
    _id: new ObjectId(),
    type: "merge",
    partyId: proposingId,
    countryId: "IE",
    merge: { targetPartyId: targetId },
  } as unknown as CommitteeProposal;

  it("retires incoming NPPs that exceed the surviving party's per-state cap", async () => {
    // DUB post-merge org 0 → 2 slots; target has none → 2 remaining. Three
    // incoming NPPs → the weakest (influence 5) is culled.
    const strong = {
      _id: new ObjectId(),
      homeState: "DUB",
      politicalInfluence: 30,
      favorability: 60,
    };
    const mid = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 20, favorability: 60 };
    const weak = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 5, favorability: 60 };

    const db = setup({ proposingActiveNpps: [strong, mid, weak] });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const del = db.collectionMocks.npps!.updateMany.mock.calls.find(
      (c) => (c[0] as { _id?: { $in?: ObjectId[] } })._id?.$in
    );
    expect(del).toBeTruthy();
    expect(del![1]).toMatchObject({ $set: { retiredAt: expect.any(Date), currentOffice: null } });
    const deletedIds = (del![0] as { _id: { $in: ObjectId[] } })._id.$in.map((i) => i.toString());
    expect(deletedIds).toEqual([weak._id.toString()]);

    // Candidacy / seat references for the culled NPP are cleaned up too.
    const candDel = db.collectionMocks.electionCandidates!.deleteMany.mock.calls[0];
    expect(candDel![0]).toEqual({
      $or: [{ nppId: { $in: [weak._id] } }, { characterId: { $in: [weak._id] } }],
    });
    expect(db.collectionMocks.campaigns!.updateMany).toHaveBeenCalledWith(
      { candidateId: { $in: [weak._id] }, status: { $ne: "archived" } },
      {
        $set: {
          status: "archived",
          archivedAt: expect.any(Date),
          archivedReason: "removed",
          updatedAt: expect.any(Date),
        },
      }
    );
  });

  it("re-points the survivors (kept + retired NPPs) to the target, excluding culls", async () => {
    const strong = {
      _id: new ObjectId(),
      homeState: "DUB",
      politicalInfluence: 30,
      favorability: 60,
    };
    const mid = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 20, favorability: 60 };
    const weak = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 5, favorability: 60 };

    const db = setup({ proposingActiveNpps: [strong, mid, weak] });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const repoint = db.collectionMocks.npps!.updateMany.mock.calls.find(
      (c) => (c[1] as { $set?: { party?: string } }).$set?.party === "3"
    );
    expect(repoint).toBeTruthy();
    const filter = repoint![0] as { party: string; countryId: string; _id: { $nin: ObjectId[] } };
    expect(filter.party).toBe("1");
    expect(filter.countryId).toBe("IE");
    expect(filter._id.$nin.map((i) => i.toString())).toEqual([weak._id.toString()]);
  });

  it("keeps every incoming NPP when all fit under the cap (no deletes)", async () => {
    const a = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 30, favorability: 60 };
    const b = { _id: new ObjectId(), homeState: "DUB", politicalInfluence: 20, favorability: 60 };

    const db = setup({ proposingActiveNpps: [a, b] });
    await processMergeProposal(db as unknown as Db, proposal, 120);

    const del = db.collectionMocks.npps!.updateMany.mock.calls.find(
      (c) => (c[0] as { _id?: { $in?: ObjectId[] } })._id?.$in
    );
    expect(del).toBeFalsy();
  });

  it("uses combined post-transfer membership and culls national overflow across regions", async () => {
    vi.mocked(getPartyNppCapacity).mockResolvedValue({
      activeMemberCount: 1,
      maxNpps: 5,
      ceiling: 25,
    });
    const own = Array.from({ length: 4 }, () => ({
      _id: new ObjectId(),
      homeState: "DUB",
      politicalInfluence: 1,
      favorability: 20,
    }));
    const strong = {
      _id: new ObjectId(),
      homeState: "COR",
      politicalInfluence: 90,
      favorability: 50,
    };
    const weak = {
      _id: new ObjectId(),
      homeState: "GAL",
      politicalInfluence: 30,
      favorability: 80,
    };
    const db = setup({ proposingActiveNpps: [weak, strong], targetActiveNpps: own });
    const capacity = vi.mocked(getPartyNppCapacity);
    capacity.mockClear();
    await processMergeProposal(db as unknown as Db, proposal, 120);
    expect(capacity).toHaveBeenCalledWith(db, "IE", "3", expect.any(Date));
    expect(db.collectionMocks.characters!.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      capacity.mock.invocationCallOrder[0]
    );
    expect(db.collectionMocks.npps!.updateMany.mock.calls.map((call) => call[0])).toContainEqual({
      _id: { $in: [weak._id] },
    });
    const moved = db.collectionMocks.electionCandidates!.updateMany.mock.calls[0][0] as {
      characterId: { $in: ObjectId[] };
    };
    expect(moved.characterId.$in).toContainEqual(strong._id);
    expect(moved.characterId.$in).not.toContainEqual(weak._id);
  });

  it("keeps the entire surviving roster above the national cap and removes incoming officeholders", async () => {
    vi.mocked(getPartyNppCapacity).mockResolvedValue({
      activeMemberCount: 1,
      maxNpps: 5,
      ceiling: 25,
    });
    const own = Array.from({ length: 6 }, () => ({
      _id: new ObjectId(),
      homeState: "DUB",
      politicalInfluence: 1,
      favorability: 20,
    }));
    const incoming = {
      _id: new ObjectId(),
      homeState: "COR",
      politicalInfluence: 100,
      favorability: 100,
    };
    const seat = {
      _id: new ObjectId(),
      nppId: incoming._id,
      officeType: "commons",
      countryId: "IE",
    };
    const db = setup({ proposingActiveNpps: [incoming], targetActiveNpps: own });
    db.collection("electedOfficials").find.mockReturnValue(makeCursor([seat]));
    await processMergeProposal(db as unknown as Db, proposal, 120);
    expect(db.collectionMocks.npps!.updateMany.mock.calls.map((call) => call[0])).toContainEqual({
      _id: { $in: [incoming._id] },
    });
    expect(db.collectionMocks.electedOfficials!.deleteMany).toHaveBeenCalledWith({
      _id: { $in: [seat._id] },
    });
  });

  it("combines regional and national overflow without reconsidering regional culls", async () => {
    vi.mocked(getPartyNppCapacity).mockResolvedValue({
      activeMemberCount: 1,
      maxNpps: 5,
      ceiling: 25,
    });
    const own = Array.from({ length: 4 }, () => ({ _id: new ObjectId(), homeState: "DUB" }));
    const incoming = (homeState: string, politicalInfluence: number) => ({
      _id: new ObjectId(),
      homeState,
      politicalInfluence,
      favorability: 50,
    });
    // DUB is already regionally over capacity; even the strongest incoming NPP
    // cannot replace existing NPPs there. Only one national slot remains.
    const blocked = incoming("DUB", 100);
    const retained = incoming("COR", 90);
    const nationalOverflow = incoming("GAL", 80);
    const db = setup({
      proposingActiveNpps: [blocked, nationalOverflow, retained],
      targetActiveNpps: own,
    });
    await processMergeProposal(db as unknown as Db, proposal, 120);
    const removed = [blocked._id, nationalOverflow._id];
    expect(db.collectionMocks.npps!.updateMany.mock.calls.map((call) => call[0])).toContainEqual({
      _id: { $in: removed },
    });
    expect(db.collectionMocks.npps!.updateMany).toHaveBeenCalledWith(
      { party: "1", countryId: "IE", _id: { $nin: removed } },
      { $set: { party: "3" } }
    );
  });

  it("retires all incoming active NPPs at zero national capacity but still transfers retired history", async () => {
    vi.mocked(getPartyNppCapacity).mockResolvedValue({
      activeMemberCount: 0,
      maxNpps: 0,
      ceiling: 25,
    });
    const incoming = {
      _id: new ObjectId(),
      homeState: "COR",
      politicalInfluence: 100,
      favorability: 100,
    };
    const db = setup({ proposingActiveNpps: [incoming] });
    await processMergeProposal(db as unknown as Db, proposal, 120);
    expect(db.collectionMocks.npps!.updateMany.mock.calls.map((call) => call[0])).toContainEqual({
      _id: { $in: [incoming._id] },
    });
    expect(db.collectionMocks.npps!.find).toHaveBeenCalledWith(
      { party: "1", countryId: "IE", retiredAt: null },
      { projection: { homeState: 1, politicalInfluence: 1, favorability: 1 } }
    );
    expect(db.collectionMocks.npps!.updateMany).toHaveBeenCalledWith(
      { party: "1", countryId: "IE", _id: { $nin: [incoming._id] } },
      { $set: { party: "3" } }
    );
  });
});

describe("applyCampaignerAppointmentEffect", () => {
  const PARTY_SEQ = 7;

  function makeAppointmentDb(opts: {
    party?: Record<string, unknown> | null;
    character?: Record<string, unknown> | null;
  }) {
    const updates: Array<{ filter: unknown; update: unknown }> = [];
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "politicalParties") {
        return {
          findOne: vi.fn().mockResolvedValue(opts.party ?? null),
          updateOne: vi.fn().mockImplementation((filter: unknown, update: unknown) => {
            updates.push({ filter, update });
            return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
          }),
        };
      }
      if (name === "characters") {
        return { findOne: vi.fn().mockResolvedValue(opts.character ?? null) };
      }
      return {};
    });
    return { db: { collection } as unknown as Db, updates };
  }

  const seatedParty = (campaignerIds: ObjectId[], partyId: ObjectId) => ({
    _id: partyId,
    sequentialId: PARTY_SEQ,
    countryId: "US",
    campaignerIds,
  });

  it("adds the confirmed nominee to campaignerIds", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeAppointmentDb({
      party: seatedParty([], partyId),
      character: { _id: targetId, party: String(PARTY_SEQ), countryId: "US" },
    });
    await applyCampaignerAppointmentEffect(db, {
      type: "campaignerAppointment",
      partyId,
      campaignerAppointment: { targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    expect(updates).toHaveLength(1);
    const update = updates[0]!.update as { $addToSet: Record<string, unknown> };
    expect(update.$addToSet.campaignerIds).toBe(targetId);
  });

  it("no-ops when the nominee left the party while the vote was open", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeAppointmentDb({
      party: seatedParty([], partyId),
      character: { _id: targetId, party: "99", countryId: "US" },
    });
    await applyCampaignerAppointmentEffect(db, {
      type: "campaignerAppointment",
      partyId,
      campaignerAppointment: { targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    expect(updates).toHaveLength(0);
  });

  it("no-ops when the roster filled up before the vote resolved", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeAppointmentDb({
      party: seatedParty([new ObjectId(), new ObjectId(), new ObjectId()], partyId),
      character: { _id: targetId, party: String(PARTY_SEQ), countryId: "US" },
    });
    await applyCampaignerAppointmentEffect(db, {
      type: "campaignerAppointment",
      partyId,
      campaignerAppointment: { targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    expect(updates).toHaveLength(0);
  });

  it("no-ops when the nominee is already seated", async () => {
    const partyId = makePartyId();
    const targetId = new ObjectId();
    const { db, updates } = makeAppointmentDb({
      party: seatedParty([targetId], partyId),
      character: { _id: targetId, party: String(PARTY_SEQ), countryId: "US" },
    });
    await applyCampaignerAppointmentEffect(db, {
      type: "campaignerAppointment",
      partyId,
      campaignerAppointment: { targetCharacterId: targetId },
    } as unknown as CommitteeProposal);
    expect(updates).toHaveLength(0);
  });

  it("throws when the proposal isn't a campaignerAppointment", async () => {
    const { db } = makeAppointmentDb({});
    await expect(
      applyCampaignerAppointmentEffect(db, {
        type: "rename",
        partyId: makePartyId(),
      } as unknown as CommitteeProposal)
    ).rejects.toThrow(/Not a campaignerAppointment/);
  });
});

describe("setProposalCooldown — campaignerAppointment", () => {
  it("sets no cooldown so the chair can re-nominate immediately", async () => {
    const { db, updates } = makeDbStub({});
    await setProposalCooldown(
      db,
      { type: "campaignerAppointment", partyId: makePartyId() } as unknown as CommitteeProposal,
      50
    );
    expect(updates).toHaveLength(0);
  });
});

/**
 * Vote-stuffing regression: castVote used to $pull then $push in two writes,
 * so N concurrent votes from one voter appended N entries — and resolution
 * counts raw array entries, so one committee member could hit the 60%
 * threshold alone. The write must instead keep exactly one entry per voter
 * under any interleaving: a conditional push (voter absent) that falls back
 * to an arrayFilters replace (voter present).
 */
describe("castVote — one entry per voter", () => {
  const PROPOSAL_ID = new ObjectId();
  const VOTER = new ObjectId();

  function voterSetParty(partyId: ObjectId) {
    return {
      _id: partyId,
      sequentialId: 5,
      countryId: "US",
      committeeIds: [
        new ObjectId(),
        new ObjectId(),
        new ObjectId(),
        new ObjectId(),
        new ObjectId(),
        VOTER,
      ],
      chairId: new ObjectId(),
      viceChairId: new ObjectId(),
      treasurerId: new ObjectId(),
    };
  }

  function makeVoteDb(opts: { pushMatched?: number; proposal?: Record<string, unknown> }) {
    const proposalUpdates: Array<{
      filter: Record<string, unknown>;
      update: Record<string, unknown>;
      options?: Record<string, unknown>;
    }> = [];
    let proposalUpdateCall = 0;
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "committeeProposals") {
        return {
          updateOne: vi
            .fn()
            .mockImplementation(
              (
                filter: Record<string, unknown>,
                update: Record<string, unknown>,
                options?: Record<string, unknown>
              ) => {
                proposalUpdates.push({ filter, update, options });
                proposalUpdateCall += 1;
                const matched = proposalUpdateCall === 1 ? (opts.pushMatched ?? 1) : 1;
                return Promise.resolve({ matchedCount: matched, modifiedCount: matched });
              }
            ),
          findOne: vi.fn().mockResolvedValue(opts.proposal ?? null),
        };
      }
      if (name === "politicalParties") {
        return { findOne: vi.fn().mockResolvedValue(voterSetParty(makePartyId())) };
      }
      return {};
    });
    return { db: { collection } as unknown as Db, proposalUpdates };
  }

  const openProposal = (votes: unknown[] = []) => ({
    _id: PROPOSAL_ID,
    type: "rename",
    status: "open",
    partyId: makePartyId(),
    proposingVotes: votes,
    rename: { newName: "Renamed Party", newAbbreviation: "RNP" },
  });

  it("pushes conditionally — never appends when the voter is already present", async () => {
    const { db, proposalUpdates } = makeVoteDb({
      pushMatched: 1,
      proposal: openProposal([{ voterId: VOTER, vote: "yes", votedAt: new Date() }]),
    });
    await castVote(db, PROPOSAL_ID, VOTER, "yes", "proposing", 100);

    expect(proposalUpdates).toHaveLength(1);
    const { filter, update } = proposalUpdates[0]!;
    expect(filter.status).toBe("open");
    expect(filter["proposingVotes.voterId"]).toEqual({ $ne: VOTER });
    expect(update.$push).toBeDefined();
    // The old implementation's $pull-then-$push pair must be gone.
    expect(update.$pull).toBeUndefined();
  });

  it("replaces the existing entry in place when the push misses", async () => {
    const { db, proposalUpdates } = makeVoteDb({
      pushMatched: 0,
      proposal: openProposal([{ voterId: VOTER, vote: "yes", votedAt: new Date() }]),
    });
    await castVote(db, PROPOSAL_ID, VOTER, "no", "proposing", 100);

    expect(proposalUpdates).toHaveLength(2);
    const { filter, update, options } = proposalUpdates[1]!;
    expect(filter["proposingVotes.voterId"]).toBe(VOTER);
    const set = update.$set as Record<string, unknown>;
    expect(set["proposingVotes.$[elem].vote"]).toBe("no");
    expect(options?.arrayFilters).toEqual([{ "elem.voterId": VOTER }]);
    expect(update.$push).toBeUndefined();
  });
});

/**
 * Double-resolution regression: attemptResolution computed the outcome on a
 * read of the open doc, then applied effects — two concurrent deciding votes
 * both passed that check and both ran the effects (a merge's treasury $inc
 * ran twice, minting money). Resolution must be claimed atomically before
 * any effect or status write.
 */
/**
 * Double-resolution regression: attemptResolution computed the outcome on a
 * read of the open doc, then applied effects — two concurrent deciding votes
 * both passed that check and both ran the effects (a merge's treasury $inc
 * ran twice, minting money). Resolution must be claimed atomically before
 * any effect or status write.
 */
describe("attemptResolution — atomic resolution claim", () => {
  function passingRenameProposal(partyId: ObjectId, voters: ObjectId[]) {
    const yesVotes = voters.slice(0, 6).map((voterId) => ({
      voterId,
      vote: "yes",
      votedAt: new Date(),
    }));
    return {
      _id: new ObjectId(),
      type: "rename",
      status: "open",
      partyId,
      proposingVotes: yesVotes,
      rename: { newName: "Renamed Party", newAbbreviation: "RNP" },
    } as unknown as CommitteeProposal;
  }

  function nineVoterParty(partyId: ObjectId) {
    return {
      _id: partyId,
      sequentialId: 5,
      countryId: "US",
      committeeIds: Array.from({ length: 6 }, () => new ObjectId()),
      chairId: new ObjectId(),
      viceChairId: new ObjectId(),
      treasurerId: new ObjectId(),
    };
  }

  /**
   * proposalFirstMatched controls the FIRST committeeProposals.updateOne
   * result — the resolution claim. Later calls (markResolved) always match.
   */
  function makeResolutionDb(
    party: ReturnType<typeof nineVoterParty>,
    opts: { proposalFirstMatched: number }
  ) {
    const calls: Array<{ collection: string; kind: string; filter: Record<string, unknown> }> = [];
    let proposalUpdateCall = 0;
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "committeeProposals") {
        return {
          findOne: vi.fn().mockResolvedValue(null),
          updateOne: vi.fn().mockImplementation((filter: Record<string, unknown>) => {
            proposalUpdateCall += 1;
            const kind = proposalUpdateCall === 1 ? "claim" : "status";
            calls.push({ collection: name, kind, filter });
            const matched = proposalUpdateCall === 1 ? opts.proposalFirstMatched : 1;
            return Promise.resolve({ matchedCount: matched, modifiedCount: matched });
          }),
        };
      }
      if (name === "politicalParties") {
        return {
          findOne: vi.fn().mockResolvedValue(party),
          updateOne: vi.fn().mockImplementation((filter: Record<string, unknown>) => {
            calls.push({ collection: name, kind: "effect", filter });
            return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
          }),
        };
      }
      return {};
    });
    return { db: { collection } as unknown as Db, calls };
  }

  it("claims the open proposal before applying any effect", async () => {
    const partyId = makePartyId();
    const party = nineVoterParty(partyId);
    const proposal = passingRenameProposal(partyId, party.committeeIds);
    const { db, calls } = makeResolutionDb(party, { proposalFirstMatched: 1 });

    await attemptResolution(db, proposal, 100);

    const claimCall = calls.find((c) => c.kind === "claim");
    expect(claimCall).toBeDefined();
    expect(claimCall!.filter.status).toBe("open");
    expect(claimCall!.filter.resolutionInProgressAt).toEqual({ $exists: false });
    const firstEffect = calls.findIndex((c) => c.kind === "effect");
    expect(firstEffect).toBeGreaterThanOrEqual(0);
    expect(firstEffect).toBeGreaterThan(calls.indexOf(claimCall!));
    expect(calls.some((c) => c.kind === "status")).toBe(true);
  });

  it("applies nothing when the claim is already taken", async () => {
    const partyId = makePartyId();
    const party = nineVoterParty(partyId);
    const proposal = passingRenameProposal(partyId, party.committeeIds);
    const { db, calls } = makeResolutionDb(party, { proposalFirstMatched: 0 });

    await attemptResolution(db, proposal, 100);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.collection).toBe("committeeProposals");
    expect(calls[0]!.filter.resolutionInProgressAt).toEqual({ $exists: false });
  });
});

describe("removal votes stay open at least 24 hours", () => {
  const HOUR = 60 * 60 * 1000;
  const CREATED = new Date("2026-01-10T03:09:52.000Z");

  function partyWithTreasurer(partyId: ObjectId, treasurerId: ObjectId) {
    return {
      _id: partyId,
      sequentialId: 1,
      countryId: "US",
      committeeIds: Array.from({ length: 6 }, () => new ObjectId()),
      chairId: new ObjectId(),
      viceChairId: new ObjectId(),
      treasurerId,
    };
  }

  /** The eight voters left once the treasurer (the target) is excluded. */
  function votersOf(party: ReturnType<typeof partyWithTreasurer>): ObjectId[] {
    return [...party.committeeIds, party.chairId, party.viceChairId];
  }

  /** Eight voters once the target is excluded, so five yes votes pass. */
  function removalProposal(
    party: ReturnType<typeof partyWithTreasurer>,
    targetId: ObjectId,
    votes: { yes: number; no?: number },
    extra: Record<string, unknown> = {}
  ) {
    const voters = votersOf(party);
    const yes = voters.slice(0, votes.yes);
    const no = voters.slice(votes.yes, votes.yes + (votes.no ?? 0));
    const ballot = (voterId: ObjectId, vote: "yes" | "no") => ({ voterId, vote, votedAt: CREATED });
    return {
      _id: new ObjectId(),
      type: "removeOfficeHolder",
      status: "open",
      partyId: party._id,
      createdAt: CREATED,
      createdAtTurn: 171,
      expiresAtTurn: 195,
      proposingVotes: [...yes.map((id) => ballot(id, "yes")), ...no.map((id) => ballot(id, "no"))],
      removeOfficeHolder: { role: "treasurer", targetCharacterId: targetId },
      ...extra,
    } as unknown as CommitteeProposal;
  }

  function makeDb(party: Record<string, unknown>, open: CommitteeProposal[] = []) {
    const proposalUpdates: Array<{ filter: Record<string, unknown>; update: unknown }> = [];
    const partyUpdates: Array<{ filter: Record<string, unknown>; update: unknown }> = [];
    const findFilters: Array<Record<string, unknown>> = [];
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "committeeProposals") {
        return {
          find: vi.fn().mockImplementation((filter: Record<string, unknown>) => {
            findFilters.push(filter);
            return { toArray: () => Promise.resolve(open) };
          }),
          findOne: vi.fn().mockResolvedValue(null),
          updateOne: vi.fn().mockImplementation((filter: Record<string, unknown>, update) => {
            proposalUpdates.push({ filter, update });
            return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
          }),
        };
      }
      if (name === "politicalParties") {
        return {
          findOne: vi.fn().mockResolvedValue(party),
          updateOne: vi.fn().mockImplementation((filter: Record<string, unknown>, update) => {
            partyUpdates.push({ filter, update });
            return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
          }),
        };
      }
      return {};
    });
    return { db: { collection } as unknown as Db, proposalUpdates, partyUpdates, findFilters };
  }

  const statusWrites = (updates: Array<{ update: unknown }>) =>
    updates
      .map((u) => (u.update as { $set?: { status?: string } }).$set?.status)
      .filter((status): status is string => typeof status === "string");

  it("does not pass at the threshold before 24 hours, on a vote", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates, partyUpdates } = makeDb(party);
    const proposal = removalProposal(party, target, { yes: 5 });

    await attemptResolution(db, proposal, 172, { now: new Date(CREATED.getTime() + HOUR) });

    expect(proposalUpdates).toHaveLength(0);
    expect(partyUpdates).toHaveLength(0);
  });

  it("does not pass at expiry when the expiry turn comes before 24 hours", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates, partyUpdates } = makeDb(party);
    const proposal = removalProposal(party, target, { yes: 5 });

    await attemptResolution(db, proposal, 195, {
      expired: true,
      now: new Date(CREATED.getTime() + 24 * HOUR - 60_000),
    });

    expect(proposalUpdates).toHaveLength(0);
    expect(partyUpdates).toHaveLength(0);
  });

  it("passes at the threshold once 24 hours have passed and removes the holder", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates, partyUpdates } = makeDb(party);
    const proposal = removalProposal(party, target, { yes: 5 });

    await attemptResolution(db, proposal, 196, { now: new Date(CREATED.getTime() + 24 * HOUR) });

    expect(statusWrites(proposalUpdates)).toEqual(["passed"]);
    expect(partyUpdates[0]!.filter.treasurerId).toBe(target);
  });

  it("still rejects at expiry when the votes fall short, as before", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates, partyUpdates } = makeDb(party);
    const proposal = removalProposal(party, target, { yes: 4 });

    await attemptResolution(db, proposal, 196, {
      expired: true,
      now: new Date(CREATED.getTime() + 25 * HOUR),
    });

    expect(statusWrites(proposalUpdates)).toEqual(["rejected"]);
    expect(partyUpdates).toHaveLength(0);
  });

  it("rejects at once inside the window when yes can no longer reach the threshold", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates, partyUpdates } = makeDb(party);
    const proposal = removalProposal(party, target, { yes: 1, no: 4 });

    await attemptResolution(db, proposal, 172, { now: new Date(CREATED.getTime() + HOUR) });

    expect(statusWrites(proposalUpdates)).toEqual(["rejected"]);
    expect(partyUpdates).toHaveLength(0);
  });

  const ALL_TYPES = [
    ["electionMethod", { electionMethod: { method: "committee" } }],
    ["electionDuration", { electionDuration: { durationTurns: 200 } }],
    ["transactionApprovalMode", { transactionApprovalMode: { mode: "single" } }],
    ["positionShift", { positionShift: { axis: "economic", direction: 1 } }],
    ["rename", { rename: { newName: "Renamed", newAbbreviation: "RNM" } }],
    ["merge", { merge: { targetPartyId: new ObjectId() }, targetVotes: [] }],
    ["campaignerAppointment", { campaignerAppointment: { targetCharacterId: new ObjectId() } }],
  ] as const;

  function yesProposal(
    party: ReturnType<typeof partyWithTreasurer>,
    type: string,
    fields: Record<string, unknown>
  ) {
    const voters = [...party.committeeIds, party.chairId, party.viceChairId, party.treasurerId];
    return {
      _id: new ObjectId(),
      type,
      status: "open",
      partyId: party._id,
      createdAt: CREATED,
      proposingVotes: voters
        .slice(0, 7)
        .map((voterId) => ({ voterId, vote: "yes", votedAt: CREATED })),
      ...fields,
    } as unknown as CommitteeProposal;
  }

  it.each(ALL_TYPES)("holds a %s proposal open inside 24 hours", async (type, fields) => {
    const party = partyWithTreasurer(makePartyId(), new ObjectId());
    const { db, proposalUpdates, partyUpdates } = makeDb(party);

    await attemptResolution(db, yesProposal(party, type, fields), 172, {
      now: new Date(CREATED.getTime() + 23 * HOUR),
    });

    expect(proposalUpdates).toHaveLength(0);
    expect(partyUpdates).toHaveLength(0);
  });

  it.each(
    ALL_TYPES.filter(([type]) =>
      ["electionMethod", "transactionApprovalMode", "positionShift", "rename"].includes(type)
    )
  )("passes a %s proposal once 24 hours have passed", async (type, fields) => {
    const party = partyWithTreasurer(makePartyId(), new ObjectId());
    const { db, proposalUpdates } = makeDb(party);

    await attemptResolution(db, yesProposal(party, type, fields), 196, {
      now: new Date(CREATED.getTime() + 24 * HOUR),
    });

    expect(statusWrites(proposalUpdates)).toEqual(["passed"]);
  });

  it("the turn sweep picks up removal votes whose window has ended and passes them", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const proposal = removalProposal(party, target, { yes: 5 });
    const { db, proposalUpdates, findFilters } = makeDb(party, [proposal]);
    const now = new Date(CREATED.getTime() + 24 * HOUR + 5 * 60_000);

    await expireOpenProposals(db, 180, now);

    const filter = findFilters[0] as { status: string; $or: Array<Record<string, unknown>> };
    expect(filter.status).toBe("open");
    expect(filter.$or).toContainEqual({ expiresAtTurn: { $lte: 180 } });
    expect(filter.$or).toContainEqual({
      createdAt: { $lte: new Date(now.getTime() - 24 * HOUR) },
    });
    // Not expired yet (turn 180 < 195), so it passes on the threshold, not on abstentions.
    expect(statusWrites(proposalUpdates)).toEqual(["passed"]);
  });

  it("counts the window from the proposal's createdAt, so a reopened vote keeps its clock", async () => {
    const partyId = makePartyId();
    const target = new ObjectId();
    const party = partyWithTreasurer(partyId, target);
    const { db, proposalUpdates } = makeDb(party);
    // Reopened long after it was resolved: updatedAt is recent, createdAt is not.
    const proposal = removalProposal(
      party,
      target,
      { yes: 5 },
      {
        updatedAt: new Date(CREATED.getTime() + 20 * HOUR),
      }
    );

    await attemptResolution(db, proposal, 190, {
      now: new Date(CREATED.getTime() + 23 * HOUR + 59 * 60_000),
    });
    expect(proposalUpdates).toHaveLength(0);

    await attemptResolution(db, proposal, 191, { now: new Date(CREATED.getTime() + 24 * HOUR) });
    expect(statusWrites(proposalUpdates)).toEqual(["passed"]);
  });
});

describe("withdrawVote", () => {
  it("pulls only the caller's vote from an open proposal that is not being resolved", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    const db = { collection: vi.fn().mockReturnValue({ updateOne }) } as unknown as Db;
    const proposalId = new ObjectId();
    const voterId = new ObjectId();

    await expect(withdrawVote(db, proposalId, voterId, "proposing")).resolves.toBe(true);

    const [filter, update] = updateOne.mock.calls[0]!;
    expect(filter).toMatchObject({
      _id: proposalId,
      status: "open",
      resolutionInProgressAt: { $exists: false },
      "proposingVotes.voterId": voterId,
    });
    expect(update.$pull).toEqual({ proposingVotes: { voterId } });
  });

  it("reports false when there was no vote to withdraw", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });
    const db = { collection: vi.fn().mockReturnValue({ updateOne }) } as unknown as Db;

    await expect(withdrawVote(db, new ObjectId(), new ObjectId(), "target")).resolves.toBe(false);
    expect(updateOne.mock.calls[0]![0]).toHaveProperty("targetVotes.voterId");
  });
});

describe("only voters still eligible at resolution count", () => {
  const HOUR = 60 * 60 * 1000;
  const CREATED = new Date("2026-01-10T03:00:00.000Z");
  const AFTER_WINDOW = new Date(CREATED.getTime() + 25 * HOUR);

  function nineSeatParty(partyId: ObjectId) {
    return {
      _id: partyId,
      sequentialId: 1,
      countryId: "US",
      committeeIds: Array.from({ length: 6 }, () => new ObjectId()),
      chairId: new ObjectId(),
      viceChairId: new ObjectId(),
      treasurerId: new ObjectId(),
    };
  }

  function dbFor(party: Record<string, unknown>) {
    const statuses: string[] = [];
    const collection = vi.fn().mockImplementation((name: string) => {
      if (name === "committeeProposals") {
        return {
          findOne: vi.fn().mockResolvedValue(null),
          updateOne: vi.fn().mockImplementation((_filter: unknown, update) => {
            const status = (update as { $set?: { status?: string } }).$set?.status;
            if (status) statuses.push(status);
            return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
          }),
        };
      }
      return {
        findOne: vi.fn().mockResolvedValue(party),
        updateOne: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
      };
    });
    return { db: { collection } as unknown as Db, statuses };
  }

  function methodProposal(partyId: ObjectId, yesVoters: ObjectId[]) {
    return {
      _id: new ObjectId(),
      type: "electionMethod",
      status: "open",
      partyId,
      createdAt: CREATED,
      proposingVotes: yesVoters.map((voterId) => ({ voterId, vote: "yes", votedAt: CREATED })),
      electionMethod: { method: "committee" },
    } as unknown as CommitteeProposal;
  }

  it("drops the vote of a member who left the committee before resolution", async () => {
    const partyId = makePartyId();
    const party = nineSeatParty(partyId);
    const departed = new ObjectId();
    // Five current members plus one who has left: 5 of 9 is short of the 6 needed.
    const proposal = methodProposal(partyId, [...party.committeeIds.slice(0, 5), departed]);
    const { db, statuses } = dbFor(party);

    await attemptResolution(db, proposal, 200, { now: AFTER_WINDOW });

    expect(statuses).toEqual([]);
  });

  it("counts the same six votes once all six voters are still seated", async () => {
    const partyId = makePartyId();
    const party = nineSeatParty(partyId);
    const proposal = methodProposal(partyId, party.committeeIds.slice(0, 6));
    const { db, statuses } = dbFor(party);

    await attemptResolution(db, proposal, 200, { now: AFTER_WINDOW });

    expect(statuses).toEqual(["passed"]);
  });

  it("at expiry a departed member's yes does not save the proposal", async () => {
    const partyId = makePartyId();
    const party = nineSeatParty(partyId);
    const proposal = methodProposal(partyId, [...party.committeeIds.slice(0, 5), new ObjectId()]);
    const { db, statuses } = dbFor(party);

    await attemptResolution(db, proposal, 200, { expired: true, now: AFTER_WINDOW });

    expect(statuses).toEqual(["rejected"]);
  });
});
