import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
const { mockGetGameState } = vi.hoisted(() => ({
  mockGetGameState: vi.fn(),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: mockGetGameState,
  getCachedGameStateCore: mockGetGameState,
}));

const corpId = new ObjectId();
const db = createMockDb();

describe("GET /api/corporations/[id]/quarterly-reports", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);
  });

  it("reports nextAutoReportTurn on the next cadence turn after an existing filing", async () => {
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 564 } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        quarterlyReports: [
          { id: "r1", period: "T552", publishedTurn: 552 },
          { id: "r2", period: "T564", publishedTurn: 564 },
        ],
      },
    } as never);

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/quarterly-reports"), {
      params: Promise.resolve({ id: String(corpId) }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reports: Array<{ id: string }>;
      nextAutoReportTurn: number | null;
      autoReportDue: boolean;
    };
    expect(body.reports.map((r) => r.id)).toEqual(["r2", "r1"]);
    expect(body.autoReportDue).toBe(false);
    expect(body.nextAutoReportTurn).toBe(576);
  });

  it("marks autoReportDue when the current cadence turn has no filing yet", async () => {
    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 564 } as never);
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        quarterlyReports: [{ id: "r1", period: "T552", publishedTurn: 552 }],
      },
    } as never);

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/quarterly-reports"), {
      params: Promise.resolve({ id: String(corpId) }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      nextAutoReportTurn: number | null;
      autoReportDue: boolean;
    };
    expect(body.autoReportDue).toBe(true);
    expect(body.nextAutoReportTurn).toBe(564);
  });
});
