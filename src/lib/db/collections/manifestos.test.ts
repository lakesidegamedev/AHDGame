import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import {
  validateManifestoPledges,
  upsertManifestoDraft,
  lockManifesto,
  getManifestosForElections,
  saveLockedManifesto,
} from "./manifestos";
import type { Pledge } from "@/lib/db/types/manifesto";

const VALID = new Set(["a", "b", "c", "d"]);
const p = (id: string): Pledge => ({ catalogEntryId: id });

describe("validateManifestoPledges", () => {
  it("accepts exactly 3 distinct valid pledges", () => {
    expect(validateManifestoPledges([p("a"), p("b"), p("c")], VALID).ok).toBe(true);
  });
  it("rejects the wrong count", () => {
    expect(validateManifestoPledges([p("a"), p("b")], VALID).ok).toBe(false);
    expect(validateManifestoPledges([p("a"), p("b"), p("c"), p("d")], VALID).ok).toBe(false);
  });
  it("rejects an unknown pledge", () => {
    const r = validateManifestoPledges([p("a"), p("b"), p("z")], VALID);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("z");
  });
  it("rejects duplicates", () => {
    const r = validateManifestoPledges([p("a"), p("a"), p("b")], VALID);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("duplicate");
  });
});

describe("upsertManifestoDraft", () => {
  const base = {
    countryId: "UK" as const,
    electionId: new ObjectId(),
    party: "1",
    pledges: [p("a"), p("b"), p("c")],
    authorCharacterId: new ObjectId(),
    now: new Date("2026-01-01"),
  };

  it("writes a draft when none is locked", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    const findOne = vi.fn().mockResolvedValue(null);
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne }) };
    const ok = await upsertManifestoDraft(db as never, base);
    expect(ok).toBe(true);
    expect(db.collection).toHaveBeenCalledWith("manifestos");
    expect(updateOne).toHaveBeenCalledWith(
      { countryId: "UK", electionId: base.electionId, party: "1", lockedAt: null },
      expect.objectContaining({ $set: expect.any(Object), $setOnInsert: expect.any(Object) }),
      { upsert: true }
    );
  });

  it("refuses to edit a locked manifesto", async () => {
    const updateOne = vi
      .fn()
      .mockRejectedValueOnce({ code: 11000 })
      .mockResolvedValueOnce({ matchedCount: 0 });
    const db = { collection: vi.fn().mockReturnValue({ updateOne }) };
    await expect(upsertManifestoDraft(db as never, base)).resolves.toBe(false);
    expect(updateOne.mock.calls[1][0]).toMatchObject({ lockedAt: null });
    expect(updateOne.mock.calls[1]).toHaveLength(2);
  });

  it("atomically writes just the submitted valid revision as locked", async () => {
    const updateOne = vi.fn().mockResolvedValue({ upsertedCount: 1 });
    const db = { collection: vi.fn().mockReturnValue({ updateOne }) };
    await expect(saveLockedManifesto(db as never, base, VALID)).resolves.toEqual({ ok: true });
    expect(updateOne).toHaveBeenCalledOnce();
    expect(updateOne.mock.calls[0][0]).toMatchObject({ lockedAt: null });
    expect(updateOne.mock.calls[0][1].$set).toMatchObject({
      pledges: base.pledges,
      lockedAt: base.now,
    });
  });
});

