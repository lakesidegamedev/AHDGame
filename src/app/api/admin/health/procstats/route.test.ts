import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));

describe("GET /api/admin/health/procstats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects non-admin callers", async () => {
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    } as never);

    const { GET } = await import("./route");
    const response = await GET();

    expect(response.status).toBe(403);
  });

  it("returns runtime memory and floor status with no-store headers", async () => {
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { userId: "admin-1", username: "admin" },
    } as never);

    const { GET } = await import("./route");
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, no-transform");
    expect(body.memory.rssMb).toBeGreaterThan(0);
    expect(body.memory.heapUsedMb).toBeGreaterThan(0);
    expect(body.floor.targetRssMb).toBe(512);
    expect(["ok", "above-target", "over-ceiling"]).toContain(body.budget.status);
  });
});
