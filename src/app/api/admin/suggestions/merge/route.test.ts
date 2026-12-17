import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const findOne = vi.fn();
const updateOne = vi.fn();

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: async () => ({ ok: true }) }));
vi.mock("@/lib/db/collections/suggestions", () => ({
  getSuggestionsCollection: () => ({ findOne, updateOne }),
}));
vi.mock("@/lib/db/collections/suggestionComments", () => ({
  getSuggestionCommentsCollection: () => ({
    updateMany: async () => ({ modifiedCount: 0 }),
    countDocuments: async () => 0,
  }),
}));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));

import { POST } from "./route";

it("records the merge milestone on the source suggestion", async () => {
  const source = { _id: new ObjectId(), issueNumber: 1 };
  const target = { _id: new ObjectId(), issueNumber: 2 };
  findOne.mockResolvedValueOnce(target).mockResolvedValueOnce(source);
  const response = await POST(
    new Request("http://localhost/api/admin/suggestions/merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetIssueNumber: 2, sourceIssueNumbers: [1] }),
    })
  );
  expect(response.status).toBe(200);
  expect(updateOne).toHaveBeenNthCalledWith(
    1,
    { _id: source._id },
    {
      $set: expect.objectContaining({ mergedInto: target._id, mergedAt: expect.any(Date) }),
      $push: {
        statusHistory: {
          status: "not_implementing",
          at: expect.any(Date),
          event: "merged",
          source: "admin",
        },
      },
    }
  );
});
