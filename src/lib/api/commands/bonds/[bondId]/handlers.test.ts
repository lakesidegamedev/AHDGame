import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { GET } from "./handlers";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), getAuthUser: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/auth", () => ({ getAuthUser: mocks.getAuthUser }));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: async () => false }));
vi.mock("@/lib/bonds/marketPool", () => ({
  loadBondQuote: async () => ({ bidPerUnit: 980, askPerUnit: 1020, depthUnitsAtBid: 50 }),
}));

it("sets no-store on authenticated bond details", async () => {
  const db = createMockDb();
  const bondId = new ObjectId();
  const characterId = new ObjectId();
  mocks.getDb.mockResolvedValue(db);
  mocks.getAuthUser.mockResolvedValue({ userId: new ObjectId().toString() });
  db.collection("bonds").findOne.mockResolvedValue({
    _id: bondId,
    issuerType: "sovereign",
    countryId: "US",
    currencyCode: "USD",
    holders: [{ characterId, units: 15 }],
    publicFloat: 85,
    totalIssued: 100_000,
    marketPrice: 1,
    couponRate: 5,
    issuedAtTurn: 1,
    maturityTurns: 48,
  });
  db.collection("characters").findOne.mockResolvedValue({
    _id: characterId,
    countryId: "US",
    cashOnHand: 1000,
  });

  const response = await GET(new Request("http://localhost"), {
    params: Promise.resolve({ bondId: bondId.toString() }),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toMatchObject({ user: { myBondUnits: 15 } });
});
