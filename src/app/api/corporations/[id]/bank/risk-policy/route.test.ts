import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeoOrDirectingParent: vi.fn(),
}));
vi.mock("@/lib/banking/policy", () => ({
  loadBankingPolicy: vi.fn().mockResolvedValue({ privateBanking: true }),
}));
vi.mock("@/lib/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(420) }));
vi.mock("@/lib/banking/auditEvents", () => ({ emitBankingAuditEvent: vi.fn() }));

import { PUT } from "./route";

const corpId = new ObjectId();

describe("PUT /api/corporations/[id]/bank/risk-policy", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: new ObjectId().toString() },
    } as never);
    const { resolveCorporation, requireCeoOrDirectingParent } =
      await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        name: "First Bank",
        bankCharter: { status: "active", currency: "USD" },
      },
    } as never);
    vi.mocked(requireCeoOrDirectingParent).mockResolvedValue({ ok: true } as never);
  });

  it("persists a valid risk-tier lending policy for an active bank charter", async () => {
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue({
      collection: () => ({ updateOne }),
    } as unknown as Db);

    const req = new Request(`http://localhost/api/corporations/${corpId}/bank/risk-policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        riskTierPolicy: {
          clean: { spreadAddOnPp: 0, minCoverageMultiplier: 1, collateralCapFactor: 1 },
          priorDefault: {
            spreadAddOnPp: 2.5,
            minCoverageMultiplier: 1.5,
            collateralCapFactor: 0.75,
          },
          activePenalty: { spreadAddOnPp: 6, minCoverageMultiplier: 2.5, collateralCapFactor: 0.5 },
        },
      }),
    });

    const res = await PUT(req, { params: Promise.resolve({ id: corpId.toString() }) });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.riskTierPolicy.priorDefault).toEqual({
      spreadAddOnPp: 2.5,
      minCoverageMultiplier: 1.5,
      collateralCapFactor: 0.75,
    });
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it("rejects out-of-range risk-tier parameters with 400", async () => {
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue({ collection: () => ({}) } as unknown as Db);

    const req = new Request(`http://localhost/api/corporations/${corpId}/bank/risk-policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        riskTierPolicy: {
          clean: { spreadAddOnPp: 50, minCoverageMultiplier: 1, collateralCapFactor: 1 },
          priorDefault: { spreadAddOnPp: 0, minCoverageMultiplier: 1, collateralCapFactor: 1 },
          activePenalty: { spreadAddOnPp: 0, minCoverageMultiplier: 1, collateralCapFactor: 1 },
        },
      }),
    });

    const res = await PUT(req, { params: Promise.resolve({ id: corpId.toString() }) });
    expect(res.status).toBe(400);
  });
});
