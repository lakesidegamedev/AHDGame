import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/maintenanceStatus", () => ({
  getCachedMaintenanceStatus: async () => ({ mode: "off", enabled: false }),
  isMaintenanceBypassPath: () => false,
}));
vi.mock("@/lib/publicViewing", () => ({
  getCachedPublicViewingMode: async () => true,
  isPublicApiReadBypassPath: () => false,
}));
vi.mock("@/lib/auth/characterGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/characterGate")>();
  return { ...actual, isCharacterGatedPath: () => false };
});

import { NextRequest } from "next/server";
import { proxy } from "./proxy";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { mintSupportPreviewToken, READ_ONLY_PREVIEW_CODE } from "@/lib/auth/supportPreview";

afterEach(() => vi.clearAllMocks());

async function previewCookie(): Promise<string> {
  const minted = await mintSupportPreviewToken({
    user: { _id: new ObjectId(), email: "p@example.com", username: "player1" },
    actor: "staff-bot",
    ticketNumber: 12,
  });
  return minted.token;
}

describe("proxy read-only support preview gate", () => {
  it("blocks API mutations, Server Action POSTs, and admin GETs with 403", async () => {
    const token = await previewCookie();
    for (const [method, path] of [
      ["POST", "/api/actions"],
      ["PATCH", "/api/settings/theme"],
      ["DELETE", "/api/notifications/1"],
      ["POST", "/profile"],
      ["GET", "/api/admin/users"],
    ] as const) {
      const req = new NextRequest(new URL(`https://ahousedividedgame.com${path}`), { method });
      req.cookies.set(AUTH_COOKIE_NAME, token);
      const res = await proxy(req);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect((await res.json()).code).toBe(READ_ONLY_PREVIEW_CODE);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("x-read-only-preview")).toBe("1");
    }
  });

  it("keeps mail and settings shut for a seat preview", async () => {
    const { token } = await mintSupportPreviewToken({
      user: { _id: new ObjectId(), email: "p@example.com", username: "player1" },
      actor: "staff-bot",
    });
    for (const [path, status] of [
      ["/api/mail", 403],
      ["/settings", 403],
      ["/api/auth/me", 200],
    ] as const) {
      const req = new NextRequest(new URL(`https://ahousedividedgame.com${path}`));
      req.cookies.set(AUTH_COOKIE_NAME, token);
      expect((await proxy(req)).status, path).toBe(status);
    }
  });

  it("allows GET reads and stamps private no-store headers", async () => {
    const token = await previewCookie();
    const apiReq = new NextRequest(new URL("https://ahousedividedgame.com/api/auth/me"), {
      method: "GET",
    });
    apiReq.cookies.set(AUTH_COOKIE_NAME, token);
    const apiRes = await proxy(apiReq);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("cache-control")).toBe("private, no-store");
    expect(apiRes.headers.get("x-read-only-preview")).toBe("1");

    const logoutReq = new NextRequest(new URL("https://ahousedividedgame.com/api/auth/logout"), {
      method: "POST",
    });
    logoutReq.cookies.set(AUTH_COOKIE_NAME, token);
    const logoutRes = await proxy(logoutReq);
    expect(logoutRes.status).toBe(200);
  });
});
