import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/unions/unionProsecutionBar", () => ({
  isUnionProsecutionBarred: vi.fn().mockResolvedValue(false),
  UNION_PROSECUTION_MESSAGE: "You are barred from union actions by prosecution.",
}));
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Union } from "@/lib/db/types/union";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { resignUnionLeadership } from "./resignUnionLeadership";

vi.mock("@/lib/db/runWithOptionalTransaction", () => ({
  runWithOptionalTransaction: vi
    .fn()
    .mockImplementation(async (_withSession: unknown, withoutSession: () => Promise<void>) => {
      return withoutSession();
    }),
}));

function makeCharacter(overrides: Partial<Character> = {}): Character {
  return { _id: new ObjectId(), name: "TestChar", ...overrides } as unknown as Character;
}

function makeUnion(ownerId: ObjectId | null, overrides: Partial<Union> = {}): Union {
  return {
    _id: new ObjectId(),
    countryId: "US",
    sectorType: "manufacturing",
    name: "United Steelworkers",
    ownerId,
    treasury: 5000,
    membershipPressure: 40,
    lastCalledStrikeTurn: null,
    demandedWageLevel: null,
    ...overrides,
  } as unknown as Union;
}

describe("resignUnionLeadership", () => {
  it("rejects a character who does not lead this union", async () => {
    const character = makeCharacter();
    const union = makeUnion(new ObjectId());
    const db = {
      collection: () => ({ findOne: vi.fn().mockResolvedValue(union) }),
    } as unknown as Db;

    const result = await resignUnionLeadership(db, character, union._id.toString());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it("rejects an unowned union", async () => {
    const character = makeCharacter();
    const union = makeUnion(null);
    const db = {
      collection: () => ({ findOne: vi.fn().mockResolvedValue(union) }),
    } as unknown as Db;

    const result = await resignUnionLeadership(db, character, union._id.toString());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
  });

  it("clears ownerId and unionLeaderOf, leaves treasury/membershipPressure untouched", async () => {
    const character = makeCharacter({ unionLeaderOf: new ObjectId() });
    const union = makeUnion(character._id, { treasury: 5000, membershipPressure: 40 });
    const unionUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    const charUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    const votesDelete = vi.fn().mockResolvedValue({ deletedCount: 0 });
    const db = {
      collection: (name: string) => {
        if (name === "unions")
          return {
            findOne: vi
              .fn()
              .mockResolvedValueOnce(union)
              .mockResolvedValue({ ...union, ownerId: null }),
            updateOne: unionUpdateOne,
          };
        if (name === "characters") return { updateOne: charUpdateOne };
        if (name === "federalBudget")
          return { findOne: vi.fn().mockResolvedValue({ unionsBanned: false }) };
        if (name === "unionLeaderVotes") return { deleteMany: votesDelete };
        throw new Error(`unexpected collection ${name}`);
      },
    } as unknown as Db;

    const result = await resignUnionLeadership(db, character, union._id.toString());
    expect(result.ok).toBe(true);

    const [unionFilter, unionUpdate] = unionUpdateOne.mock.calls[0];
    expect(unionFilter).toEqual({ _id: union._id, ownerId: character._id });
    expect(unionUpdate.$set.ownerId).toBeNull();
    expect(unionUpdate.$set).not.toHaveProperty("treasury");
    expect(unionUpdate.$set).not.toHaveProperty("membershipPressure");

    const [charFilter, charUpdate] = charUpdateOne.mock.calls[0];
    expect(charFilter).toEqual({ _id: character._id, unionLeaderOf: union._id });
    expect(charUpdate.$set.unionLeaderOf).toBeNull();
    expect(votesDelete).toHaveBeenCalled();
  });
  it("does not clean up if the owner changed before the claim", async () => {
    const character = makeCharacter();
    const union = makeUnion(character._id);
    const updateOne = vi.fn().mockResolvedValue({ modifiedCount: 0 });
    const cleanup = vi.fn();
    const db = {
      collection: (name: string) => {
        if (name === "unions") return { findOne: async () => union, updateOne };
        if (name === "federalBudget") return { findOne: async () => ({}) };
        return { updateOne: cleanup, deleteMany: cleanup };
      },
    } as unknown as Db;
    await expect(resignUnionLeadership(db, character, String(union._id))).resolves.toMatchObject({
      ok: false,
      status: 409,
    });
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("resumes a committed standalone resignation after cleanup fails", async () => {
    const character = makeCharacter();
    const union = makeUnion(character._id);
    const db = createInMemoryDb();
    db.seed("unions", [union as unknown as Record<string, unknown>]);
    db.seed("characters", [{ ...character, unionLeaderOf: union._id }]);
    const oldVote = new ObjectId();
    const newVote = new ObjectId();
    db.seed("unionLeaderVotes", [{ _id: oldVote, unionId: union._id, updatedAt: new Date(0) }]);
    const cleanup = vi.spyOn(db.collection("characters"), "updateOne");
    cleanup.mockRejectedValueOnce(new Error("cleanup failed"));
    const resign = () => resignUnionLeadership(db as unknown as Db, character, String(union._id));
    await expect(resign()).rejects.toThrow("cleanup failed");
    expect(db.collection("unions").docs[0].ownerId).toBeNull();
    expect(db.collection("unions").docs[0].pendingResignations).toHaveLength(1);
    await db.collection("unionLeaderVotes").insertOne({
      _id: newVote,
      unionId: union._id,
      updatedAt: new Date(Date.now() + 1000),
    });
    await expect(resign()).resolves.toEqual({ ok: true, status: 200 });
    expect(db.collection("characters").docs[0].unionLeaderOf).toBeNull();
    expect(db.collection("unionLeaderVotes").docs.map((row) => row._id)).toEqual([newVote]);
    expect(db.collection("unions").docs[0].pendingResignations).toEqual([]);
  });
});
