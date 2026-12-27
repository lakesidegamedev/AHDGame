import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { GET, POST } from "./route";

const {
  getDbMock,
  requireHumanSessionMock,
  getGameStateMock,
  chancellorFindOneMock,
  governmentFindOneMock,
  upsertBudgetDraftMock,
  compileAndTableBudgetMock,
  getEnactedLevelsMock,
  tableNationalAnnualBudgetMock,
} = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  requireHumanSessionMock: vi.fn(),
  getGameStateMock: vi.fn(),
  chancellorFindOneMock: vi.fn(),
  governmentFindOneMock: vi.fn(),
  upsertBudgetDraftMock: vi.fn(),
  compileAndTableBudgetMock: vi.fn(),
  getEnactedLevelsMock: vi.fn(),
  tableNationalAnnualBudgetMock: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: getDbMock }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireHumanSessionWithCharacter: requireHumanSessionMock,
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/budget/nationalAnnualBudget", () => ({
  readNationalAnnualBudget: vi.fn(),
  tableNationalAnnualBudget: tableNationalAnnualBudgetMock,
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: getGameStateMock,
  getCachedGameStateCore: getGameStateMock,
}));
vi.mock("@/lib/db/collections/cabinetMembers", () => ({
  getCabinetMembersCollection: vi.fn(() => ({ findOne: chancellorFindOneMock })),
}));
vi.mock("@/lib/db/collections/governmentFormation", () => ({
  getGovernmentFormationsCollection: vi.fn(() => ({ findOne: governmentFindOneMock })),
}));
vi.mock("@/lib/countries/uk/db/budgets", () => ({
  getBudgetForFiscalYear: vi.fn(),
  upsertBudgetDraft: upsertBudgetDraftMock,
  compileAndTableBudget: compileAndTableBudgetMock,
}));
vi.mock("@/lib/politicalLegislation/enactedLevels", () => ({
  getEnactedLevels: getEnactedLevelsMock,
}));
vi.mock("@/lib/countries/uk/budget/annualBudget", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/countries/uk/budget/annualBudget")>();
  return {
    ...original,
    previewAnnualBudget: vi.fn(),
  };
});

