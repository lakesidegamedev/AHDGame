import { describe, expect, it, vi } from "vitest";
import {
  insertManyIgnoringDuplicateKey,
  isDuplicateKeyError,
  isActiveElectionCandidateDuplicateKey,
  isActiveJapanShugiinNominationDuplicateKey,
} from "./duplicateKey";

describe("isDuplicateKeyError", () => {
  it("matches Mongo 11000 on the error itself", () => {
    expect(isDuplicateKeyError(Object.assign(new Error("dup"), { code: 11000 }))).toBe(true);
  });

  it("matches a bulk writeErrors 11000", () => {
    expect(
      isDuplicateKeyError(
        Object.assign(new Error("batch"), { writeErrors: [{ code: 11000 }, { code: 50 }] })
      )
    ).toBe(true);
  });

  it("matches an E11000 message", () => {
    expect(
      isDuplicateKeyError(
        new Error(
          "E11000 duplicate key error collection: nationalPartyElections index: unique_voting_national_party_election_per_seat"
        )
      )
    ).toBe(true);
  });

  it("rejects unrelated errors", () => {
    expect(isDuplicateKeyError(new Error("nope"))).toBe(false);
    expect(isDuplicateKeyError({ code: 50 })).toBe(false);
  });
});

describe("insertManyIgnoringDuplicateKey", () => {
  it("returns insertedCount on success", async () => {
    const insertMany = vi.fn().mockResolvedValue({ insertedCount: 3 });
    await expect(insertManyIgnoringDuplicateKey({ insertMany }, [{}, {}, {}])).resolves.toBe(3);
    expect(insertMany).toHaveBeenCalledWith([{}, {}, {}], { ordered: false });
  });

  it("returns the partial insertedCount when a unique voting index rejects the rest", async () => {
    const insertMany = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("E11000 duplicate key"), { code: 11000, insertedCount: 2 })
      );
    await expect(insertManyIgnoringDuplicateKey({ insertMany }, [{}, {}, {}])).resolves.toBe(2);
  });

  it("rethrows non-duplicate failures", async () => {
    const insertMany = vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { code: 50 }));
    await expect(insertManyIgnoringDuplicateKey({ insertMany }, [{}])).rejects.toThrow("boom");
  });
});

describe("bounded NPC player guard error compatibility", () => {
  it.each([
    "unique_active_election_candidate_per_character",
    "unique_active_player_or_unbounded_npc_candidate",
    "unique_active_candidate_except_presidential_primary",
    "unique_active_candidate_except_us_senate",
  ])("recognizes name-only %s collisions", (name) => {
    expect(
      isActiveElectionCandidateDuplicateKey(new Error(`E11000 duplicate key index: ${name}`))
    ).toBe(true);
  });
  it("does not confuse a bounded nominee identity collision with a player guard", () => {
    expect(
      isActiveElectionCandidateDuplicateKey(
        new Error("E11000 duplicate key index: unique_active_bounded_npc_nominee")
      )
    ).toBe(false);
  });
});

describe("Japanese Shugiin nomination guard error compatibility", () => {
  it("recognizes direct and list index collisions without swallowing other duplicates", () => {
    expect(
      isActiveJapanShugiinNominationDuplicateKey(
        Object.assign(new Error("duplicate"), {
          code: 11000,
          keyPattern: { electionId: 1, party: 1, constituencyId: 1 },
        })
      )
    ).toBe(true);
    expect(
      isActiveJapanShugiinNominationDuplicateKey(
        new Error("E11000 duplicate key index: unique_active_jp_shugiin_list_rank")
      )
    ).toBe(true);
    expect(isActiveJapanShugiinNominationDuplicateKey(new Error("E11000 unrelated"))).toBe(false);
  });
});
