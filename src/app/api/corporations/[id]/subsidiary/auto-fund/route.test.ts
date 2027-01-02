import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { POST } from "./route";
import { setParentAutoFund } from "@/lib/corporations/subsidiaries/commands/setParentAutoFund";

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: async () => ({
    ok: true,
    user: { userId: new ObjectId().toString(), activeCharacterId: null },
  }),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: async () => ({ ok: true, corporation: {} }),
}));
vi.mock("@/lib/corporations/subsidiaries/commands/setParentAutoFund", () => ({
  setParentAutoFund: vi.fn(async () => ({ ok: true, parentAutoFund: { enabled: true } })),
}));

const request = (body: Record<string, unknown>) =>
  POST(
    new Request("http://localhost/auto-fund", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: new ObjectId().toString() }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe("subsidiary auto-fund settings route", () => {
  it("passes a valid fixed rule to the command", async () => {
    const res = await request({
      enabled: true,
      mode: "fixed",
      fixedAmount: 500,
      keepOutOfDebt: true,
    });
    expect(res.status).toBe(200);
    expect(setParentAutoFund).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        enabled: true,
        mode: "fixed",
        fixedAmount: 500,
        keepOutOfDebt: true,
      })
    );
  });

  it("passes a valid profit-share rule to the command", async () => {
    const res = await request({ enabled: true, mode: "profitShare", profitSharePct: 25 });
    expect(res.status).toBe(200);
    expect(setParentAutoFund).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: "profitShare", profitSharePct: 25 })
    );
  });

  it.each([
    [{ enabled: true, mode: "fixed" }],
    [{ enabled: true, mode: "profitShare" }],
    [{ enabled: true, mode: "weekly", fixedAmount: 5 }],
    [{ enabled: "yes", mode: "fixed", fixedAmount: 5 }],
    [{ mode: "fixed", fixedAmount: 5 }],
  ])("rejects an invalid body %s", async (body) => {
    expect((await request(body)).status).toBe(400);
    expect(setParentAutoFund).not.toHaveBeenCalled();
  });
});
