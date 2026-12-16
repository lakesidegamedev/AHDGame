import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET, PATCH } from "./route";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/api/requireAdmin", () => ({
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/adminLog", () => ({
  createAdminLog: vi.fn(),
}));

describe("/api/admin/config/inflation-regime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("GET returns both flags defaulting to false and reflects stored values", async () => {
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { username: "admin" },
    } as never);
    const findOne = vi.fn().mockResolvedValueOnce({ _id: "default" }).mockResolvedValueOnce({
      _id: "default",
      inflationRegimeV2Enabled: true,
      consumerInflationExpectationsEnabled: true,
    });
    vi.mocked(getDb).mockResolvedValue({
      collection: () => ({ findOne }),
    } as never);

    const resOff = await GET();
    expect(resOff.status).toBe(200);
    expect(await resOff.json()).toEqual({ enabled: false, consumerExpectationsEnabled: false });

    const resOn = await GET();
    expect(resOn.status).toBe(200);
    expect(await resOn.json()).toEqual({ enabled: true, consumerExpectationsEnabled: true });
  });

  it("PATCH updates consumerInflationExpectationsEnabled and logs admin action", async () => {
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    const { getDb } = await import("@/lib/mongodb");
    const { createAdminLog } = await import("@/lib/adminLog");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { username: "chair-admin" },
    } as never);
    const updateOne = vi.fn().mockResolvedValue({ acknowledged: true });
    const findOne = vi.fn().mockResolvedValue({
      _id: "default",
      inflationRegimeV2Enabled: true,
      consumerInflationExpectationsEnabled: true,
    });
    vi.mocked(getDb).mockResolvedValue({
      collection: () => ({ updateOne, findOne }),
    } as never);

    const res = await PATCH(
      new Request("http://localhost/api/admin/config/inflation-regime", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consumerExpectationsEnabled: true }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      enabled: true,
      consumerExpectationsEnabled: true,
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "default" },
      { $set: { consumerInflationExpectationsEnabled: true } },
      { upsert: true }
    );
    expect(createAdminLog).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "system",
        action: "consumer_inflation_expectations_enabled",
        adminUsername: "chair-admin",
      })
    );
  });

  it("PATCH rejects empty or non-boolean payloads with 400", async () => {
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { username: "admin" },
    } as never);

    const emptyRes = await PATCH(
      new Request("http://localhost/api/admin/config/inflation-regime", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(emptyRes.status).toBe(400);

    const badRes = await PATCH(
      new Request("http://localhost/api/admin/config/inflation-regime", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consumerExpectationsEnabled: "yes" }),
      })
    );
    expect(badRes.status).toBe(400);
  });
});
