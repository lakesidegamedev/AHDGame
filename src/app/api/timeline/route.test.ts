import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

let db: MockDb;

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(async () => db),
}));

vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: vi.fn(),
}));

vi.mock("@/lib/timeline/loadPlayerTimeline", () => ({
  loadPlayerTimeline: vi.fn(),
}));

import { GET } from "./route";

describe("GET /api/timeline", () => {
  beforeEach(() => {
    db = createMockDb();
    vi.clearAllMocks();
  });

  it("propagates 401 when unauthenticated", async () => {
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    } as never);

    const res = await GET(new Request("http://localhost/api/timeline"));
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("filters loaded timeline items by category and sets no-store", async () => {
    const { requireAuthWithCharacter } = await import("@/lib/api/requireAuth");
    vi.mocked(requireAuthWithCharacter).mockResolvedValue({
      ok: true,
      user: { userId: "u1" },
    } as never);

    const { loadPlayerTimeline } = await import("@/lib/timeline/loadPlayerTimeline");
    vi.mocked(loadPlayerTimeline).mockResolvedValue({
      currentTurn: 735,
      asOf: "2026-12-18T12:00:00Z",
      counts: {
        total: 2,
        actionRequired: 1,
        inProgress: 1,
        waiting: 0,
        stalled: 0,
        completed: 0,
      },
      corporations: [{ id: "c1", name: "Acme" }],
      items: [
        {
          id: "pol:1",
          category: "politics",
          role: "office",
          ownerLabel: "Senator",
          title: "Clean Grid Act",
          status: "action_required",
          actionRequired: true,
          timingKind: "due_turn",
          milestoneLabel: "Due on turn 737",
          dueTurn: 737,
          dueAt: null,
          href: "/congress/bills/1",
        },
        {
          id: "mkt:1",
          category: "markets",
          role: "corporation",
          ownerLabel: "Acme",
          corporationId: "c1",
          corporationName: "Acme",
          title: "Acme Share Issue",
          status: "in_progress",
          actionRequired: false,
          timingKind: "earliest_finish",
          milestoneLabel: "Earliest finish on turn 742",
          dueTurn: 742,
          dueAt: null,
          href: "/corporation/1/shares",
        },
      ],
    });

    const res = await GET(new Request("http://localhost/api/timeline?category=markets"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const json = (await res.json()) as { items: Array<{ id: string }>; counts: { total: number } };
    expect(json.items.map((i) => i.id)).toEqual(["mkt:1"]);
    expect(json.counts.total).toBe(1);
  });
});
