import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: vi.fn(async () => ({
    ok: true,
    user: {
      userId: new ObjectId().toString(),
      character: { _id: new ObjectId(), countryId: "US" },
    },
  })),
}));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock("@/lib/api/withRecordedEconomicCommand", () => ({
  economicRequestId: () => "test",
  withRecordedEconomicCommand: async (
    db: unknown,
    _namespace: string,
    _actor: string,
    _key: string,
    _input: unknown,
    work: (db: unknown) => Promise<Response>
  ) => work(db),
}));
import { POST } from "./route";
it("rejects new US lobbying before a cash debit", async () => {
  const request = new Request("http://localhost/api/country/US/central-bank/lobby", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targetCharacterId: new ObjectId().toString(), amount: 1000000 }),
  });
  const response = await POST(request, { params: Promise.resolve({ code: "US" }) });
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("Senate confirmation");
});
