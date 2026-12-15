import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const adminId = new ObjectId().toString();
const findOne = vi.fn();
const updateOne = vi.fn();

vi.mock("@/lib/api/requireAdmin", () => ({
  requireAdmin: async () => ({ ok: true, admin: { userId: adminId } }),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/db/collections/suggestions", () => ({
  getSuggestionsCollection: () => ({ findOne, updateOne }),
}));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/github", () => ({ syncSuggestionToGitHub: vi.fn() }));

import { PATCH } from "./route";

function patch(body: unknown) {
  return PATCH(
    new Request("http://localhost/api/admin/suggestions/1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "1" }) }
  );
}

describe("admin suggestion timeline", () => {
  const _id = new ObjectId();
  const updatedAt = new Date("2026-03-01T10:00:00Z");
  const suggestion = { _id, issueNumber: 1, status: "not_reviewed", updatedAt };

  beforeEach(() => {
    vi.clearAllMocks();
    findOne.mockResolvedValue(suggestion);
    updateOne.mockResolvedValue({ matchedCount: 1 });
  });

  it("writes the public decision, status, and timestamp together", async () => {
    const response = await patch({
      status: "planned",
      adminNotes: "Private",
      publicUpdate: "An option is planned.",
    });
    expect(response.status).toBe(200);
    expect(updateOne).toHaveBeenCalledWith(
      { _id, status: "not_reviewed", updatedAt },
      {
        $set: expect.objectContaining({ status: "planned", adminNotes: "Private" }),
        $push: {
          statusHistory: {
            $each: [
              {
                status: "planned",
                at: expect.any(Date),
                source: "admin",
                by: adminId,
                publicUpdate: "An option is planned.",
              },
            ],
          },
        },
      }
    );
  });

  it("records a progress update without recording a decision", async () => {
    const response = await patch({
      publicUpdate: "The change is on the test server.",
      publicUpdateStage: "testing",
    });
    expect(response.status).toBe(200);
    const update = updateOne.mock.calls[0][1];
    expect(update.$set).not.toHaveProperty("statusChangedAt");
    expect(update.$push.statusHistory.$each[0]).toMatchObject({
      status: "not_reviewed",
      event: "update",
      publicUpdate: "The change is on the test server.",
      publicUpdateStage: "testing",
    });
  });

  it("preserves a dated legacy decision before replacing the status timestamp", async () => {
    const createdAt = new Date("2026-02-28T10:00:00Z");
    findOne.mockResolvedValue({
      ...suggestion,
      createdAt,
      status: "planned",
      statusChangedAt: updatedAt,
    });
    expect((await patch({ status: "in_progress" })).status).toBe(200);
    expect(updateOne.mock.calls[0][1].$push.statusHistory.$each).toMatchObject([
      { status: "planned", at: updatedAt },
      { status: "in_progress" },
    ]);
  });

  it("avoids duplicating a retried public update", async () => {
    findOne.mockResolvedValue({
      ...suggestion,
      statusHistory: [{ status: "not_reviewed", at: updatedAt, publicUpdate: "Checking." }],
    });
    expect((await patch({ publicUpdate: "Checking." })).status).toBe(200);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("returns a conflict if another staff member already changed the suggestion", async () => {
    updateOne.mockResolvedValue({ matchedCount: 0 });
    expect((await patch({ status: "planned", publicUpdate: "Planned." })).status).toBe(409);
  });
});
