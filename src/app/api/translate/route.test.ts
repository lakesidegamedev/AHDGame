import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { durableRateLimit } from "@/lib/api/rateLimit.mongo";
import { getDb } from "@/lib/mongodb";
import { translateTexts } from "@/lib/translation/service";
import { POST } from "./route";

vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
}));

vi.mock("@/lib/api/rateLimit.mongo", () => ({
  durableRateLimit: vi.fn(),
}));

vi.mock("@/lib/api/rateLimit", () => ({
  rateLimitResponse: vi.fn((retryAfter?: number) =>
    NextResponse.json({ error: "Rate limited", code: "rate_limited", retryAfter }, { status: 429 })
  ),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/translation/service", () => ({
  translateTexts: vi.fn(),
}));

describe("POST /api/translate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-123" } as never,
    });
    vi.mocked(durableRateLimit).mockResolvedValue({
      ok: true,
      limit: 20,
      remaining: 19,
      resetAt: Date.now() + 60_000,
    });
    vi.mocked(getDb).mockResolvedValue({} as never);
  });

  it("rejects unauthenticated requests", async () => {
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, { status: 401 }),
    });

    const res = await POST(
      new Request("http://localhost/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: ["Hallo"], targetLocale: "en" }),
      })
    );

    expect(res.status).toBe(401);
  });

  it("enforces per-user rate limit", async () => {
    vi.mocked(durableRateLimit).mockResolvedValue({
      ok: false,
      limit: 20,
      remaining: 0,
      resetAt: Date.now() + 10_000,
      retryAfter: 10,
    });

    const res = await POST(
      new Request("http://localhost/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: ["Hallo"], targetLocale: "en" }),
      })
    );

    expect(durableRateLimit).toHaveBeenCalledWith("translate:user:user-123", 20, 60_000);
    expect(res.status).toBe(429);
  });

  it("validates request payload and returns coded 400 on invalid input", async () => {
    const res = await POST(
      new Request("http://localhost/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: [], targetLocale: "en" }),
      })
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBeTruthy();
  });

  it("translates texts and returns results", async () => {
    vi.mocked(translateTexts).mockResolvedValue([
      {
        originalText: "Wir brauchen Reformen",
        translatedText: "We need reforms",
        detectedLanguage: "de",
        detectedLanguageName: "German",
        alreadyInTarget: false,
        translated: true,
      },
    ]);

    const res = await POST(
      new Request("http://localhost/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: ["Wir brauchen Reformen"], targetLocale: "en" }),
      })
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: Array<{ translatedText: string }> };
    expect(body.results[0].translatedText).toBe("We need reforms");
  });
});
