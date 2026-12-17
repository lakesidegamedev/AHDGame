import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  getPresidentialPolicyDebates,
  resolvePresidentialPolicyDebate,
  submitPresidentialPolicyDebate,
} from "../presidentialPolicyDebates";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("scheduled presidential policy debates", () => {
  it("takes two separate submissions and applies each favorability result once", async () => {
    const { memory, db } = createTransactionalMemoryDb();
    const electionId = new ObjectId();
    const characterId = new ObjectId();
    const candidateId = new ObjectId();
    const answers = { economic: -4, social: -4 } as const;
    const now = new Date("2026-12-17T00:00:00Z");
    memory.seed("gameState", [{ _id: "current", currentTurn: 15 }]);
    memory.seed("elections", [
      {
        _id: electionId,
        countryId: "US",
        electionType: "president",
        status: "active",
        startTurn: 10,
        primaryEndTurn: 20,
        endTurn: 30,
      },
    ]);
    memory.seed("electionCandidates", [
      { _id: candidateId, electionId, characterId, status: "active", party: "1" },
    ]);
    memory.seed("characters", [{ _id: characterId, policies: answers, favorability: 50 }]);
    memory.seed("politicalParties", [
      {
        _id: new ObjectId(),
        countryId: "US",
        sequentialId: 1,
        economicPosition: -4,
        socialPosition: -4,
      },
    ]);
    memory.seed("states", [{ _id: "PA", countryId: "US", population: 100 }]);
    memory.seed("stateDemographics", [
      { _id: "PA", countryId: "US", cachedEconomicLean: -4, cachedSocialLean: -4 },
    ]);

    expect(
      await submitPresidentialPolicyDebate(db, electionId, characterId, "general", answers)
    ).toBe(false);
    expect(
      await submitPresidentialPolicyDebate(db, electionId, characterId, "primary", answers)
    ).toBe(true);
    expect(
      await submitPresidentialPolicyDebate(db, electionId, new ObjectId(), "primary", answers)
    ).toBe(false);
    await resolvePresidentialPolicyDebate(db, 19, now);
    await resolvePresidentialPolicyDebate(db, 19, now);
    const afterPrimary = Number(memory.collection("characters").docs[0].favorability);
    expect(afterPrimary).toBeGreaterThan(50);
    expect(await getPresidentialPolicyDebates(db, characterId)).toEqual([
      expect.objectContaining({ phase: "primary", delta: afterPrimary - 50, canSubmit: false }),
      expect.objectContaining({ phase: "general", delta: null, canSubmit: false }),
    ]);

    await db
      .collection<{ _id: string; currentTurn: number }>("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 25 } });
    expect(
      await submitPresidentialPolicyDebate(db, electionId, characterId, "general", answers)
    ).toBe(true);
    await resolvePresidentialPolicyDebate(db, 29, now);
    await resolvePresidentialPolicyDebate(db, 29, now);
    expect(memory.collection("characters").docs[0].favorability).toBe(2 * afterPrimary - 50);
  });
});
