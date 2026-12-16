import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { buildBill, loadWorldPreset } = vi.hoisted(() => ({
  buildBill: vi.fn(),
  loadWorldPreset: vi.fn().mockResolvedValue("1953-default"),
}));

vi.mock("@/lib/internationalOrganizations/commands/buildJoinConflictBill", () => ({
  buildJoinConflictBill: (...args: unknown[]) => buildBill(...args),
}));
vi.mock("@/lib/internationalOrganizations/service", () => ({
  loadOrganizationDefsById: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/lib/nppAutonomy/featureFlag", () => ({
  isNppAutonomyEnabled: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/countryAccess", () => ({
  getAllCountryAccess: vi.fn().mockResolvedValue({
    US: { enabledForPlayers: true },
    FR: { enabledForPlayers: false },
    BE: { enabledForPlayers: true },
  }),
}));
vi.mock("@/lib/currency/gdpAnchorRate", () => ({
  loadWorldPreset: (...args: unknown[]) => loadWorldPreset(...args),
}));

import { reconcileAutonomousWarEntryBills } from "./reconcileAutonomousWarEntry";

const resolutionId = new ObjectId();
const resolution = {
  _id: resolutionId,
  organizationId: "NATO",
  type: "join_conflict",
  title: "NATO Entry into the War for Germany",
  parties: [],
  proposingCountryId: "US",
  proposedByCharacterId: new ObjectId(),
  status: "active",
  votes: [],
  joinConflictTheaterId: "germany",
  joinConflictSide: "A",
};

function setup(existingBills: unknown[] = []): MockDb {
  const db = createMockDb();
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    nppForeignPolicyMode: "active",
  });
  db.collection("organizationLegislation").find().toArray.mockResolvedValue([resolution]);
  db.collection("bills").find().toArray.mockResolvedValue(existingBills);
  db.collection("conflicts")
    .find()
    .toArray.mockResolvedValue([
      {
        _id: "germany",
        name: "The War for Germany",
        status: "active",
        sideA: { label: "United States", countries: ["US"] },
        sideB: { label: "East Germany", countries: ["DD", "RU"] },
      },
    ]);
  db.collection("organizationMemberships")
    .find()
    .toArray.mockResolvedValue(
      ["US", "FR", "BE"].map((countryId) => ({ organizationId: "NATO", countryId }))
    );
  const headId = new ObjectId();
  db.collection("governmentFormations")
    .find()
    .toArray.mockResolvedValue([{ _id: "FR", countryId: "FR", status: "formed", pmNppId: headId }]);
  db.collection("npps")
    .find()
    .toArray.mockResolvedValue([
      { _id: headId, countryId: "FR", name: "French Premier", party: "1" },
    ]);
  return db;
}

beforeEach(() => {
  buildBill.mockReset().mockResolvedValue(undefined);
});

describe("reconcileAutonomousWarEntryBills", () => {
  it("files the missing national bill for a policy-active autonomous member", async () => {
    const db = setup();

    await expect(reconcileAutonomousWarEntryBills(db as unknown as Db)).resolves.toBe(1);

    expect(buildBill).toHaveBeenCalledTimes(1);
    expect(buildBill).toHaveBeenCalledWith(
      expect.objectContaining({
        countryId: "FR",
        organizationId: "NATO",
        provision: expect.objectContaining({
          theaterId: "germany",
          side: "A",
          resolutionId: resolutionId.toString(),
        }),
        sponsor: expect.objectContaining({ isNpp: true, characterName: "French Premier" }),
      })
    );
    expect(db.collection("npps").find).toHaveBeenLastCalledWith(
      { _id: { $in: [expect.any(ObjectId)] } },
      { projection: { _id: 1, name: 1, party: 1 } }
    );
  });

  it("backfills pressure without duplicating an existing war-entry bill", async () => {
    const billId = new ObjectId();
    const db = setup([
      {
        _id: billId,
        countryId: "FR",
        status: "active_both",
        provisions: [
          {
            type: "join_conflict",
            theaterId: "germany",
            side: "A",
            organizationId: "NATO",
            resolutionId: resolutionId.toString(),
          },
        ],
      },
    ]);

    await expect(reconcileAutonomousWarEntryBills(db as unknown as Db)).resolves.toBe(1);
    expect(buildBill).not.toHaveBeenCalled();
    expect(db.collection("bills").updateOne).toHaveBeenCalledWith(
      { _id: billId },
      expect.objectContaining({
        $set: expect.objectContaining({
          "provisions.$[entry].entryStake": "discretionary",
          "provisions.$[entry].politicalPressure": expect.any(Object),
        }),
      }),
      expect.objectContaining({ arrayFilters: expect.any(Array) })
    );
  });

  it("stays off until autonomous foreign policy is active", async () => {
    const db = setup();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      nppForeignPolicyMode: "shadow",
    });

    await expect(reconcileAutonomousWarEntryBills(db as unknown as Db)).resolves.toBe(0);
    expect(buildBill).not.toHaveBeenCalled();
  });
});
