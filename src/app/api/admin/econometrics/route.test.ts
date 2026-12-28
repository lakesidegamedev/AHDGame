import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const mockRequireAdmin = vi.fn();

vi.mock("@/lib/api/requireAdmin", () => ({
  requireAdmin: () => mockRequireAdmin(),
}));

describe("/api/admin/econometrics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthorized GET and POST requests", async () => {
    mockRequireAdmin.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const getRes = await GET(new Request("http://localhost/api/admin/econometrics?year=2027"));
    expect(getRes.status).toBe(403);

    const postRes = await POST(
      new Request("http://localhost/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "what_if", channel: "healthcare", proposedHalfSat: 6000 }),
      })
    );
    expect(postRes.status).toBe(403);
  });

  it("returns the Economist Suite payload on GET for admins", async () => {
    mockRequireAdmin.mockResolvedValue({ ok: true, admin: { id: "admin-1" } });
    const res = await GET(
      new Request("http://localhost/api/admin/econometrics?year=2027&countries=US,UK&turns=120")
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.scorecard).toHaveLength(12);
    expect(json.gate).toHaveProperty("passed");
    expect(json.countries).toEqual(["US", "UK"]);
  });

  it("executes what_if, bundle, and hypothesis POST actions and rejects invalid payloads", async () => {
    mockRequireAdmin.mockResolvedValue({ ok: true, admin: { id: "admin-1" } });

    const whatIfRes = await POST(
      new Request("http://localhost/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "what_if", channel: "healthcare", proposedHalfSat: 6500 }),
      })
    );
    expect(whatIfRes.status).toBe(200);
    const whatIfJson = await whatIfRes.json();
    expect(whatIfJson.result.rows).toHaveLength(6);

    const bundleRes = await POST(
      new Request("http://localhost/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bundle",
          countryId: "US",
          year: 2027,
          presetName: "welfare_expansion",
        }),
      })
    );
    expect(bundleRes.status).toBe(200);
    const bundleJson = await bundleRes.json();
    expect(bundleJson.result.lawsChanged).toBeGreaterThan(0);

    const hypRes = await POST(
      new Request("http://localhost/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "hypothesis",
          x: "spending.healthcare.pctGdp",
          y: "healthcare.preventableMortality",
          method: "dose_response",
        }),
      })
    );
    expect(hypRes.status).toBe(200);
    const hypJson = await hypRes.json();
    expect(hypJson.result.n).toBeGreaterThan(0);

    const badRes = await POST(
      new Request("http://localhost/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "what_if", channel: "healthcare", proposedHalfSat: -5 }),
      })
    );
    expect(badRes.status).toBe(400);
  });
});
