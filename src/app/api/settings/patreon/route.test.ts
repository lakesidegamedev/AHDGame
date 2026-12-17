import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));

describe("PATCH /api/settings/patreon", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("users");
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("rejects unauthenticated users", async () => {
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "Authentication required" }), {
        status: 401,
      }),
    } as never);

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/settings/patreon", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adsDisabled: true }),
      })
    );

    expect(res.status).toBe(401);
  }, 10000);

  it("updates supporter preferences", async () => {
    const userId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);

    db.collectionMocks.users.findOne.mockResolvedValue({
      _id: userId,
      patreonTier: "supporter",
      patreonExpiresAt: null,
      adsDisabled: true,
      patreonAdPreference: "ad-free",
    });

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/settings/patreon", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patreonAdPreference: "player-only",
          patreonHighlightColor: "#d4a24c",
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(db.collectionMocks.users.updateOne).toHaveBeenCalled();
  });

  it("allows static border updates for supporters", async () => {
    const userId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);

    db.collectionMocks.users.findOne.mockResolvedValue({
      _id: userId,
      patreonTier: "supporter",
      patreonExpiresAt: null,
    });

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/settings/patreon", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patreonProfileBorder: "soft-glow" }),
      })
    );

    expect(res.status).toBe(200);
  });

  it("rejects animated border updates for non-supporter-plus patrons", async () => {
    const userId = new ObjectId();
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as never);

    db.collectionMocks.users.findOne.mockResolvedValue({
      _id: userId,
      patreonTier: "supporter",
      patreonExpiresAt: null,
    });

    const { PATCH } = await import("./route");
    const res = await PATCH(
      new Request("http://localhost/api/settings/patreon", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patreonProfileBorder: "prism" }),
      })
    );

    expect(res.status).toBe(403);
  });

  it("allows non-supporters to equip free seasonal borders during the winter window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17));
    try {
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toString() },
      } as never);

      db.collectionMocks.users.findOne.mockResolvedValue({
        _id: userId,
        patreonTier: null,
        patreonExpiresAt: null,
      });

      const { PATCH } = await import("./route");
      const res = await PATCH(
        new Request("http://localhost/api/settings/patreon", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ patreonProfileBorder: "winter-evergreen" }),
        })
      );

      expect(res.status).toBe(200);
      expect(db.collectionMocks.users.updateOne).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects non-supporters equipping supporter-gated seasonal borders or ad settings", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17));
    try {
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toString() },
      } as never);

      db.collectionMocks.users.findOne.mockResolvedValue({
        _id: userId,
        patreonTier: null,
        patreonExpiresAt: null,
      });

      const { PATCH } = await import("./route");
      const borderRes = await PATCH(
        new Request("http://localhost/api/settings/patreon", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ patreonProfileBorder: "holly-velvet" }),
        })
      );
      expect(borderRes.status).toBe(403);

      const adRes = await PATCH(
        new Request("http://localhost/api/settings/patreon", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ adsDisabled: true, patreonProfileBorder: "winter-evergreen" }),
        })
      );
      expect(adRes.status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gates Champion-only seasonal border to supporter-plus-plus", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 17));
    try {
      const userId = new ObjectId();
      const { requireBasicAuth } = await import("@/lib/api/requireAuth");
      vi.mocked(requireBasicAuth).mockResolvedValue({
        ok: true,
        user: { userId: userId.toString() },
      } as never);

      db.collectionMocks.users.findOne.mockResolvedValue({
        _id: userId,
        patreonTier: "supporter-plus",
        patreonExpiresAt: null,
      });

      const { PATCH } = await import("./route");
      const plusRes = await PATCH(
        new Request("http://localhost/api/settings/patreon", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ patreonProfileBorder: "northern-solstice" }),
        })
      );
      expect(plusRes.status).toBe(403);

      db.collectionMocks.users.findOne.mockResolvedValue({
        _id: userId,
        patreonTier: "supporter-plus-plus",
        patreonExpiresAt: null,
      });

      const championRes = await PATCH(
        new Request("http://localhost/api/settings/patreon", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ patreonProfileBorder: "northern-solstice" }),
        })
      );
      expect(championRes.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
