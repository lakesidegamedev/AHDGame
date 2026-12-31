import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { SignJWT } from "jose";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));

import { getJwtSecret, verifyAuthToken } from "@/lib/auth";
import {
  isReadOnlyPreviewBlocked,
  mintSupportPreviewToken,
  verifySupportPreviewServiceAuth,
} from "./supportPreview";

afterEach(() => vi.unstubAllEnvs());

describe("supportPreview helpers", () => {
  it("fails closed when SUPPORT_PREVIEW_TOKEN is unset or too short", () => {
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", "");
    expect(verifySupportPreviewServiceAuth(new Request("https://example.com"))).toBe(
      "unconfigured"
    );
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", "too-short");
    expect(verifySupportPreviewServiceAuth(new Request("https://example.com"))).toBe(
      "unconfigured"
    );
  });

  it("verifies bearer auth with constant-time comparison", () => {
    const token = "a".repeat(40);
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", token);
    expect(
      verifySupportPreviewServiceAuth(
        new Request("https://example.com", { headers: { authorization: `Bearer ${token}` } })
      )
    ).toBe("ok");
    expect(
      verifySupportPreviewServiceAuth(
        new Request("https://example.com", {
          headers: { authorization: `Bearer ${"b".repeat(40)}` },
        })
      )
    ).toBe("unauthorized");
    expect(verifySupportPreviewServiceAuth(new Request("https://example.com"))).toBe(
      "unauthorized"
    );
  });

  it("blocks mutations and admin routes while allowing reads and logout", () => {
    expect(isReadOnlyPreviewBlocked("GET", "/profile")).toBe(false);
    expect(isReadOnlyPreviewBlocked("HEAD", "/api/auth/me")).toBe(false);
    expect(isReadOnlyPreviewBlocked("OPTIONS", "/api/actions")).toBe(false);
    expect(isReadOnlyPreviewBlocked("POST", "/api/auth/logout")).toBe(false);
    expect(isReadOnlyPreviewBlocked("POST", "/api/actions")).toBe(true);
    expect(isReadOnlyPreviewBlocked("PUT", "/api/settings")).toBe(true);
    expect(isReadOnlyPreviewBlocked("PATCH", "/api/profile")).toBe(true);
    expect(isReadOnlyPreviewBlocked("DELETE", "/api/mail/1")).toBe(true);
    expect(isReadOnlyPreviewBlocked("POST", "/profile")).toBe(true);
    expect(isReadOnlyPreviewBlocked("GET", "/api/admin/users")).toBe(true);
    expect(isReadOnlyPreviewBlocked("GET", "/api/admin")).toBe(true);
    expect(isReadOnlyPreviewBlocked("GET", "/api/ADMIN/stats")).toBe(true);
  });

  it("hides private pages from a seat preview only", () => {
    for (const path of ["/api/mail", "/api/mail/sent", "/notifications", "/settings", "/control"]) {
      expect(isReadOnlyPreviewBlocked("GET", path, true), path).toBe(true);
      expect(isReadOnlyPreviewBlocked("GET", path), path).toBe(false);
    }
    for (const path of ["/api/auth/me", "/api/client-nav", "/api/client-flags", "/congress"]) {
      expect(isReadOnlyPreviewBlocked("GET", path, true), path).toBe(false);
    }
    expect(isReadOnlyPreviewBlocked("GET", "/api/auth/account-fields", true)).toBe(true);
    expect(isReadOnlyPreviewBlocked("POST", "/api/actions", true)).toBe(true);
  });

  it("mints a clamped read-only JWT verified by verifyAuthToken", async () => {
    const userId = new ObjectId();
    const minted = await mintSupportPreviewToken({
      user: { _id: userId, email: "p@example.com", username: "player1" },
      actor: "staff-bot",
      ticketNumber: 42,
      ttlSeconds: 9999,
    });
    expect(minted.ttlSeconds).toBe(600);
    const payload = await verifyAuthToken(minted.token);
    expect(payload?.userId).toBe(userId.toString());
    expect(payload?.role).toBe("player");
    expect(payload?.isAdmin).toBe(false);
    expect(payload?.readOnlyPreview).toBe(true);
    expect(payload?.previewActor).toBe("staff-bot");
    expect(payload?.previewTicket).toBe(42);
  });

  it("rejects readOnlyPreview tokens with lifetime exceeding 600s", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      userId: new ObjectId().toString(),
      email: "p@example.com",
      username: "player1",
      role: "player",
      isAdmin: false,
      readOnlyPreview: true,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 601)
      .sign(getJwtSecret());
    expect(await verifyAuthToken(token)).toBeNull();
  });
});
