import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import {
  canExpelMember,
  computeChairPurgeCosts,
  EXPULSION_REASON_MAX_LENGTH,
  findExpelledMemberEntry,
  isPermanentlyBannedFromParty,
  normalizeExpulsionReason,
  resolvePartyPurgeEnabled,
} from "./memberExpulsion";
import {
  PARTY_PURGE_ENABLED,
  PURGE_CHAIR_INFAMY_COST_BASE,
  PURGE_CHAIR_INFAMY_MAX,
  PURGE_COOLDOWN_TURNS,
} from "@/lib/constants/partyActions";

describe("canExpelMember", () => {
  const base = {
    partyId: "1",
    partyCountryId: "US",
    chairId: "chair-1",
    viceChairId: "vc-1",
    treasurerId: "treasurer-1",
    committeeIds: ["comm-1", "comm-2"],
    targetId: "member-1",
    targetPartyId: "1",
    targetCountryId: "US",
    actorId: "chair-1",
  };

  it("allows expelling a regular party member in the same country", () => {
    expect(canExpelMember(base)).toEqual({ ok: true });
  });

  it("rejects self-expulsion", () => {
    const res = canExpelMember({ ...base, targetId: "chair-1", actorId: "chair-1" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("self");
  });

  it("rejects non-members and cross-country characters", () => {
    const otherParty = canExpelMember({ ...base, targetPartyId: "2" });
    expect(otherParty.ok).toBe(false);
    if (!otherParty.ok) expect(otherParty.code).toBe("not_member");

    const otherCountry = canExpelMember({ ...base, targetCountryId: "UK" });
    expect(otherCountry.ok).toBe(false);
    if (!otherCountry.ok) expect(otherCountry.code).toBe("not_member");
  });

  it.each([
    ["chair", "chair-1"],
    ["vice-chair", "vc-1"],
    ["treasurer", "treasurer-1"],
  ])("rejects %s until removed from office", (_label, targetId) => {
    const res = canExpelMember({ ...base, targetId, actorId: "comm-1" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("leadership");
  });

  it("rejects national committee members during their term", () => {
    const res = canExpelMember({ ...base, targetId: "comm-2" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("committee");
  });
});

describe("permanent ban lookup helpers", () => {
  it("matches ObjectId and string character ids", () => {
    const id = new ObjectId();
    const other = new ObjectId();
    const list = [{ characterId: id, characterName: "Alice" }];

    expect(isPermanentlyBannedFromParty(list, id)).toBe(true);
    expect(isPermanentlyBannedFromParty(list, id.toString())).toBe(true);
    expect(isPermanentlyBannedFromParty(list, other)).toBe(false);
    expect(isPermanentlyBannedFromParty(undefined, id)).toBe(false);
    expect(findExpelledMemberEntry(list, id.toString())?.characterName).toBe("Alice");
  });
});

describe("normalizeExpulsionReason", () => {
  it("trims whitespace, drops blank values, and caps length", () => {
    expect(normalizeExpulsionReason(undefined)).toBeUndefined();
    expect(normalizeExpulsionReason("   ")).toBeUndefined();
    expect(normalizeExpulsionReason("  Repeated sabotage  ")).toBe("Repeated sabotage");
    expect(normalizeExpulsionReason("a".repeat(EXPULSION_REASON_MAX_LENGTH + 25))).toHaveLength(
      EXPULSION_REASON_MAX_LENGTH
    );
  });
});

describe("computeChairPurgeCosts", () => {
  it("computes base costs with no prior purge", () => {
    const res = computeChairPurgeCosts({
      currentTurn: 100,
      targetPartyInfluence: 35,
    });
    expect(res).toEqual({
      cooldownActive: false,
      turnsRemaining: 0,
      influenceCost: 17,
      infamyCost: PURGE_CHAIR_INFAMY_COST_BASE,
      nextPurgeCount: 1,
    });
  });

  it("reports active cooldown and escalating infamy inside the cooldown window", () => {
    const res = computeChairPurgeCosts({
      currentTurn: 110,
      lastPurgeAtTurn: 100,
      purgeCount: 2,
      targetPartyInfluence: 10,
    });
    expect(res.cooldownActive).toBe(true);
    expect(res.turnsRemaining).toBe(PURGE_COOLDOWN_TURNS - 10);
    expect(res.infamyCost).toBeLessThanOrEqual(PURGE_CHAIR_INFAMY_MAX);
    expect(res.infamyCost).toBeGreaterThan(PURGE_CHAIR_INFAMY_COST_BASE);
    expect(res.nextPurgeCount).toBe(3);
  });

  it("resets purge count after cooldown elapses", () => {
    const res = computeChairPurgeCosts({
      currentTurn: 100 + PURGE_COOLDOWN_TURNS,
      lastPurgeAtTurn: 100,
      purgeCount: 4,
      targetPartyInfluence: 0,
    });
    expect(res.cooldownActive).toBe(false);
    expect(res.turnsRemaining).toBe(0);
    expect(res.infamyCost).toBe(PURGE_CHAIR_INFAMY_COST_BASE);
    expect(res.nextPurgeCount).toBe(1);
  });
});

describe("resolvePartyPurgeEnabled", () => {
  it("falls back to PARTY_PURGE_ENABLED when gameState omits the gate", () => {
    expect(resolvePartyPurgeEnabled(null)).toBe(PARTY_PURGE_ENABLED);
    expect(resolvePartyPurgeEnabled(undefined)).toBe(PARTY_PURGE_ENABLED);
    expect(resolvePartyPurgeEnabled({})).toBe(PARTY_PURGE_ENABLED);
  });

  it("honors explicit true or false overrides on gameState", () => {
    expect(resolvePartyPurgeEnabled({ partyPurgeEnabled: true })).toBe(true);
    expect(resolvePartyPurgeEnabled({ partyPurgeEnabled: false })).toBe(false);
  });
});
