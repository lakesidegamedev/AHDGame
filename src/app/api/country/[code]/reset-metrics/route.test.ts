import { describe, expect, it, vi } from "vitest";
import { familyResponseProfile } from "@/lib/resetLegislation/rules/familyMetricEffects";
import { buildOpeningMetricSnapshots1991 } from "@/lib/resetMetrics/seedOpening1991";
import { createMockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { primaryMetrics } from "@/lib/resetMetrics/catalog";
import { resetMetricConditionScore } from "@/lib/resetMetrics/conditionScore";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn().mockResolvedValue({
    collection: () => ({
      findOne: vi.fn().mockResolvedValue(null),
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
    }),
  }),
}));
vi.mock("@/lib/resetMetrics/readBoard", () => ({ readResetMetricBoard: vi.fn() }));
vi.mock("@/lib/resetMetrics/readNationalRollup", () => ({
  readNationalMetricRollup: vi.fn(),
}));
vi.mock("@/lib/resetMetrics/readGovernanceStyle", () => ({
  readResetGovernanceStyle: vi.fn().mockResolvedValue(null),
}));

const lawStrength = (familyId: string) => familyResponseProfile(familyId)!.primaryResponse[2]!;

describe("v2 metrics API", () => {
  it.each(
    [1953, 1979, 1991, 1999, 2007, 2019, 2023, 2027].flatMap((year) =>
      ["national", "CA"].map((region) => ({ year, region }))
    )
  )("scores $region against the $year world calendar", async ({ year, region }) => {
    const { getDb } = await import("@/lib/mongodb");
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { readResetMetricBoard: readActualBoard } = await vi.importActual<
      typeof import("@/lib/resetMetrics/readBoard")
    >("@/lib/resetMetrics/readBoard");
    const { readNationalMetricRollup } = await import("@/lib/resetMetrics/readNationalRollup");
    const { readResetGovernanceStyle } = await import("@/lib/resetMetrics/readGovernanceStyle");
    const { GET } = await import("./route");
    const db = createMockDb();
    const board = buildOpeningMetricSnapshots1991("world", 1).find(
      (b) => b._id === `US:${region}`
    )!;
    const observations = buildOpeningMetricSnapshots1991("world", 1).find(
      (b) => b._id === "US:CA"
    )!.observations;
    observations["20"] = { ...observations["20"]!, value: 77.5 };
    if (region !== "national") board.observations = observations;
    db.collection("gameState").findOne.mockResolvedValue({
      currentTurn: 1,
      currentYear: year,
      startingYear: year,
      preset: `${year}-default`,
      metricsSystemVersion: "v2",
      resetWorldId: "world",
      resetVersionSeeds: {
        metrics: {
          worldId: "world",
          revision: RESET_V2_SEED_REVISION.metrics,
          sourceTurn: 1,
          completedAt: "2026-11-12T00:00:00.000Z",
          verificationHash: "verified",
        },
      },
    });
    db.collection("resetMetricSnapshots").findOne.mockResolvedValue(board);
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(readResetMetricBoard).mockImplementation(readActualBoard);
    vi.mocked(readNationalMetricRollup).mockResolvedValue({
      ...observations,
      ...board.observations,
    });
    const response = await GET(
      new Request(
        `http://localhost/api/country/US/reset-metrics${region === "national" ? "" : `?region=${region}`}`
      ),
      { params: Promise.resolve({ code: "US" }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    const life = payload.metrics.find((m: { id: string }) => m.id === "20");
    const expected = resetMetricConditionScore(
      primaryMetrics.find((m) => m.id === "20")!,
      77.5,
      "US",
      year
    );
    expect(life.conditionScore).toBeCloseTo(expected!);
    if (year === 2027) expect(life.conditionScore).toBeCloseTo(43.206349);
    expect(readResetGovernanceStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ conditionScores: expect.objectContaining({ "20": expected }) })
    );
  });

  it("serves adopted units without applying an incompatible legacy income or housing score", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { GET } = await import("./route");
    const db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const board = buildOpeningMetricSnapshots1991("world", 1).find((b) => b._id === "US:CA")!;
    board.observations["24"] = {
      ...board.observations["24"]!,
      value: 40,
      definitionVersion: 2,
      unit: "% disposable income spent on housing",
    };
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "ready", board, year: 1991 });
    const response = await GET(
      new Request("http://localhost/api/country/us/reset-metrics?region=CA"),
      { params: Promise.resolve({ code: "us" }) }
    );
    const payload = await response.json();
    expect(payload.metrics.find((m: { id: string }) => m.id === "24")).toMatchObject({
      unit: "% disposable income spent on housing",
      conditionScore: null,
    });
  });
  it("uses the same dated funding evidence as the turn, rather than granting a missing settlement full effect", async () => {
    const { getDb } = await import("@/lib/mongodb");
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { GET } = await import("./route");
    const db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const board = buildOpeningMetricSnapshots1991("world", 1).find((b) => b._id === "US:CA")!;
    board.asOfTurn = 10;
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "ready", board, year: 1991 });
    const program = {
      _id: "law",
      country: "US",
      scope: "regional",
      regionId: "CA",
      familyId: "L25",
      choice: "center",
      titleSnapshot: "Road funding",
      fundingAccountId: "regional_budget",
      effectiveTurn: 2,
      annualAgencyAllocation: 100,
      primaryMetricEffects: [{ metricId: "26", favorableNormalizedPoints: lawStrength("L25") }],
    };
    db.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([program]),
    });
    const read = async () => {
      const response = await GET(
        new Request("http://localhost/api/country/us/reset-metrics?region=CA"),
        { params: Promise.resolve({ code: "us" }) }
      );
      expect(response.status).toBe(200);
      return (await response.json()).metrics.find((m: { id: string }) => m.id === "26")
        .legislativeEffect;
    };
    expect(await read()).toBeNull();
    const paid = {
      _id: "CA",
      countryId: "US",
      regionalProgramSettlements: {
        law: { implementationFactor: 1, lastSettledTurn: 9, validThroughTurn: 9 },
      },
    };
    db.collection("stateBudgets").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([paid]),
    });
    expect(await read()).toBeNull();
    paid.regionalProgramSettlements.law.validThroughTurn = 10;
    expect(await read()).toMatchObject({ favorableNormalizedPoints: lawStrength("L25") });
    const second = {
      ...program,
      _id: "other",
      // A family no longer in the catalog keeps the strength stored on its program.
      familyId: "retired-family",
      primaryMetricEffects: [{ metricId: "26", favorableNormalizedPoints: -0.2 }],
    };
    db.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([program, second]),
    });
    Object.assign(paid.regionalProgramSettlements, {
      law: { ...paid.regionalProgramSettlements.law, metricEffectMultiplier: 1.25 },
      other: { implementationFactor: 1, lastSettledTurn: 10 },
    });
    const effect = await read();
    expect(new Set(effect.contributingPrograms).size).toBe(2);
    second.effectiveTurn = 11;
    const roads = await read();
    expect(roads.favorableNormalizedPoints).toBeCloseTo(lawStrength("L25") * 1.25);
    program.effectiveTurn = 11;
    second.effectiveTurn = 2;
    const transit = await read();
    expect(transit.favorableNormalizedPoints).toBe(-0.2);
    expect(roads.favorableNormalizedPoints + transit.favorableNormalizedPoints).toBeCloseTo(
      effect.favorableNormalizedPoints
    );
    second.effectiveTurn = 11;
    expect(await read()).toBeNull();
  });
  it("does not expose a staged or unavailable board as live data", async () => {
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { GET } = await import("./route");
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "not_enabled" });
    const request = new Request("http://localhost/api/country/us/reset-metrics");
    const context = { params: Promise.resolve({ code: "us" }) };
    expect((await GET(request, context)).status).toBe(409);
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "stale" });
    const stale = await GET(request, context);
    expect(stale.status).toBe(503);
    expect((await stale.json()).reason).toBe("stale");
  });

  it("returns all 58 national primaries with descriptions and source labels", async () => {
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { readNationalMetricRollup } = await import("@/lib/resetMetrics/readNationalRollup");
    const boards = buildOpeningMetricSnapshots1991("world-test", 1);
    const board = boards.find((row) => row._id === "US:national")!;
    const regional = boards.find((row) => row.countryId === "US" && row.scope === "regional")!;
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "ready", board, year: 1991 });
    vi.mocked(readNationalMetricRollup).mockResolvedValue({
      ...regional.observations,
      ...board.observations,
    });
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/country/us/reset-metrics"), {
      params: Promise.resolve({ code: "us" }),
    });
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(payload.metrics).toHaveLength(58);
    expect(payload).toHaveProperty("governanceStyle", null);
    expect(payload.metrics[0]).toMatchObject({
      description: expect.any(String),
      observation: { source: expect.any(String), owner: expect.any(String), lastUpdatedTurn: 1 },
      refresh: "1",
      conditionScore: expect.any(Number),
    });
  });

  it("fails closed when the regional national rollup is incomplete", async () => {
    const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
    const { readNationalMetricRollup } = await import("@/lib/resetMetrics/readNationalRollup");
    const board = buildOpeningMetricSnapshots1991("world-test", 1).find(
      (row) => row._id === "US:national"
    )!;
    vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "ready", board, year: 1991 });
    vi.mocked(readNationalMetricRollup).mockResolvedValue(null);
    const { GET } = await import("./route");
    const response = await GET(new Request("http://localhost/api/country/us/reset-metrics"), {
      params: Promise.resolve({ code: "us" }),
    });
    expect(response.status).toBe(503);
    expect((await response.json()).reason).toBe("regional_rollup");
  });
});

