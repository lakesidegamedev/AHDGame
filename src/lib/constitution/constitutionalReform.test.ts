import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getCountryState } from "@/lib/countryState";
import { invalidateCachedCountryState } from "@/lib/countryState/cache";
import { applyConstitutionalReformProvision } from "./constitutionalReform";
import type { BillProvision } from "@/lib/db/types/legislation";
import {
  billHasConstitutionalReform,
  constitutionalReformAlignment,
  isConstitutionalReformTarget,
} from "./constitutionalReformRules";

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/onePartyState/systemConversion", () => ({
  triggerSystemConversion: vi.fn().mockResolvedValue(undefined),
}));

describe("legislative constitutional reform across government forms", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recognizes valid constitutional targets and bill provisions", () => {
    expect(isConstitutionalReformTarget("parliamentaryRepublic")).toBe(true);
    expect(isConstitutionalReformTarget("parliamentaryMonarchy")).toBe(true);
    expect(isConstitutionalReformTarget("presidential")).toBe(true);
    expect(isConstitutionalReformTarget("onePartyState")).toBe(false);
    const constitutionalProvisions: BillProvision[] = [
      { type: "constitutional_reform", targetGovernmentType: "parliamentaryRepublic" },
    ];
    const electoralProvisions: BillProvision[] = [{ type: "electoral_law", votingAge: 18 }];
    expect(billHasConstitutionalReform(constitutionalProvisions)).toBe(true);
    expect(billHasConstitutionalReform(electoralProvisions)).toBe(false);
  });

  it("transitions a constitutional monarchy (UK) into a parliamentary republic and schedules transition elections", async () => {
    const db = createInMemoryDb();
    invalidateCachedCountryState(db as unknown as Db, "UK");
    db.seed("countryState", [
      {
        _id: "UK",
        countryId: "UK",
        governmentType: "parliamentaryMonarchy",
        rulingPartyId: null,
        opsVoteMultipliers: null,
        hasLeaderConfidenceModel: false,
        reformCooldowns: {},
        popularBoostModifiers: [],
      },
    ]);

    await applyConstitutionalReformProvision(
      db as unknown as Db,
      { type: "constitutional_reform", targetGovernmentType: "parliamentaryRepublic" },
      "UK",
      240,
      "bill-uk-1"
    );

    invalidateCachedCountryState(db as unknown as Db, "UK");
    const updated = await getCountryState(db as unknown as Db, "UK");
    expect(updated.governmentType).toBe("parliamentaryRepublic");
    expect(updated.governmentTypeLabelOverride).toBe("Parliamentary Republic");
    expect(updated.pendingPostConversionElection).toEqual({
      atTurn: 252,
      legacyReservation: 0,
      formerRulingPartyId: null,
      path: "voluntary",
    });

    const history = await db.collection("countryHistory").find({ countryId: "UK" }).toArray();
    expect(history).toHaveLength(1);
    expect(history[0].title).toContain("Parliamentary Republic");
  });

  it("transitions a presidential republic (US) into a parliamentary republic", async () => {
    const db = createInMemoryDb();
    invalidateCachedCountryState(db as unknown as Db, "US");
    db.seed("countryState", [
      {
        _id: "US",
        countryId: "US",
        governmentType: "presidential",
        rulingPartyId: null,
        opsVoteMultipliers: null,
        hasLeaderConfidenceModel: false,
        reformCooldowns: {},
        popularBoostModifiers: [],
      },
    ]);

    await applyConstitutionalReformProvision(
      db as unknown as Db,
      { type: "constitutional_reform", targetGovernmentType: "parliamentaryRepublic" },
      "US",
      300,
      "bill-us-1"
    );

    invalidateCachedCountryState(db as unknown as Db, "US");
    const updated = await getCountryState(db as unknown as Db, "US");
    expect(updated.governmentType).toBe("parliamentaryRepublic");
    expect(updated.pendingPostConversionElection?.atTurn).toBe(312);
  });

  it("delegates one-party-state exits through triggerSystemConversion", async () => {
    const db = createInMemoryDb();
    invalidateCachedCountryState(db as unknown as Db, "CN");
    db.seed("countryState", [
      {
        _id: "CN",
        countryId: "CN",
        governmentType: "onePartyState",
        rulingPartyId: 1,
        opsVoteMultipliers: null,
        hasLeaderConfidenceModel: true,
        reformCooldowns: {},
        popularBoostModifiers: [],
      },
    ]);

    await applyConstitutionalReformProvision(
      db as unknown as Db,
      { type: "constitutional_reform", targetGovernmentType: "presidential" },
      "CN",
      180,
      "bill-cn-1"
    );

    const { triggerSystemConversion } = await import("@/lib/onePartyState/systemConversion");
    expect(vi.mocked(triggerSystemConversion)).toHaveBeenCalledWith(db, "CN", 180, {
      targetSystem: "presidential",
      legacyReservation: 0,
      path: "voluntary",
      electionAtTurn: 192,
    });
  });

  it("scores NPP constitutional alignment across multiple system transitions", () => {
    expect(
      constitutionalReformAlignment(-5, "parliamentaryMonarchy", "parliamentaryRepublic")
    ).toBeGreaterThan(0);
    expect(
      constitutionalReformAlignment(5, "parliamentaryMonarchy", "parliamentaryRepublic")
    ).toBeLessThan(0);
    expect(constitutionalReformAlignment(-5, "onePartyState", "presidential")).toBeGreaterThan(0);
  });
});
