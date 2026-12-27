import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { activeMock, executionMock } = vi.hoisted(() => ({
  activeMock: vi.fn(),
  executionMock: vi.fn(),
}));

vi.mock("../featureFlag", () => ({
  isNppAutonomyActive: (...args: unknown[]) => activeMock(...args),
}));
vi.mock("../foreignPolicyActions", () => ({
  executeForeignPolicyChoice: (...args: unknown[]) => executionMock(...args),
}));

import { processAutonomousForeignPolicy } from "../foreignPolicy";

const now = new Date("2026-12-26T12:00:00.000Z");
const headId = new ObjectId();

function setup(options: {
  countryId: "RU" | "CN" | "FR";
  evilKeirConfig?: Record<string, unknown>;
  externalForeignPolicyController?: string | null;
}): MockDb {
  const db = createMockDb();
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    nppForeignPolicyMode: "active",
    nppForeignPolicyStage: "war",
    evilKeirConfig: options.evilKeirConfig,
  });
  db.collection("countryGameStates").findOne.mockResolvedValue(
    options.externalForeignPolicyController
      ? {
          _id: options.countryId,
          externalForeignPolicyController: options.externalForeignPolicyController,
        }
      : null
  );
  db.collection("governmentFormations").findOne.mockResolvedValue({
    _id: options.countryId,
    status: "formed",
    presidentNppId: headId,
  });
  db.collection("npps").findOne.mockResolvedValue({
    _id: headId,
    name: "Head of State",
    policies: { economic: 0, domainPositions: { trade: 0, defense: 0 } },
    personality: { ambition: 50 },
  });
  db.collection("federalBudget").findOne.mockResolvedValue({ debtToGdpRatio: 40 });
  db.collection("tradeFlowSnapshots").findOne.mockResolvedValue(null);
  db.collection("governmentApprovals").findOne.mockResolvedValue(null);
  for (const name of [
    "countryAlignments",
    "sphereMemberships",
    "organizationMemberships",
    "conflicts",
    "tradeEmbargoes",
    "tariffs",
    "bills",
    "organizationLegislation",
    "organizationMembershipProposals",
    "organizationLeadershipElections",
    "nppForeignPolicyDecisions",
    "militaryUnits",
    "battleDeclarations",
    "peaceOffers",
  ]) {
    db.collection(name).find().toArray.mockResolvedValue([]);
  }
  db.collection("nppForeignPolicyDecisions").updateOne.mockResolvedValue({
    matchedCount: 0,
    modifiedCount: 0,
    upsertedCount: 1,
  });
  return db;
}

describe("processAutonomousForeignPolicy Evil Keir handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activeMock.mockResolvedValue(true);
    executionMock.mockResolvedValue({ acted: true, note: "ok" });
  });

  it("skips deterministic execution for active Evil Keir countries", async () => {
    const db = setup({
      countryId: "RU",
      evilKeirConfig: { enabled: true, mode: "active", countries: ["CN", "RU"] },
    });
    const result = await processAutonomousForeignPolicy(db as unknown as Db, "RU", 25, now);
    expect(result).toMatchObject({ ran: false, skipReason: "external-controller", acted: false });
    expect(db.collection("nppForeignPolicyDecisions").updateOne).not.toHaveBeenCalled();
  });

  it("skips deterministic execution when per-country externalForeignPolicyController is evil-keir", async () => {
    const db = setup({
      countryId: "FR",
      evilKeirConfig: { enabled: true, mode: "active", countries: ["CN", "RU"] },
      externalForeignPolicyController: "evil-keir",
    });
    const result = await processAutonomousForeignPolicy(db as unknown as Db, "FR", 25, now);
    expect(result).toMatchObject({ ran: false, skipReason: "external-controller", acted: false });
    expect(db.collection("nppForeignPolicyDecisions").updateOne).not.toHaveBeenCalled();
  });

  it("continues deterministic autonomy when Evil Keir is in shadow or off mode", async () => {
    const shadowDb = setup({
      countryId: "RU",
      evilKeirConfig: { enabled: true, mode: "shadow", countries: ["CN", "RU"] },
    });
    const shadowRes = await processAutonomousForeignPolicy(
      shadowDb as unknown as Db,
      "RU",
      25,
      now
    );
    expect(shadowRes.ran).toBe(true);
    expect(shadowDb.collection("nppForeignPolicyDecisions").updateOne).toHaveBeenCalledTimes(1);

    const offDb = setup({
      countryId: "CN",
      evilKeirConfig: { enabled: false, mode: "active", countries: ["CN", "RU"] },
    });
    const offRes = await processAutonomousForeignPolicy(offDb as unknown as Db, "CN", 25, now);
    expect(offRes.ran).toBe(true);
    expect(offDb.collection("nppForeignPolicyDecisions").updateOne).toHaveBeenCalledTimes(1);
  });
});
