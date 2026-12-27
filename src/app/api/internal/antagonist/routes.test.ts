import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { createSystemNewsPostMock, logWireEventMock, executeFpMock } = vi.hoisted(() => ({
  createSystemNewsPostMock: vi.fn(),
  logWireEventMock: vi.fn(),
  executeFpMock: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));
vi.mock("@/lib/nppAutonomy/foreignPolicyActions", () => ({
  executeForeignPolicyChoice: (...args: unknown[]) => executeFpMock(...args),
}));

import { GET as getBrief } from "./[code]/brief/route";
import { POST as postAct } from "./[code]/act/route";
import { GET as getEligible } from "./eligible/route";

const VALID_TOKEN = "test-antagonist-token-0123456789abcdef";
const headId = new ObjectId();

function seedCommon(db: MockDb, evilKeirConfig: Record<string, unknown>) {
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentTurn: 20,
    currentYear: 2027,
    preset: "2027-default",
    nppForeignPolicyStage: "war",
    evilKeirConfig,
  });
  db.collection("countryGameStates").findOne.mockResolvedValue(null);
  db.collection("governmentFormations").findOne.mockResolvedValue({
    _id: "RU",
    status: "formed",
    presidentNppId: headId,
  });
  db.collection("npps").findOne.mockResolvedValue({
    _id: headId,
    name: "Test Leader",
    personality: { ambition: 50 },
    policies: { economic: 0, domainPositions: { trade: 0, defense: 0 } },
  });
  db.collection("federalBudget").findOne.mockResolvedValue({
    gdp: 2_000_000,
    debtToGdpRatio: 35,
    surplus: 100,
    debt: { total: 700_000 },
    revenue: { income: 500 },
    spending: { defense: 400 },
  });
  db.collection("governmentApprovals").findOne.mockResolvedValue({ approvalRating: 60 });
  db.collection("tradeFlowSnapshots").findOne.mockResolvedValue({ commodities: {} });
  for (const name of [
    "militaryUnits",
    "conflicts",
    "livingConflicts",
    "crisisInteractions",
    "tradeEmbargoes",
    "tariffs",
    "bills",
    "peaceOffers",
    "organizationMemberships",
    "organizationLegislation",
    "organizationMembershipProposals",
    "organizationLeadershipElections",
    "newsPosts",
    "nppForeignPolicyDecisions",
    "countryGameStates",
    "countryAlignments",
    "governmentFormations",
    "electedOfficials",
  ]) {
    const mockFind = db.collection(name).find();
    mockFind.sort = vi.fn().mockReturnValue(mockFind);
    mockFind.limit = vi.fn().mockReturnValue(mockFind);
    mockFind.toArray.mockResolvedValue([]);
  }
  db.collection("nppForeignPolicyDecisions").insertOne.mockResolvedValue({
    insertedId: new ObjectId(),
  });
}

