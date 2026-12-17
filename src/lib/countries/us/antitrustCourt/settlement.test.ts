import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { processAntitrustCourtCases } from "./settlement";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: async () => false }));

it("honors the current bench, retries an unfunded sale, and divests only the ordered holding", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const holder = new ObjectId();
  const target = new ObjectId();
  const outsideHolder = new ObjectId();
  const retiredJustice = new ObjectId();
  const now = new Date("2026-12-17T00:00:00Z");
  memory.seed("gameState", [{ _id: "current", currentTurn: 29, worldEpochId: "world" }]);
  memory.seed("corporations", [
    {
      _id: target,
      name: "Target",
      countryId: "US",
      totalShares: 100,
      publicFloat: 30,
      fundamentalSharePrice: 3,
      shareholders: [
        { corporationId: holder, shares: 40, avgCostPerShare: 2, avgCostBasisUnit: "anchor" },
        { characterId: outsideHolder, shares: 30 },
      ],
    },
    { _id: holder, name: "Respondent", countryId: "US", liquidCapital: 100 },
  ]);
  memory.seed("supremeCourtSeats", [
    { countryId: "US", seatNumber: 1, justiceMode: "historical", economicLean: -2 },
    { countryId: "US", seatNumber: 2, justiceMode: "npp", economicLean: -1 },
    { countryId: "US", seatNumber: 3, justiceMode: "npp", economicLean: 1 },
    {
      countryId: "US",
      seatNumber: 4,
      justiceMode: "character",
      justiceCharacterId: new ObjectId(),
      seatedAt: now,
    },
  ]);
  memory.seed("antitrustCourtCases", [
    {
      _id: new ObjectId(),
      respondentId: holder,
      targetId: target,
      openedTurn: 18,
      decideByTurn: 30,
      status: "pending",
      votes: { 4: { characterId: retiredJustice, tenureId: "retired", vote: "dismiss" } },
    },
  ]);
  memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
  memory.seed("equityMarketPools", [{ _id: "USD", cashLocal: 50 }]);
  const courtCase = () => memory.collection("antitrustCourtCases").docs[0];

  await processAntitrustCourtCases(db, 29, now);
  expect(courtCase().status).toBe("pending");
  await processAntitrustCourtCases(db, 30, now);
  expect(courtCase()).toMatchObject({ status: "ordered", tally: { order: 2, dismiss: 1 } });
  expect(memory.collection("corporations").docs[1].liquidCapital).toBe(100);

  memory.collection("equityMarketPools").docs[0].cashLocal = 200;
  await processAntitrustCourtCases(db, 31, now);
  await processAntitrustCourtCases(db, 32, now);
  expect(courtCase()).toMatchObject({ status: "enforced", sharesDivested: 40, enforcedTurn: 31 });
  expect(memory.collection("corporations").docs[0]).toMatchObject({
    publicFloat: 70,
    shareholders: [{ characterId: outsideHolder, shares: 30 }],
  });
  expect(memory.collection("corporations").docs[1].liquidCapital).toBe(180);
  expect(memory.collection("equityMarketPools").docs[0].cashLocal).toBe(120);
  expect(memory.collection("financialTxLog").docs).toHaveLength(1);
});
