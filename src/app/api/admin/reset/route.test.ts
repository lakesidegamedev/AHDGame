import { describe, it, expect, vi, beforeEach } from "vitest";
import { isKnownPreset } from "@/lib/seeds/presetSelector";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getDb: vi.fn(),
  resetAndBootstrapGameWorld: vi.fn(),
}));

vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/admin/resetAndBootstrapGameWorld", () => ({
  resetAndBootstrapGameWorld: mocks.resetAndBootstrapGameWorld,
}));
vi.mock("@/lib/auth", () => ({ clearAuthCookie: vi.fn() }));

describe("reset preset guard", () => {
  it("isKnownPreset accepts all valid preset strings", () => {
    for (const p of [
      "1979-default",
      "1991-default",
      "1999-default",
      "2007-default",
      "2019-default",
      "2023-default",
      "2027-default",
      "empty",
      "2019-no-parties",
    ]) {
      expect(isKnownPreset(p)).toBe(true);
    }
  });

  it("isKnownPreset rejects unknown strings", () => {
    for (const p of ["", "custom", "1991", "2024-default", "1991-defualt"]) {
      expect(isKnownPreset(p)).toBe(false);
    }
  });
});

describe("streaming reset route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue({
      ok: true,
      admin: { username: "owner", userId: "507f1f77bcf86cd799439011" },
    });
    mocks.getDb.mockResolvedValue({});
    mocks.resetAndBootstrapGameWorld.mockResolvedValue({
      reset: { details: {} },
      logs: ["done"],
      status: "completed",
      readiness: { status: "ready", criticalChecks: [] },
    });
  });

  it("passes regionMode rp through to resetAndBootstrapGameWorld when streaming", async () => {
    const { POST } = await import("./route");
    const request = new Request(
      "https://world.ahousedividedgame.com/api/admin/reset?preset=2027-default&stream=1",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bootstrap: true, mode: "historical", rpMode: true }),
      }
    );

    const response = await POST(request);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"regionMode":"rp"');
    expect(mocks.resetAndBootstrapGameWorld).toHaveBeenCalledTimes(1);
    expect(mocks.resetAndBootstrapGameWorld.mock.calls[0]?.[0]).toMatchObject({
      preset: "2027-default",
      mode: "historical",
      regionMode: "rp",
      seedOnly: false,
    });
  });

  it.each(["", "&stream=1"])(
    "refuses an unfinished era until it is confirmed (%s)",
    async (extra) => {
      const { POST } = await import("./route");
      const send = (body: Record<string, unknown>) =>
        POST(
          new Request(`https://example.com/api/admin/reset?preset=1991-default${extra}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ bootstrap: true, ...body }),
          })
        );

      const refused = await send({});
      expect(refused.status).toBe(409);
      expect(await refused.text()).toContain("of 20 core countries");
      expect(mocks.resetAndBootstrapGameWorld).not.toHaveBeenCalled();

      const allowed = await send({ confirmUnfinishedEra: true });
      expect(allowed.status).toBe(200);
      await allowed.text();
      expect(mocks.resetAndBootstrapGameWorld).toHaveBeenCalledTimes(1);
    }
  );
});