describe("internal antagonist API routes", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.ANTAGONIST_INTERNAL_TOKEN = VALID_TOKEN;
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    seedCommon(db, {
      enabled: true,
      mode: "shadow",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
  });

  it("fails closed when ANTAGONIST_INTERNAL_TOKEN is unset or invalid", async () => {
    delete process.env.ANTAGONIST_INTERNAL_TOKEN;
    const unsetRes = await getBrief(
      new Request("http://localhost/api/internal/antagonist/RU/brief"),
      {
        params: Promise.resolve({ code: "RU" }),
      }
    );
    expect(unsetRes.status).toBe(503);

    process.env.ANTAGONIST_INTERNAL_TOKEN = VALID_TOKEN;
    const badRes = await getBrief(
      new Request("http://localhost/api/internal/antagonist/RU/brief", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(badRes.status).toBe(401);
  });

  it("returns a compact Situation Brief when authorized", async () => {
    const res = await getBrief(
      new Request("http://localhost/api/internal/antagonist/RU/brief", {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      countryId: "RU",
      currentTurn: 20,
      evilKeirConfig: { enabled: true, mode: "shadow", dailyActionCap: 4, nukeLockoutTurn: 48 },
      macro: { gdp: 2_000_000, debtToGdpRatio: 35 },
      actionBudget: { effectiveCap: 4, usedInWindow: 0, remainingInWindow: 4 },
    });
  });

  it("rejects malformed payloads with 400", async () => {
    const res = await postAct(
      new Request("http://localhost/api/internal/antagonist/RU/act", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: { type: "unknown_action" }, rationale: "bad" }),
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(res.status).toBe(400);
  });

  it("records shadow-mode intent without mutating world state", async () => {
    const res = await postAct(
      new Request("http://localhost/api/internal/antagonist/RU/act", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: {
            type: "state_announcement",
            title: "Energy Stability",
            message: "Moscow reaffirms existing supply contracts.",
          },
          rationale: "Signal stability without escalating.",
          modelUsed: "muse-spark-open",
          fallbackUsed: false,
        }),
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, executed: false, shadow: true, mode: "shadow" });
    expect(createSystemNewsPostMock).not.toHaveBeenCalled();
    expect(logWireEventMock).not.toHaveBeenCalled();
    expect(db.collection("nppForeignPolicyDecisions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "evil-keir",
        executed: false,
        executionStatus: "planned",
        modelUsed: "muse-spark-open",
      })
    );
  });

  it("blocks nuclear strikes via guardrails and logs audit entry", async () => {
    seedCommon(db, {
      enabled: true,
      mode: "active",
      aggression: "hawkish",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const res = await postAct(
      new Request("http://localhost/api/internal/antagonist/RU/act", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: { type: "nuclear_strike", targetCountryId: "US" },
          rationale: "Test guardrail lock.",
        }),
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      executed: false,
      guardrailBlockReason: "nuclear_lockout",
    });
    expect(executeFpMock).not.toHaveBeenCalled();
    expect(db.collection("nppForeignPolicyDecisions").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "evil-keir",
        guardrailBlockReason: "nuclear_lockout",
      })
    );
  });

  it("sanitizes dashes and publishes active state announcements through domain helpers", async () => {
    seedCommon(db, {
      enabled: true,
      mode: "active",
      aggression: "opportunistic",
      countries: ["CN", "RU"],
      dailyActionCap: 4,
      nukeLockoutTurn: 48,
    });
    const res = await postAct(
      new Request("http://localhost/api/internal/antagonist/RU/act", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: {
            type: "state_announcement",
            title: "Corridor\u2014Update",
            message: "Transit remains open\u2013pending talks.",
          },
          rationale: "Public diplomatic signal.",
          modelUsed: "muse-spark-open",
        }),
      }),
      { params: Promise.resolve({ code: "RU" }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, executed: true, executionStatus: "executed" });
    expect(createSystemNewsPostMock).toHaveBeenCalledWith(
      "Transit remains open-pending talks.",
      "executive",
      expect.objectContaining({ title: expect.stringContaining("Corridor - Update") })
    );
    expect(logWireEventMock).toHaveBeenCalledWith(
      "country_brief",
      expect.stringContaining("Corridor - Update")
    );
  });

  it("lists explicit and auto-eligible NPP-governed countries while excluding player-led ones", async () => {
    const usNpp = new ObjectId();
    const caPlayer = new ObjectId();
    const ruNpp = new ObjectId();
    const formations = [
      { _id: "RU", status: "formed", presidentNppId: ruNpp, presidentCharacterId: null },
      { _id: "US", status: "formed", presidentNppId: usNpp, presidentCharacterId: null },
      { _id: "CA", status: "formed", pmNppId: null, pmCharacterId: caPlayer },
    ];
    db.collection("governmentFormations").find().toArray.mockResolvedValue(formations);
    db.collection("governmentFormations").findOne.mockImplementation(
      async (query: { _id: string }) => formations.find((f) => f._id === query._id) ?? null
    );

    const res = await getEligible(
      new Request("http://localhost/api/internal/antagonist/eligible", {
        headers: { Authorization: `Bearer ${VALID_TOKEN}` },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.countries).toEqual(["CN", "RU", "US"]);
  });
});
