import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { updatePrimeRate } from "./updatePrimeRate";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

it("rolls back the rate and history when the separate exchange policy goes stale", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  mocks.getDb.mockResolvedValue(db);
  const chairCharacterId = new ObjectId();
  memory.seed("centralBanks", [
    {
      _id: "US",
      chairCharacterId,
      chairControlsLocked: false,
      primeRate: 2,
      rateHistory: [],
    },
  ]);
  memory.seed("exchangeRates", [
    { _id: "US", countryId: "US", fxRegime: "float", updatedAt: new Date(0) },
  ]);
  const rates = memory.collection("exchangeRates");
  const findRate = rates.findOne.bind(rates);
  vi.spyOn(rates, "findOne").mockImplementationOnce(async (filter) => {
    const observed = await findRate(filter);
    await rates.updateOne({ _id: "US" }, { $set: { fxRegime: "peg", updatedAt: new Date(1) } });
    return observed;
  });

  const result = await updatePrimeRate({
    db,
    countryId: "US",
    actor: { userId: new ObjectId().toString(), character: { _id: chairCharacterId } },
    rate: 2.25,
    currentTurn: 100,
  });

  expect(result).toMatchObject({ ok: false, status: 409 });
  expect(memory.collection("centralBanks").docs[0]).toMatchObject({
    primeRate: 2,
    rateHistory: [],
  });
  expect(rates.docs[0]).toMatchObject({ fxRegime: "peg" });
});
