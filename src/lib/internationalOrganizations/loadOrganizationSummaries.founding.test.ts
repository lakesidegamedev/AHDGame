import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("loadOrganizationSummaries — founding-year visibility", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    // Default: every org-related collection empty (MockDb find().toArray() → []).
  });

  function gameState(gs: object | null) {
    db.collection("gameState").findOne.mockResolvedValue(gs);
  }

  it("shows the Community until the actual treaty state changes, even after 1993", async () => {
    const { loadOrganizationSummaries } = await import("./service");
    gameState({
      currentYear: 1995,
      preset: "1991-default",
      europeanIntegration: {
        stage: "community",
        source: "historical-seed",
        establishedTurn: 1,
        ratifications: {},
      },
    });
    const community = (await loadOrganizationSummaries(db as unknown as Db)).find(
      (org) => org.id === "EU"
    );
    expect(community?.def.name).toBe("European Economic Community");
    gameState({
      currentYear: 1995,
      preset: "1991-default",
      europeanIntegration: {
        stage: "union",
        source: "ratified-treaty",
        establishedTurn: 1,
        treatyEffectiveTurn: 150,
        ratifications: {},
      },
    });
    const union = (await loadOrganizationSummaries(db as unknown as Db)).find(
      (org) => org.id === "EU"
    );
    expect(union?.def.name).toBe("European Union");
    expect(union?.id).toBe(community?.id);
  });

  it("hides the EU in a 1979 game before 1993 (Warsaw Pact still in its window)", async () => {
    gameState({ currentYear: 1980, preset: "1979-default" });
    const { loadOrganizationSummaries } = await import("./service");
    const summaries = await loadOrganizationSummaries(db as unknown as Db);
    // COMECON (1949–1991) shares the Warsaw Pact cold-war window — visible in
    // 1980; the Non-Aligned Movement (founded 1961), G7 (1975), and WHO (1948)
    // are in-window there too.
    expect(summaries.map((s) => s.id)).toEqual([
      "NATO",
      "UN",
      "COMMONWEALTH",
      "WARSAW_PACT",
      "NON_ALIGNED",
      "COMECON",
      "G7",
      "WHO",
    ]);
  });

  it("hides an empty Warsaw Pact once past its dissolution year", async () => {
    gameState({ currentYear: 1995, preset: "1979-default" });
    const { loadOrganizationSummaries } = await import("./service");
    const summaries = await loadOrganizationSummaries(db as unknown as Db);
    expect(summaries.map((s) => s.id)).not.toContain("WARSAW_PACT");
    // COMECON dissolved 28 June 1991 — same exclusive dissolvedYear gate.
    expect(summaries.map((s) => s.id)).not.toContain("COMECON");
    expect(summaries.map((s) => s.id)).toContain("EU"); // 1993 ≤ 1995
  });

  it("a leadership row alone no longer keeps an out-of-window org visible", async () => {
    gameState({ currentYear: 1980, preset: "1979-default" });
    db.collection("organizationLeadership").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ organizationId: "EU" }]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    const { loadOrganizationSummaries } = await import("./service");
    const summaries = await loadOrganizationSummaries(db as unknown as Db);
    expect(summaries.map((s) => s.id)).not.toContain("EU");
  });

  it("member presence keeps an out-of-window org visible (no forced history)", async () => {
    gameState({ currentYear: 1980, preset: "1979-default" });
    db.collection("organizationMemberships").find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { organizationId: "EU", countryId: "DE", status: "active", joinedTurn: 5 },
        ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    const { loadOrganizationSummaries } = await import("./service");
    const summaries = await loadOrganizationSummaries(db as unknown as Db);
    expect(summaries.map((s) => s.id)).toContain("EU");
  });

  it("shows everything for a legacy gameState (null year)", async () => {
    gameState(null);
    const { loadOrganizationSummaries } = await import("./service");
    const summaries = await loadOrganizationSummaries(db as unknown as Db);
    expect(summaries.map((s) => s.id)).toEqual([
      "EU",
      "NATO",
      "UN",
      "COMMONWEALTH",
      "WARSAW_PACT",
      "NON_ALIGNED",
      "COMECON",
      "CRITICAL_MINERALS_CLUB",
      "CLIMATE_ADAPTATION_PACT",
      "AI_SAFETY_ACCORD",
      "ARCTIC_AGREEMENT",
      "SPACE_TRAFFIC_RULES",
      "G7",
      "BRICS",
      "SCO",
      "G20",
      "WTO",
      "WHO",
      "REFUGEE_COMPACT",
      "PARIS_ACCORD",
    ]);
  });
});
