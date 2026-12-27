import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { GET } from "./route";

const partyId = new ObjectId();
const voter = new ObjectId();
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: async () => ({
    ok: true,
    user: { userId: "1", character: { _id: voter } },
  }),
}));
vi.mock("@/lib/db/partyLookup", () => ({
  findPartyBySequentialId: async () => ({
    _id: partyId,
    countryId: "RU",
    sequentialId: 1,
    committeeIds: [],
  }),
}));
vi.mock("@/lib/parties/bannedOfficers", () => ({ vacateBannedOfficerSeats: async () => {} }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: () => ({ ok: true }) }));
vi.mock("@/lib/time/gameTime", () => ({ getGameTime: async () => ({ currentTurn: 10 }) }));
vi.mock("@/lib/db/collections/gameState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/collections/gameState")>()),
  getGameStatePreset: async () => "1991-default",
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ preset: "1991-default" }),
}));
vi.mock("@/lib/parties/leadershipElectionFreeze", () => ({
  isLeadershipElectionFreezeActive: async () => false,
}));
vi.mock("@/lib/parties/pendingTreasuryTransactions", async (original) => ({
  ...(await original<typeof import("@/lib/parties/pendingTreasuryTransactions")>()),
  listOpenPendingTransactions: async () => [],
}));

it("reports the preset-aware currency used by party treasury accounting", async () => {
  const response = await GET(new Request("http://localhost/pending"), {
    params: Promise.resolve({ code: "ru", id: "1" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [], currencyCode: "SUR" });
});
