import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { transferRegion } from "./transferRegion";
const fail = vi.hoisted(() => ({ afterConversion: true, reachedConversion: false }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/nationalMetrics", () => ({ computeNationalMetrics: vi.fn() }));
vi.mock("./reseedJoinedRegionElections", () => ({ reseedJoinedRegionElections: vi.fn() }));
vi.mock("@/lib/country/mergeFxScale", () => ({
  loadFxScalePair: vi.fn().mockResolvedValue({
    kind: "convert",
    oldCurrency: "CAD",
    newCurrency: "USD",
    scale: 0.5,
    fxByCurrency: new Map([
      ["USD", 1],
      ["CAD", 2],
    ]),
  }),
}));
vi.mock("./convertTransferredResidentsCurrency", async (original) => {
  const actual = await original<typeof import("./convertTransferredResidentsCurrency")>();
  return {
    ...actual,
    convertTransferredResidentsCurrency: async (
      ...args: Parameters<typeof actual.convertTransferredResidentsCurrency>
    ) => {
      await actual.convertTransferredResidentsCurrency(...args);
      fail.reachedConversion = true;
      if (fail.afterConversion) throw new Error("interrupted after resident conversion");
    },
  };
});
beforeEach(() => {
  fail.afterConversion = true;
  fail.reachedConversion = false;
});

it("keeps treaty statehood and its new seats atomic with the ownership update", async () => {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [
    { _id: "current", currentTurn: 5, currentYear: 2027, preset: "2027-default" },
  ]);
  f.memory.seed("states", [
    {
      _id: "CA_BC",
      countryId: "CA",
      name: "British Columbia",
      population: 100,
      gdp: 100,
      houseDistricts: 2,
      stateSenateSeats: 2,
    },
    {
      _id: "CA_ON",
      countryId: "CA",
      name: "Ontario",
      population: 1000,
      gdp: 1000,
      houseDistricts: 12,
      stateSenateSeats: 4,
    },
    {
      _id: "WA",
      countryId: "US",
      name: "Washington",
      population: 1000,
      gdp: 1000,
      houseDistricts: 12,
      stateSenateSeats: 4,
    },
  ]);
  const request = {
    regionId: "CA_BC",
    fromCountryId: "CA",
    toCountryId: "US",
    province: "West",
    relocateToRegionId: "CA_ON",
    currentTurn: 5,
    peaceCession: { year: 2027, regionType: "state" },
    deferCountryWidePasses: true,
  } as const;
  await expect(transferRegion(f.db, request)).rejects.toThrow(
    "interrupted after resident conversion"
  );
  expect((await f.db.collection("states").findOne({ _id: "CA_BC" } as never))!.countryId).toBe(
    "CA"
  );
  expect(await f.db.collection("seats").findOne({ _id: "US-house-CA_BC" } as never)).toBeNull();

  fail.afterConversion = false;
  await expect(transferRegion(f.db, request)).resolves.toMatchObject({ ok: true });
  expect(await f.db.collection("states").findOne({ _id: "CA_BC" } as never)).toMatchObject({
    countryId: "US",
    regionType: "state",
    admittedYear: 2027,
  });
  expect(await f.db.collection("seats").findOne({ _id: "US-house-CA_BC" } as never)).toMatchObject({
    state: "CA_BC",
    countryId: "US",
    totalSeats: 1,
  });
});

it("rolls back a non-Irish transfer's ownership and native money after conversion, then retries", async () => {
  const f = createTransactionalMemoryDb();
  const corpId = new ObjectId(),
    characterId = new ObjectId();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 5, preset: "2027-default" }]);
  f.memory.seed("states", [
    {
      _id: "ON",
      countryId: "CA",
      name: "Ontario",
      population: 100,
      gdp: 100,
      capitalStock: 200,
      houseDistricts: 1,
      stateSenateSeats: 1,
    },
    { _id: "TX", countryId: "US", name: "Texas", population: 1000, gdp: 1000 },
  ]);
  f.memory.seed("corporations", [
    {
      _id: corpId,
      countryId: "CA",
      headquartersState: "ON",
      liquidCurrencyCode: "CAD",
      liquidCapital: 2000,
      sharePrice: 20,
      revenue: 100,
    },
  ]);
  f.memory.seed("characters", [
    {
      _id: characterId,
      countryId: "CA",
      homeState: "ON",
      party: "independent",
      currencyBalances: { personal: { CAD: 200 }, campaign: 0 },
    },
  ]);
  const request = {
    regionId: "ON",
    fromCountryId: "CA" as const,
    toCountryId: "US" as const,
    province: "Ontario",
    relocateToRegionId: null,
    currentTurn: 5,
    deferCountryWidePasses: true,
  };
  await expect(transferRegion(f.db, request)).rejects.toThrow(
    "interrupted after resident conversion"
  );
  expect(fail.reachedConversion).toBe(true);
  expect((await f.db.collection("states").findOne({ _id: "ON" } as never))!.countryId).toBe("CA");
  expect((await f.db.collection("corporations").findOne({ _id: corpId }))!).toMatchObject({
    countryId: "CA",
    liquidCurrencyCode: "CAD",
    liquidCapital: 2000,
  });
  fail.afterConversion = false;
  expect(await transferRegion(f.db, request)).toMatchObject({ ok: true });
  expect((await f.db.collection("corporations").findOne({ _id: corpId }))!).toMatchObject({
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 1000,
  });
  expect(await transferRegion(f.db, request)).toMatchObject({
    ok: true,
    skipped: "already-transferred",
  });
  expect((await f.db.collection("corporations").findOne({ _id: corpId }))!.liquidCapital).toBe(
    1000
  );
});
