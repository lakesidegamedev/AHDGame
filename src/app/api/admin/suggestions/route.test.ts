import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const toArray = vi.fn();
const admin = { userId: new ObjectId().toString() };

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/withAdminAuth", () => ({
  withAdminAuth:
    (handler: (auth: { admin: typeof admin }, request: Request) => unknown) => (request: Request) =>
      handler({ admin }, request),
}));
vi.mock("@/lib/db/collections/suggestions", () => ({
  getSuggestionsCollection: () => ({
    find: () => ({ sort: () => ({ skip: () => ({ limit: () => ({ toArray }) }) }) }),
    countDocuments: async () => 1,
  }),
}));
vi.mock("@/lib/suggestions/reporterDisplay", () => ({
  loadReporterDisplayMap: async () => new Map(),
}));
vi.mock("@/lib/suggestions/readState", () => ({
  loadReadMapForSuggestions: async () => new Map(),
  computeUnreadCommentCounts: async () => [0],
}));

import { GET } from "./route";

it("returns the first decision deadline without requiring a history entry", async () => {
  const createdAt = new Date("2026-03-01T10:00:00Z");
  toArray.mockResolvedValue([
    {
      _id: new ObjectId(),
      issueNumber: 1,
      status: "not_reviewed",
      createdAt,
      updatedAt: createdAt,
    },
  ]);
  const response = await GET(new Request("http://localhost/api/admin/suggestions"));
  expect(response.status).toBe(200);
  expect((await response.json()).items[0].review).toEqual({
    dueAt: "2026-03-04T10:00:00.000Z",
    decidedAt: null,
  });
});