function postBudget(body: Record<string, unknown>) {
  return new Request("http://localhost/api/country/uk/budget", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/country/[code]/budget", () => {
  const primeMinisterId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    getDbMock.mockResolvedValue({ collection: vi.fn() } as unknown as Db);
    requireHumanSessionMock.mockResolvedValue({
      ok: true,
      user: {
        character: {
          _id: primeMinisterId,
          name: "Prime Minister",
          party: "labour",
        },
      },
    });
    chancellorFindOneMock.mockResolvedValue(null);
    governmentFindOneMock.mockResolvedValue({ pmCharacterId: primeMinisterId });
    getGameStateMock.mockResolvedValue({
      currentTurn: 100,
      currentYear: 1953,
      startingYear: 1953,
    });
    upsertBudgetDraftMock.mockResolvedValue({ ok: true });
    getEnactedLevelsMock.mockResolvedValue(new Map());
    compileAndTableBudgetMock.mockResolvedValue({ ok: true, billId: new ObjectId() });
  });

  it.each(["US", "CA", "UK"])(
    "routes %s to a single budget vote after activation",
    async (code) => {
      const { runWithAppropriationsFlags } = await import("@/lib/appropriations/runtimeScope");
      const result = await runWithAppropriationsFlags(
        { startTurn: 1, enforceAnnualAppropriations: true, universalTaxesEnabled: false },
        () => POST(postBudget({ action: "table" }), { params: Promise.resolve({ code }) })
      );
      if (!result) throw new Error("Missing budget response");
      expect(result.status).toBe(409);
      expect((await result.json()).error).toContain("/budget/appropriations");
      expect(tableNationalAnnualBudgetMock).not.toHaveBeenCalled();
      expect(compileAndTableBudgetMock).not.toHaveBeenCalled();
    }
  );

  it("lets the Prime Minister table the omnibus bill while the Chancellorship is vacant", async () => {
    const response = await POST(
      postBudget({
        action: "table",
        taxRates: { "uk.tax.incomeTax__income_high": 46 },
        programLevels: {},
      }),
      { params: Promise.resolve({ code: "uk" }) }
    );
    if (!response) throw new Error("route returned no response");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(
      expect.objectContaining({ ok: true, tabled: true, billId: expect.any(String) })
    );
    expect(upsertBudgetDraftMock).not.toHaveBeenCalled();
    expect(compileAndTableBudgetMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        chancellorCharacterId: primeMinisterId,
        chancellorName: "Prime Minister",
        taxRates: { "uk.tax.incomeTax__income_high": 46 },
        programLevels: {},
      })
    );
  });

  it("refuses the unexpanded income-tax lever instead of failing later in the Budget compiler", async () => {
    const response = await POST(
      postBudget({
        action: "table",
        taxRates: { "uk.tax.incomeTax": 60 },
        programLevels: {},
      }),
      { params: Promise.resolve({ code: "uk" }) }
    );
    if (!response) throw new Error("route returned no response");

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(
      "Choose a separate low, middle, or high income-tax provision."
    );
    expect(compileAndTableBudgetMock).not.toHaveBeenCalled();
  });

  it.each(["us", "ca"])("routes %s spending limits to the annual budget command", async (code) => {
    const limits = [{ departmentId: "health", discretionaryLimit: 0 }];
    tableNationalAnnualBudgetMock.mockResolvedValue({ status: 201, body: { billId: "budget" } });
    const response = await POST(postBudget({ fiscalYear: 2027, limits }), {
      params: Promise.resolve({ code }),
    });
    if (!response) throw new Error("route returned no response");
    expect(response.status).toBe(201);
    expect(tableNationalAnnualBudgetMock).toHaveBeenCalledWith(
      expect.anything(),
      code.toUpperCase(),
      expect.objectContaining({ _id: primeMinisterId }),
      2027,
      limits
    );
  });

  it("rejects an ordinary viewer even when the Chancellorship is vacant", async () => {
    governmentFindOneMock.mockResolvedValue({ pmCharacterId: new ObjectId() });
    const response = await POST(postBudget({ action: "save", taxRates: {}, programLevels: {} }), {
      params: Promise.resolve({ code: "uk" }),
    });
    if (!response) throw new Error("route returned no response");

    expect(response.status).toBe(403);
    expect(upsertBudgetDraftMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/country/[code]/budget", () => {
  const billId = new ObjectId();
  const characterId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    requireHumanSessionMock.mockResolvedValue({
      ok: true,
      user: { character: { _id: characterId } },
    });
    chancellorFindOneMock.mockResolvedValue(null);
    governmentFindOneMock.mockResolvedValue(null);
    getGameStateMock.mockResolvedValue({ currentTurn: 100, currentYear: 1953 });
    getEnactedLevelsMock.mockResolvedValue(new Map());
  });

  function dbWithBills(bills: unknown[], storedBudget: unknown = null) {
    return {
      collection: (name: string) => {
        if (name === "bills") {
          return { find: () => ({ toArray: async () => bills }) };
        }
        if (name === "federalBudget") return { findOne: async () => storedBudget };
        return { findOne: async () => null };
      },
    } as unknown as Db;
  }

  it("identifies the stored authoring baseline and returns its booked figures", async () => {
    getDbMock.mockResolvedValue(
      dbWithBills([], {
        revenue: { total: 70 },
        spending: { total: 80 },
        gdp: 500,
        debt: { principal: 200 },
        treasuryCashLocal: 35,
      })
    );
    const response = await GET(new Request("http://localhost/api/country/uk/budget"), {
      params: Promise.resolve({ code: "uk" }),
    });
    if (!response) throw new Error("route returned no response");
    expect(response.status).toBe(200);
    expect((await response.json()).currentFiscal).toEqual({
      basis: "stored-federal-budget",
      revenue: 70,
      spending: 80,
      gdp: 500,
      debtPrincipal: 200,
    });
  });

  it("includes the fiscal year's vote-vehicle bill (ticket #1268)", async () => {
    getDbMock.mockResolvedValue(
      dbWithBills([
        {
          _id: billId,
          status: "active",
          votesFor: 297,
          votesAgainst: 221,
          votesAbstain: 3,
          votingEndsAt: new Date("2026-09-03T22:04:33.627Z"),
          votingEndsOnTurn: 605,
          proposedTurn: 581,
        },
      ])
    );
    const response = await GET(new Request("http://localhost/api/country/uk/budget"), {
      params: Promise.resolve({ code: "uk" }),
    });
    if (!response) throw new Error("route returned no response");

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.voteBill).toEqual({
      id: billId.toString(),
      status: "active",
      votesFor: 297,
      votesAgainst: 221,
      votesAbstain: 3,
      votingEndsAt: "2026-09-03T22:04:33.627Z",
      votingEndsOnTurn: 605,
    });
  });

  it("returns a null voteBill when no budget bill exists yet", async () => {
    getDbMock.mockResolvedValue(dbWithBills([]));
    const response = await GET(new Request("http://localhost/api/country/uk/budget"), {
      params: Promise.resolve({ code: "uk" }),
    });
    if (!response) throw new Error("route returned no response");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ voteBill: null }));
  });

  it("offers the expanded income-tax tier levers with their live per-tier rates", async () => {
    const { getCatalog } = await import("@/lib/politicalLegislation/catalog");
    getDbMock.mockResolvedValue(
      dbWithBills([], {
        revenue: { total: 70 },
        spending: { total: 80 },
        gdp: 500,
        debt: { principal: 200 },
        taxRates: { incomeTax: 20, incomeTaxLow: 20, incomeTaxMiddle: 30, incomeTaxHigh: 45 },
      })
    );
    const response = await GET(new Request("http://localhost/api/country/uk/budget"), {
      params: Promise.resolve({ code: "uk" }),
    });
    if (!response) throw new Error("route returned no response");
    expect(response.status).toBe(200);
    const json = await response.json();
    const levers: Array<{ id: string; currentRate: number }> = json.taxLevers;
    const byId = new Map(levers.map((lever) => [lever.id, lever]));

    // The consolidated income-tax law cannot be compiled into a provision, so
    // the page must not offer it.
    expect(byId.has("uk.tax.incomeTax")).toBe(false);
    expect(byId.get("uk.tax.incomeTax__income_high")?.currentRate).toBe(45);
    expect(byId.get("uk.tax.incomeTax__income_middle")?.currentRate).toBe(30);
    expect(byId.get("uk.tax.incomeTax__income_low")?.currentRate).toBe(20);
    const catalogIds = new Set(
      getCatalog("UK")
        .filter((law) => law.kind === "tax")
        .map((law) => law.id)
    );
    expect(levers.every((lever) => catalogIds.has(lever.id))).toBe(true);
  });
});