describe("lockManifesto", () => {
  const args = {
    countryId: "UK" as const,
    electionId: new ObjectId(),
    party: "1",
    validCatalogIds: VALID,
    now: new Date("2026-02-01"),
  };

  it("locks a valid draft", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    const findOne = vi
      .fn()
      .mockResolvedValue({ lockedAt: null, pledges: [p("a"), p("b"), p("c")] });
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne }) };
    const r = await lockManifesto(db as never, args);
    expect(r.ok).toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "UK",
        electionId: args.electionId,
        party: "1",
        lockedAt: null,
        revision: { $exists: false },
        pledges: [p("a"), p("b"), p("c")],
      }),
      { $set: { lockedAt: args.now, updatedAt: args.now } }
    );
  });

  it("refuses to lock when a concurrent draft replaces the validated revision", async () => {
    const _id = new ObjectId();
    const revision = new ObjectId();
    const updatedAt = new Date();
    const pledges = [p("a"), p("b"), p("c")];
    const findOne = vi
      .fn()
      .mockResolvedValue({ _id, revision, updatedAt, pledges, lockedAt: null });
    const updateOne = vi.fn().mockResolvedValue({ modifiedCount: 0 });
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne }) };
    await expect(lockManifesto(db as never, args)).resolves.toMatchObject({ ok: false });
    expect(updateOne.mock.calls[0][0]).toMatchObject({ _id, revision, updatedAt, pledges });
  });

  it("refuses to lock an invalid draft", async () => {
    const updateOne = vi.fn();
    const findOne = vi.fn().mockResolvedValue({ lockedAt: null, pledges: [p("a")] });
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne }) };
    const r = await lockManifesto(db as never, args);
    expect(r.ok).toBe(false);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("is idempotent on an already-locked manifesto", async () => {
    const updateOne = vi.fn();
    const findOne = vi.fn().mockResolvedValue({ lockedAt: new Date(), pledges: [] });
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne }) };
    const r = await lockManifesto(db as never, args);
    expect(r.ok).toBe(true);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("errors when there is nothing to lock", async () => {
    const findOne = vi.fn().mockResolvedValue(null);
    const db = { collection: vi.fn().mockReturnValue({ findOne, updateOne: vi.fn() }) };
    const r = await lockManifesto(db as never, args);
    expect(r.ok).toBe(false);
  });
});

describe("getManifestosForElections", () => {
  const countryId = "UK" as const;

  it("reads every election's manifesto for one party in a single query", async () => {
    const a = new ObjectId();
    const b = new ObjectId();
    const c = new ObjectId();
    const rows = [
      { countryId, electionId: a, party: "1", pledges: [p("a")] },
      { countryId, electionId: c, party: "1", pledges: [p("b")] },
    ];
    const toArray = vi.fn().mockResolvedValue(rows);
    const find = vi.fn().mockReturnValue({ toArray });
    const db = { collection: vi.fn().mockReturnValue({ find }) };

    const result = await getManifestosForElections(db as never, countryId, [a, b, c], "1");

    expect(find).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith({
      countryId,
      electionId: { $in: [a, b, c] },
      party: "1",
    });
    expect(result).toEqual(rows);
  });

  it("does not hit the database for an empty election list", async () => {
    const find = vi.fn();
    const db = { collection: vi.fn().mockReturnValue({ find }) };

    expect(await getManifestosForElections(db as never, countryId, [], "1")).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });
});

const mongoUri = process.env.FEDERATION_TEST_MONGO_URI;
describe.skipIf(!mongoUri)("manifesto persistence on isolated Mongo", () => {
  it("keeps one revision across draft races and locks exactly the submitted pledges", async () => {
    const { MongoClient } = await import("mongodb");
    const { ELECTION_WRITE_GUARD_INDEXES } =
      await import("@/lib/admin/seed/indexes/writeGuardSpecs");
    const address = new URL(mongoUri!);
    if (!["127.0.0.1", "localhost"].includes(address.hostname)) {
      throw new Error("Isolated loopback Mongo required");
    }
    const client = await new MongoClient(mongoUri!).connect();
    const db = client.db(`ahd_test_manifesto_${new ObjectId()}`);
    const manifesto = db.collection("manifestos");
    const identity = { countryId: "UK" as const, electionId: new ObjectId(), party: "1" };
    const input = {
      ...identity,
      pledges: [p("a"), p("b"), p("c")],
      authorCharacterId: new ObjectId(),
      now: new Date(),
    };
    try {
      await manifesto.createIndex(
        { countryId: 1, electionId: 1, party: 1 },
        { name: "manifestos_country_election_party" }
      );
      for (const [collection, keys, options] of ELECTION_WRITE_GUARD_INDEXES) {
        if (collection === "manifestos") await db.collection(collection).createIndex(keys, options);
      }
      const partial = { ...input, pledges: [p("d")] };
      await Promise.all([upsertManifestoDraft(db, input), upsertManifestoDraft(db, partial)]);
      expect(await manifesto.countDocuments(identity)).toBe(1);
      const [locked] = await Promise.all([
        saveLockedManifesto(db, input, VALID),
        upsertManifestoDraft(db, partial),
      ]);
      expect(locked.ok).toBe(true);
      await expect(upsertManifestoDraft(db, partial)).resolves.toBe(false);
      expect(await manifesto.findOne(identity)).toMatchObject({
        lockedAt: input.now,
        pledges: input.pledges,
      });
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  });
});
