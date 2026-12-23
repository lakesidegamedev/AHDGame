import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  ticketFindOne: vi.fn(),
  userFindOne: vi.fn(),
  auditInsertOne: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/db/repositories/tickets", () => ({
  ticketsCollection: () => ({ findOne: mocks.ticketFindOne }),
}));
vi.mock("@/lib/db/repositories/users", () => ({
  usersCollection: () => ({ findOne: mocks.userFindOne }),
}));
vi.mock("@/lib/db/repositories/adminLogs", () => ({
  adminLogsCollection: () => ({ insertOne: mocks.auditInsertOne }),
}));

import { POST } from "./route";
import { verifyAuthToken } from "@/lib/auth";

const SERVICE_TOKEN = "s".repeat(48);

function req(body: unknown, authHeader?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authHeader) headers.authorization = authHeader;
  return new Request("https://ahousedividedgame.com/api/admin/support-preview", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/admin/support-preview", () => {
  it("returns 503 when unconfigured and 401 when bearer is invalid", async () => {
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", "");
    expect((await POST(req({ ticketNumber: 7, actor: "bot" }))).status).toBe(503);

    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", SERVICE_TOKEN);
    expect((await POST(req({ ticketNumber: 7, actor: "bot" }, "Bearer wrong"))).status).toBe(401);
  });

  it("returns 404 when ticket or linked user is missing and 409 when banned", async () => {
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", SERVICE_TOKEN);
    mocks.getDb.mockResolvedValue({});

    mocks.ticketFindOne.mockResolvedValueOnce(null);
    expect(
      (await POST(req({ ticketNumber: 7, actor: "bot" }, `Bearer ${SERVICE_TOKEN}`))).status
    ).toBe(404);

    mocks.ticketFindOne.mockResolvedValueOnce({ ticketNumber: 7, userId: null });
    expect(
      (await POST(req({ ticketNumber: 7, actor: "bot" }, `Bearer ${SERVICE_TOKEN}`))).status
    ).toBe(404);

    const uid = new ObjectId();
    mocks.ticketFindOne.mockResolvedValueOnce({ ticketNumber: 7, userId: uid });
    mocks.userFindOne.mockResolvedValueOnce({
      _id: uid,
      username: "p",
      email: "p@x.com",
      isBanned: true,
    });
    expect(
      (await POST(req({ ticketNumber: 7, actor: "bot" }, `Bearer ${SERVICE_TOKEN}`))).status
    ).toBe(409);
  });

  it("mints a read-only preview cookie and writes a synchronous audit entry", async () => {
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", SERVICE_TOKEN);
    const uid = new ObjectId();
    mocks.getDb.mockResolvedValue({});
    mocks.ticketFindOne.mockResolvedValueOnce({ ticketNumber: 99, userId: uid });
    mocks.userFindOne.mockResolvedValueOnce({
      _id: uid,
      username: "player99",
      email: "p99@example.com",
      role: "admin",
      isAdmin: true,
    });
    mocks.auditInsertOne.mockResolvedValueOnce({ insertedId: new ObjectId() });

    const res = await POST(
      req({ ticketNumber: 99, actor: "dev-bot", ttlSeconds: 300 }, `Bearer ${SERVICE_TOKEN}`)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.ticketNumber).toBe(99);
    expect(json.targetUserId).toBe(uid.toString());
    expect(json.ttlSeconds).toBe(300);
    const payload = await verifyAuthToken(json.cookieValue);
    expect(payload?.readOnlyPreview).toBe(true);
    expect(payload?.role).toBe("player");
    expect(payload?.isAdmin).toBe(false);
    expect(mocks.auditInsertOne).toHaveBeenCalledTimes(1);
    expect(mocks.auditInsertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "account",
        action: "support_preview_minted",
        username: "player99",
        adminUsername: "dev-bot",
      })
    );
  });

  it("fails closed when the audit write fails", async () => {
    vi.stubEnv("SUPPORT_PREVIEW_TOKEN", SERVICE_TOKEN);
    const uid = new ObjectId();
    mocks.getDb.mockResolvedValue({});
    mocks.ticketFindOne.mockResolvedValueOnce({ ticketNumber: 12, userId: uid });
    mocks.userFindOne.mockResolvedValueOnce({
      _id: uid,
      username: "player12",
      email: "p12@example.com",
    });
    mocks.auditInsertOne.mockRejectedValueOnce(new Error("audit write failed"));

    const res = await POST(req({ ticketNumber: 12, actor: "dev-bot" }, `Bearer ${SERVICE_TOKEN}`));
    expect(res.status).toBe(500);
  });
});
