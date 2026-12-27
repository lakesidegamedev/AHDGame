import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { nationalizeSectorMock, logWireEventMock } = vi.hoisted(() => ({
  nationalizeSectorMock: vi.fn(),
  logWireEventMock: vi.fn(),
}));

vi.mock("@/lib/nationalization/ownershipTransition", () => ({
  nationalizeSector: (...args: unknown[]) => nationalizeSectorMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));

import { executeAntagonistAction } from "./act";

const headId = new ObjectId();
const sectorId = new ObjectId();
const donorId = new ObjectId();

function seedWorld(
  db: MockDb,
  aggression: "cautious" | "opportunistic" | "hawkish",
  mode = "active"
) {
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentTurn: 40,
    currentYear: 2027,
    preset: "2027-default",
    nppForeignPolicyStage: "war",
    evilKeirConfig: {
      enabled: true,
      mode,
      aggression,
      countries: ["RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    },
  });
  db.collection("countryGameStates").findOne.mockResolvedValue(null);
  db.collection("governmentFormations").findOne.mockResolvedValue({
    _id: "RU",
    countryId: "RU",
    status: "formed",
    presidentNppId: headId,
  });
  db.collection("npps").findOne.mockResolvedValue({
    _id: headId,
    name: "Russian Leader",
    party: "1",
    personality: { ambition: 60 },
    policies: { economic: 0, domainPositions: { trade: 0, defense: 0 } },
  });
  db.collection("federalBudget").findOne.mockResolvedValue({ debtToGdpRatio: 35, gdp: 2_000_000 });
  db.collection("governmentApprovals").findOne.mockResolvedValue({ approvalRating: 60 });
  db.collection("corporateSectors").findOne.mockResolvedValue({
    _id: sectorId,
    corporationId: donorId,
    countryId: "RU",
    stateId: "RU-MOW",
    sectorType: "energy",
    revenue: 500,
  });
  db.collection("corporations").findOne.mockResolvedValue({
    _id: donorId,
    name: "Foreign Energy Corp",
    countryId: "US",
  });
  db.collection("nppForeignPolicyDecisions").insertOne.mockResolvedValue({
    insertedId: new ObjectId(),
  });
  for (const name of [
    "militaryUnits",
    "nppForeignPolicyDecisions",
    "electedOfficials",
    "tradeEmbargoes",
    "livingConflicts",
  ]) {
    const col = db.collection(name);
    if (name === "militaryUnits" || name === "nppForeignPolicyDecisions") {
      const find = col.find();
      find.sort = vi.fn().mockReturnValue(find);
      find.limit = vi.fn().mockReturnValue(find);
      find.toArray.mockResolvedValue([]);
    }
    if (name === "electedOfficials") {
      const find = col.find();
      find.toArray.mockResolvedValue([]);
    }
  }
}

describe("Evil Keir foreign-asset nationalization", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    nationalizeSectorMock.mockResolvedValue({
      nationalCorporationId: new ObjectId(),
      compensationPaid: 0,
      resultingSectorId: new ObjectId(),
    });
    db = createMockDb();
  });

  it("seizes a foreign-owned sector in active mode and logs investor consequences plus a wire brief", async () => {
    seedWorld(db, "opportunistic", "active");
    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: { type: "nationalize_foreign_asset", sectorId: sectorId.toString() },
      rationale: "Reclaim strategic energy assets from a hostile owner.",
      modelUsed: "muse-spark-open",
    });
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: true });
    expect(nationalizeSectorMock).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        countryId: "RU",
        sectorId,
        tier: "seizure",
        consequence: expect.objectContaining({
          method: "executive",
          triggers: ["strategic"],
          turn: 40,
        }),
      })
    );
    expect(logWireEventMock).toHaveBeenCalledWith(
      "country_brief",
      expect.stringContaining("Foreign Energy Corp")
    );
  });

  it("is completely side-effect free in shadow mode", async () => {
    seedWorld(db, "opportunistic", "shadow");
    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: { type: "nationalize_foreign_asset", sectorId: sectorId.toString() },
      rationale: "Plan a seizure without changing world state.",
      dryRun: true,
    });
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: false, shadow: true });
    expect(nationalizeSectorMock).not.toHaveBeenCalled();
    expect(logWireEventMock).not.toHaveBeenCalled();
  });

  it("blocks cautious governments unless embargo or tension pressure is active", async () => {
    seedWorld(db, "cautious", "active");
    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: { type: "nationalize_foreign_asset", sectorId: sectorId.toString() },
      rationale: "Test the cautious guardrail.",
      modelUsed: "muse-spark-open",
    });
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({
      ok: true,
      executed: false,
      guardrailBlockReason: "nationalization_requires_aggression_or_pressure",
    });
    expect(nationalizeSectorMock).not.toHaveBeenCalled();
  });

  it("rejects targeting a domestic-owned sector", async () => {
    seedWorld(db, "opportunistic", "active");
    db.collection("corporations").findOne.mockResolvedValue({
      _id: donorId,
      name: "Domestic Corp",
      countryId: "RU",
    });
    const outcome = await executeAntagonistAction(db as unknown as Db, "RU", {
      action: { type: "nationalize_foreign_asset", sectorId: sectorId.toString() },
      rationale: "Attempt an invalid domestic target.",
      modelUsed: "muse-spark-open",
    });
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ ok: true, executed: false });
    expect(nationalizeSectorMock).not.toHaveBeenCalled();
  });
});
