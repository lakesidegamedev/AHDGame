import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const findOne = vi.fn();
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/auth", () => ({ getAuthUser: async () => null }));
vi.mock("@/lib/db/collections/suggestions", () => ({
  getSuggestionsCollection: () => ({ findOne }),
}));
vi.mock("@/lib/suggestions/discordLink", () => ({ suggestionDiscordMessageUrl: async () => null }));

import { GET } from "./route";

it("returns public timeline copy to guests and keeps internal notes private", async () => {
  const createdAt = new Date("2026-03-01T10:00:00Z");
  const decidedAt = new Date("2026-03-02T10:00:00Z");
  findOne.mockResolvedValue({
    _id: new ObjectId(),
    issueNumber: 1,
    userId: null,
    status: "planned",
    context: {},
    createdAt,
    updatedAt: decidedAt,
    adminNotes: "Private admin note",
    statusHistory: [
      {
        status: "planned",
        at: decidedAt,
        by: "private-actor",
        note: "Private decision note",
        publicUpdate: "We are planning this change.",
      },
    ],
  });
  const response = await GET(new Request("http://localhost/api/suggestions/public/1"), {
    params: Promise.resolve({ issueNumber: "1" }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.timeline).toEqual([
    { kind: "submitted", at: createdAt.toISOString() },
    { kind: "planned", at: decidedAt.toISOString(), message: "We are planning this change." },
  ]);
  expect(body).not.toHaveProperty("statusHistory");
  expect(body).not.toHaveProperty("adminNotes");
});
