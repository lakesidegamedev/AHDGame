import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { CONSTITUTIONAL_REFORM_COOLDOWN_YEARS } from "./constitutionalReformRules";
import {
  billFailedOnTurn,
  checkConstitutionalReformCooldown,
  CONSTITUTIONAL_REFORM_COOLDOWN_TURNS,
} from "./constitutionalReformCooldown";

const FAILED_REFORM = {
  _id: "failed-reform",
  countryId: "UK",
  status: "failed",
  provisions: [{ type: "constitutional_reform", targetGovernmentType: "presidential" }],
  lifecycleReceipts: [{ turn: 969, fromStatus: "active", toStatus: "failed" }],
};

describe("billFailedOnTurn", () => {
  it("reads the last failed lifecycle receipt", () => {
    expect(
      billFailedOnTurn({
        lifecycleReceipts: [
          { turn: 900, fromStatus: "proposed", toStatus: "active" } as never,
          { turn: 969, fromStatus: "active", toStatus: "failed" } as never,
        ],
      })
    ).toBe(969);
  });

  it("falls back to the frozen vote snapshot for older bills", () => {
    expect(billFailedOnTurn({ voteSnapshot: { resolvedAtTurn: 812 } as never })).toBe(812);
    expect(billFailedOnTurn({ otherChamberVoteSnapshot: { resolvedAtTurn: 815 } as never })).toBe(
      815
    );
  });

  it("returns null when no failure turn was recorded", () => {
    expect(billFailedOnTurn({ lifecycleReceipts: [] })).toBeNull();
  });
});

describe("checkConstitutionalReformCooldown", () => {
  it("blocks a new reform inside the cooling-off period", async () => {
    const db = createInMemoryDb();
    db.seed("bills", [FAILED_REFORM]);
    const result = await checkConstitutionalReformCooldown(db as unknown as Db, "UK", 978);
    expect(result).not.toBeNull();
    expect(result?.failedOnTurn).toBe(969);
    expect(result?.availableOnTurn).toBe(969 + CONSTITUTIONAL_REFORM_COOLDOWN_TURNS);
    expect(result?.error).toMatch(/turn 969/);
    expect(result?.error).toContain(String(969 + CONSTITUTIONAL_REFORM_COOLDOWN_TURNS));
  });

  it("allows a reform on the first turn after the cooling-off period ends", async () => {
    const db = createInMemoryDb();
    db.seed("bills", [FAILED_REFORM]);
    const availableOnTurn = 969 + CONSTITUTIONAL_REFORM_COOLDOWN_TURNS;
    expect(
      await checkConstitutionalReformCooldown(db as unknown as Db, "UK", availableOnTurn - 1)
    ).not.toBeNull();
    expect(
      await checkConstitutionalReformCooldown(db as unknown as Db, "UK", availableOnTurn)
    ).toBeNull();
  });

  it("ignores bills that are not failed reform bills", async () => {
    const db = createInMemoryDb();
    db.seed("bills", [
      { ...FAILED_REFORM, _id: "active-reform", status: "active" },
      {
        ...FAILED_REFORM,
        _id: "failed-policy-bill",
        provisions: [{ legislationTypeId: "uk.sec.equalPayImplementation", policyOptionId: "l4" }],
      },
      { ...FAILED_REFORM, _id: "other-country", countryId: "US" },
    ]);
    expect(await checkConstitutionalReformCooldown(db as unknown as Db, "UK", 978)).toBeNull();
    // The US reform bill still blocks the US.
    expect(await checkConstitutionalReformCooldown(db as unknown as Db, "US", 978)).not.toBeNull();
  });

  it("uses the latest defeat when several reforms failed", async () => {
    const db = createInMemoryDb();
    db.seed("bills", [
      {
        ...FAILED_REFORM,
        _id: "older-reform",
        lifecycleReceipts: [{ turn: 700, fromStatus: "active", toStatus: "failed" }],
      },
      {
        ...FAILED_REFORM,
        _id: "newer-reform",
        lifecycleReceipts: [{ turn: 900, fromStatus: "active", toStatus: "failed" }],
      },
    ]);
    const result = await checkConstitutionalReformCooldown(db as unknown as Db, "UK", 970);
    expect(result?.failedOnTurn).toBe(900);
  });

  it("still finds legacy UK bills stored without a countryId", async () => {
    const db = createInMemoryDb();
    db.seed("bills", [
      { ...FAILED_REFORM, _id: "legacy-uk", countryId: undefined, stateId: "uk_national" },
    ]);
    const result = await checkConstitutionalReformCooldown(db as unknown as Db, "UK", 978);
    expect(result?.failedOnTurn).toBe(969);
  });

  it("uses a two-game-year cooling-off period by default", () => {
    expect(CONSTITUTIONAL_REFORM_COOLDOWN_YEARS).toBeLessThan(10);
    expect(CONSTITUTIONAL_REFORM_COOLDOWN_TURNS).toBe(
      CONSTITUTIONAL_REFORM_COOLDOWN_YEARS * TURNS_PER_YEAR
    );
  });
});
