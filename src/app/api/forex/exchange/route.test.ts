import { expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), requireBasicAuth: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: async () => true }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: mocks.requireBasicAuth }));
import { GET, POST } from "./route";
it("publishes effective peg bounds without exposing intervention history", async () => {
  const db = createMockDb();
  mocks.getDb.mockResolvedValue(db);
  db.collection("exchangeRates")
    .find()
    .toArray.mockResolvedValue([
      {
        countryId: "US",
        currencyCode: "USD",
        rate: 1,
        baseRate: 1,
        fxRegime: "peg",
        pegTarget: 0.5,
        interventionPolicy: {
          floor: 0.5,
          ceiling: 0.51,
          recentInterventions: [{ reservesSpent: 99 }],
        },
      },
    ]);
  const response = await GET();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.rates[0].interventionBand).toEqual({
    floor: 0.5,
    ceiling: 0.5,
    setAtTurn: null,
    defending: true,
    turnsToReach: 50,
    unreachable: true,
    gapPct: 0.5,
  });
  expect(body.rates[0]).not.toHaveProperty("interventionPolicy");
});

it("rejects manual exchange while the game is paused", async () => {
  const db = createMockDb();
  mocks.getDb.mockResolvedValue(db);
  mocks.requireBasicAuth.mockResolvedValue({ ok: true, user: { userId: "paused-trader" } });
  db.collection("gameState").findOne.mockResolvedValue({ isActive: false });
  const response = await POST(
    new Request("http://localhost", {
      method: "POST",
      body: JSON.stringify({ fromCurrency: "USD", toCurrency: "GBP", amount: 100 }),
    })
  );
  expect(response.status).toBe(409);
  expect(db.collectionMocks.characters?.updateOne).toBeUndefined();
  expect(db.collectionMocks.tradeHistory?.insertOne).toBeUndefined();
});

it("marks a planned economy's money as not tradable", async () => {
  const db = createMockDb();
  mocks.getDb.mockResolvedValue(db);
  db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 1, currentYear: 1953 });
  db.collection("gameConfig").findOne.mockResolvedValue({ commandEconomyEnabled: true });
  db.collection("exchangeRates")
    .find()
    .toArray.mockResolvedValue([
      { countryId: "US", currencyCode: "USD", rate: 1, baseRate: 1 },
      { countryId: "PL", currencyCode: "PLZ", rate: 4, baseRate: 4 },
    ]);
  const body = await (await GET()).json();
  expect(body.rates.map((r: { tradable: boolean }) => r.tradable)).toEqual([true, false]);
});
