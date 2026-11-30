import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { POST } from "./route";
import { spinOff } from "@/lib/corporations/subsidiaries/commands/spinOff";

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: async () => ({ ok: true, user: { userId: new ObjectId().toString() } }),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (_db: unknown, work: (db: unknown) => unknown) => work(_db),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: async () => ({ ok: true, corporation: {} }),
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: async () => 100 }));
vi.mock("@/lib/corporations/subsidiaries/commands/spinOff", () => ({
  spinOff: vi.fn(async () => ({ ok: true, newCorporationId: "new" })),
}));

const request = (sectorIds?: string[]) =>
  POST(
    new Request("http://localhost/spin-off", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sectorType: "technology",
        name: "New company",
        appointedCeoType: "npp",
        sectorIds,
      }),
    }),
    { params: Promise.resolve({ id: new ObjectId().toString() }) }
  );

describe("spin-off selection", () => {
  it("passes a valid selection to the command and supports omitted selections", async () => {
    const id = new ObjectId().toString();
    expect((await request([id])).status).toBe(200);
    expect(spinOff).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ sectorIds: [id] })
    );
    expect((await request()).status).toBe(200);
    expect(spinOff).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ sectorIds: undefined })
    );
  });
  it.each([[], ["bad-id"]])("rejects malformed or empty selections", async (...ids) => {
    expect((await request(ids)).status).toBe(400);
  });
});
