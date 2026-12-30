import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/mongodb";
import { POST as mutate } from "./mutate/route";
import { POST as query } from "./query/route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireWorldAccessToken", () => ({
  requireWorldAccessToken: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/config/auth", () => ({ authConfig: { worldAccessGateEnabled: () => true } }));

function request(body: unknown) {
  return new Request("http://localhost/api/internal/world-access", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("world access request validation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects a pipeline stage with more than one operator before it reaches the database", async () => {
    const response = await query(
      request({
        collection: "states",
        action: "aggregate",
        pipeline: [{ $match: {}, $limit: 1 }],
      })
    );
    expect(response.status).toBe(400);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("rejects an update that would change a record id", async () => {
    const response = await mutate(
      request({
        collection: "states",
        action: "updateOne",
        filter: { _id: "A" },
        update: { $set: { _id: "B" } },
      })
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("_id") });
    expect(getDb).not.toHaveBeenCalled();
  });
});
