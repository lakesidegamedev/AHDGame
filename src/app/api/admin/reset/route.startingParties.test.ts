import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reset: vi.fn(),
  db: vi.fn(),
  admin: vi.fn(),
  clearCookie: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ clearAuthCookie: mocks.clearCookie }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.db }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: mocks.admin }));
vi.mock("@/lib/api/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/errors")>()),
  handleRouteError: (error: Error) => new Response(error.message, { status: 500 }),
}));
vi.mock("@/lib/admin/resetAndBootstrapGameWorld", () => ({
  resetAndBootstrapGameWorld: mocks.reset,
}));
vi.mock("@/lib/seeds/presetSelector", async (original) => ({
  ...(await original<typeof import("@/lib/seeds/presetSelector")>()),
  isKnownPreset: (preset: string) =>
    ["2027-default", "1991-default", "2019-default", "2019-no-parties"].includes(preset),
}));

import { POST } from "./route";

function request(preset: string, stream: boolean, body: Record<string, unknown>) {
  return new Request(
    `http://localhost/api/admin/reset?preset=${preset}${stream ? "&stream=1" : ""}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmUnfinishedEra: true, ...body }),
    }
  );
}

describe("admin reset starting parties", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.admin.mockResolvedValue({ ok: true, admin: { username: "admin" } });
    mocks.db.mockResolvedValue({});
    mocks.reset.mockResolvedValue({ reset: { success: true, details: {} }, logs: [] });
  });

  for (const stream of [false, true]) {
    it.each(["default", "no-npps", "none"])(
      `accepts 2027 %s (${stream ? "stream" : "JSON"})`,
      async (startingParties) => {
        const res = await POST(
          request("2027-default", stream, { bootstrap: true, startingParties })
        );
        expect(res.status).toBe(200);
        await res.text();
        expect(mocks.reset).toHaveBeenCalledWith(
          expect.objectContaining({ preset: "2027-default", startingParties })
        );
      }
    );
    it(`rejects No NPPs on another era (${stream ? "stream" : "JSON"})`, async () => {
      expect(
        (await POST(request("1991-default", stream, { startingParties: "no-npps" }))).status
      ).toBe(400);
      expect(mocks.db).not.toHaveBeenCalled();
    });
    it(`passes the no-parties choice with the 1991 data preset (${stream ? "stream" : "JSON"})`, async () => {
      const res = await POST(
        request("1991-default", stream, { bootstrap: true, startingParties: "none" })
      );
      expect(res.status).toBe(200);
      await res.text();
      expect(mocks.reset).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: "1991-default",
          startingParties: "none",
          mode: "historical",
          seedOnly: false,
        })
      );
    });

    it(`rejects an unsupported no-parties preset before database access (${stream ? "stream" : "JSON"})`, async () => {
      const res = await POST(request("2019-default", stream, { startingParties: "none" }));
      expect(res.status).toBe(400);
      expect(mocks.db).not.toHaveBeenCalled();
      expect(mocks.reset).not.toHaveBeenCalled();
    });

    it(`keeps omitted options on the existing historical path (${stream ? "stream" : "JSON"})`, async () => {
      const res = await POST(request("1991-default", stream, { bootstrap: true }));
      expect(res.status).toBe(200);
      await res.text();
      expect(mocks.reset).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: "1991-default",
          startingParties: undefined,
          mode: "historical",
        })
      );
    });

    it(`returns blocked readiness and failing checks (${stream ? "stream" : "JSON"})`, async () => {
      const readiness = {
        status: "blocked",
        criticalChecks: [{ id: "partyRoster.RU" }],
        baselineCaptured: false,
      };
      mocks.reset.mockResolvedValue({
        reset: { success: true, details: {} },
        logs: [],
        status: "partial",
        readiness,
      });
      const response = await POST(request("1991-default", stream, { bootstrap: true }));
      const text = await response.text();
      const payload = stream ? JSON.parse(text.trim().slice(6)).data : JSON.parse(text);
      expect(payload.resetStatus).toBe("partial");
      expect(payload.readiness).toEqual(readiness);
    });

    it(`validates the starting-party value (${stream ? "stream" : "JSON"})`, async () => {
      const res = await POST(request("1991-default", stream, { startingParties: "anything" }));
      expect(res.status).toBe(400);
      expect(mocks.reset).not.toHaveBeenCalled();
    });
  }
});
