import { validateBillProvisions } from "./billProposal";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import {
  DEFAULT_UPPER_CHAMBER_REFORM_CONFIG,
  UPPER_CHAMBER_AMENDMENT_RP_ERROR,
  countryHasUpperChamber,
  type UpperChamberReformConfig,
} from "@/lib/constitution/upperChamberAmendment";

let db: MockDb;

const gameStateDoc = {
  _id: "current",
  preset: "2027-default",
  resetWorldId: "world-1",
  legislationSystemVersion: "v2",
  metricsSystemVersion: "v2",
  regionMode: "full",
  resetVersionSeeds: {
    metrics: {
      worldId: "world-1",
      revision: 3,
      countries: ["US", "UK", "JP", "CA"],
      sourceTurn: 1,
      completedAt: "2026-10-04T00:00:00.000Z",
      verificationHash: "metrics",
    },
    legislation: {
      worldId: "world-1",
      revision: 6,
      countries: ["US", "UK", "JP", "CA"],
      sourceTurn: 1,
      completedAt: "2026-10-04T00:00:00.000Z",
      verificationHash: "legislation",
    },
  },
};

beforeEach(() => {
  db = createMockDb();
  for (const name of [
    "legislationTypes",
    "statePolicies",
    "enactedLaws",
    "gameState",
    "gameConfig",
    "corporateSectors",
    "bankMoneyMoves",
  ]) {
    db.collection(name);
  }
  db.collectionMocks.gameState.findOne.mockResolvedValue({ ...gameStateDoc });
  db.collection("states");
  db.collectionMocks.states.find.mockReturnValue({
    toArray: async () => [
      "CA_ON",
      "CA_QC",
      "CA_BC",
      "CA_AB",
      "CA_MB",
      "CA_SK",
      "CA_NS",
      "CA_NB",
      "CA_NL",
      "CA_PE",
    ].map((_id) => ({ _id, population: 1_000_000 })),
  });
});

const provision = {
  type: "upper_chamber_reform" as const,
  config: { ...DEFAULT_UPPER_CHAMBER_REFORM_CONFIG, termYears: 4, classCount: 3 as const },
};

describe("validateBillProvisions: upper_chamber_reform", () => {
  it("accepts a Canadian social bill carrying an upper-chamber amendment", async () => {
    const result = await validateBillProvisions(
      db as unknown as Db,
      [provision],
      "social",
      "CA"
    );
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.upperChamberReformProvisions).toEqual([provision]);
    }
  });

  it("rejects an upper-chamber amendment in World (RP) mode", async () => {
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      ...gameStateDoc,
      regionMode: "rp",
    });
    const result = await validateBillProvisions(
      db as unknown as Db,
      [provision],
      "social",
      "CA"
    );
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      error: UPPER_CHAMBER_AMENDMENT_RP_ERROR,
    });
  });

  it("rejects an upper-chamber amendment outside a social bill", async () => {
    const result = await validateBillProvisions(
      db as unknown as Db,
      [provision],
      "industry",
      "CA"
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects an upper-chamber amendment in a country without an upper chamber", async () => {
    expect(countryHasUpperChamber("CA")).toBe(true);
    expect(countryHasUpperChamber("FI")).toBe(false);
    const result = await validateBillProvisions(
      db as unknown as Db,
      [provision],
      "social",
      "FI"
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it("rejects out-of-range settings", async () => {
    const tooLong: Partial<UpperChamberReformConfig> = { termYears: 9 };
    const result = await validateBillProvisions(
      db as unknown as Db,
      [{ type: "upper_chamber_reform", config: { ...provision.config, ...tooLong } }],
      "social",
      "CA"
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });
});
