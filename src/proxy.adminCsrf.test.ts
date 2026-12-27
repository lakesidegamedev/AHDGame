import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/maintenanceStatus", () => ({
  getCachedMaintenanceStatus: vi.fn(async () => ({ enabled: false, message: null })),
  isMaintenanceBypassPath: vi.fn(() => true),
}));
vi.mock("@/lib/publicViewing", () => ({
  getCachedPublicViewingMode: vi.fn(async () => true),
  isPublicApiReadBypassPath: vi.fn(() => false),
}));
vi.mock("@/lib/vpn/detection", () => ({
  classifyIp: vi.fn(async () => "clean"),
}));

import { AUTH_COOKIE_NAME } from "./lib/authCookieName";
import { proxy } from "./proxy";

function adminWrite(headers: Record<string, string> = {}) {
  return new NextRequest("https://ahousedividedgame.com/api/admin/config/discord", {
    method: "PATCH",
    headers: {
      host: "ahousedividedgame.com",
      ...headers,
    },
  });
}

describe("proxy admin CSRF guard (W3-P1-5)", () => {
  it("allows same-origin mutating admin requests", async () => {
    const res = await proxy(
      adminWrite({
        origin: "https://ahousedividedgame.com",
        "sec-fetch-site": "same-origin",
      })
    );
    expect(res.status).toBe(200);
  });

  it("allows header-less non-browser admin requests", async () => {
    const res = await proxy(adminWrite());
    expect(res.status).toBe(200);
  });

  it("rejects cross-origin Origin on mutating admin requests", async () => {
    const res = await proxy(
      adminWrite({
        origin: "https://evil.example",
      })
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects same-site subdomain requests via Sec-Fetch-Site", async () => {
    const res = await proxy(
      adminWrite({
        "sec-fetch-site": "same-site",
      })
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects cross-site requests via Sec-Fetch-Site", async () => {
    const res = await proxy(
      adminWrite({
        "sec-fetch-site": "cross-site",
      })
    );
    expect(res.status).toBe(403);
  });

  it("rejects Origin: null on mutating admin requests", async () => {
    const res = await proxy(
      adminWrite({
        origin: "null",
      })
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects cookie-authenticated admin writes missing Origin, Referer, and Sec-Fetch-Site", async () => {
    const res = await proxy(
      adminWrite({
        cookie: `${AUTH_COOKIE_NAME}=fake-cookie`,
      })
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