it("reports zero net change for fully delivered opening laws and normalizes legacy unit labels", async () => {
  const { getDb } = await import("@/lib/mongodb");
  const { readResetMetricBoard } = await import("@/lib/resetMetrics/readBoard");
  const delivery = await import("@/lib/resetMetrics/loadLawDelivery");
  const { GET } = await import("./route");
  const db = createMockDb();
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const board = buildOpeningMetricSnapshots1991("world", 1).find((b) => b._id === "US:CA")!;
  board.asOfTurn = 10;
  board.observations["18"]!.unit = "treatment-delay index, later median days";
  vi.mocked(readResetMetricBoard).mockResolvedValue({ status: "ready", board, year: 2027 });
  const law = {
    _id: "opening",
    country: "US",
    scope: "national" as const,
    familyId: "L16",
    fundingAccountId: "health",
    effectiveTurn: 1,
    primaryMetricEffects: [{ metricId: "16", favorableNormalizedPoints: 1.31 }],
  };
  const spy = vi.spyOn(delivery, "loadMetricLawDelivery").mockResolvedValue({
    programs: [law],
    opening: [law],
    settlements: new Map([[law._id, { implementationFactor: 1, lastSettledTurn: 10 }]]),
  });
  try {
    const response = await GET(
      new Request("http://localhost/api/country/us/reset-metrics?region=CA"),
      { params: Promise.resolve({ code: "us" }) }
    );
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.metrics.find((m: { id: string }) => m.id === "16")).toMatchObject({
      legislativeEffect: null,
      policyPressure: { grossLaw: 1.31, openingLaw: 1.31, netLaw: 0, cabinet: 0, combined: 0 },
    });
    expect(payload.metrics.find((m: { id: string }) => m.id === "18").unit).toContain(
      "treatment-delay index (20 is the typical wait"
    );
  } finally {
    spy.mockRestore();
  }
});
