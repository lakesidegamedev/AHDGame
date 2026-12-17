import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { spinOff } from "./spinOff";
vi.mock("@/lib/economy/queries/privateEnterpriseGate", () => ({
  isPrivateEnterpriseBlocked: async () => false,
}));
vi.mock("@/lib/mechanicalLaws/guards", () => ({
  assertSubsidiaryWithinCap: async () => undefined,
}));
vi.mock("@/lib/currency/corporationCapital", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: async () => 1,
}));
vi.mock("@/lib/nationalization/treasury", () => ({
  creditTreasuryProceedsPaired: async (
    db: import("mongodb").Db,
    input: { countryId: string; amountLocal: number }
  ) => {
    await db
      .collection("federalBudget")
      .updateOne({ countryId: input.countryId }, { $inc: { cash: input.amountLocal } });
    return input.amountLocal;
  },
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));
function world() {
  const f = createTransactionalMemoryDb();
  const parentId = new ObjectId(),
    user = new ObjectId(),
    ceo = new ObjectId(),
    appointed = new ObjectId(),
    newUser = new ObjectId(),
    site = new ObjectId();
  const parent = {
    _id: parentId,
    name: "Parent",
    countryId: "US",
    headquartersState: "TX",
    userId: user,
    ceoId: ceo,
    ceoType: "character",
    liquidCapital: 1e8,
    liquidCurrencyCode: "USD",
    totalShares: 100,
    publicFloat: 0,
    shareholders: [],
  } as unknown as Corporation;
  f.memory.seed("gameState", [
    { _id: "current", currentTurn: 1000, currentYear: 2027, preset: "2027-default" },
  ]);
  f.memory.seed("corporations", [{ ...parent }]);
  f.memory.seed("characters", [
    { _id: ceo, userId: user },
    { _id: appointed, userId: newUser },
  ]);
  f.memory.seed("federalBudget", [{ countryId: "US", cash: 100 }]);
  f.memory.seed("corporateSectors", [
    {
      _id: site,
      corporationId: parentId,
      countryId: "US",
      stateId: "TX",
      sectorType: "technology",
      strategyId: "software",
      revenue: 10000,
      currentGrowthCost: 100,
      capitalStock: 500,
      capacityBookAnchor: 10000,
      inventoryUnits: { technology: 25 },
      inventoryValueAnchor: 500,
      constructionInProgressAnchor: 2000,
      buildQueue: [
        { id: "paid-build", costPaidAnchor: 2000, targetCapacity: 50, completesAtTurn: 1005 },
      ],
    },
  ]);
  const input = {
    parent,
    callerUserId: user,
    callerCharacterId: ceo.toHexString(),
    sectorType: "technology" as const,
    name: "Subsidiary",
    tickerSymbol: "SUB",
    appointedCeoType: "character" as const,
    appointedCeoCharacterId: appointed,
    turn: 1000,
    now: new Date(0),
  };
  return { ...f, parentId, site, input };
}
describe("atomic subsidiary spin-off", () => {
  it("preserves a restricted parent's existing site in its wholly controlled subsidiary", async () => {
    const f = world();
    f.input.parent.countryId = "UK";
    await f.db
      .collection("corporations")
      .updateOne({ _id: f.parentId }, { $set: { countryId: "UK" } });
    await f.db
      .collection("federalBudget")
      .updateOne({ countryId: "US" }, { $set: { countryId: "UK" } });
    const { foreignOperationsRestrictionId } =
      await import("@/lib/corporations/foreignOperations/store");
    f.memory.seed("foreignOperationsRestrictions", [
      {
        _id: foreignOperationsRestrictionId("US", "technology", f.parentId),
        hostCountryId: "US",
        sectorType: "technology",
        corporationId: f.parentId,
        createdBy: new ObjectId(),
        createdTurn: 1,
      },
    ]);
    const result = await spinOff(f.db, f.input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error);
    const subsidiary = await f.db
      .collection("corporations")
      .findOne({ _id: new ObjectId(result.newCorporationId) });
    const site = await f.db.collection("corporateSectors").findOne({ _id: f.site });
    expect(site?.corporationId.toString()).toBe(result.newCorporationId);
    expect(subsidiary?.shareholders).toEqual([
      { corporationId: f.parentId, shares: subsidiary?.totalShares },
    ]);
    expect(site?.buildQueue).toHaveLength(1);
  });

  it.each(["corporations", "corporateSectors", "federalBudget"])(
    "rolls back a landed %s write and retains paid construction",
    async (collection) => {
      const f = world(),
        fault = withInjectedCrash(f.memory, {
          collection,
          op: collection === "corporations" ? "insertOne" : "updateOne",
          onCall: 1,
          afterWrite: true,
        });
      await expect(spinOff(fault.db, f.input)).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      expect(await f.db.collection("corporations").countDocuments({})).toBe(1);
      expect(
        (await f.db.collection("corporations").findOne({ _id: f.parentId }))?.liquidCapital
      ).toBe(1e8);
      expect((await f.db.collection("federalBudget").findOne({}))?.cash).toBe(100);
      const before = await f.db.collection("corporateSectors").findOne({ _id: f.site });
      expect(before?.corporationId.equals(f.parentId)).toBe(true);
      expect(before?.constructionPropertyTransition).toBeUndefined();
      fault.disarm();
      const results = await Promise.all([spinOff(f.db, f.input), spinOff(f.db, f.input)]);
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      const after = await f.db.collection("corporateSectors").findOne({ _id: f.site });
      expect(after?.corporationId.equals(f.parentId)).toBe(false);
      for (const field of [
        "capitalStock",
        "capacityBookAnchor",
        "inventoryUnits",
        "inventoryValueAnchor",
        "buildQueue",
        "constructionInProgressAnchor",
        "strategyId",
      ])
        expect(after?.[field]).toEqual(before?.[field]);
      const corp = await f.db.collection("corporations").findOne({ _id: f.parentId }),
        treasury = await f.db.collection("federalBudget").findOne({});
      expect(corp!.liquidCapital + treasury!.cash).toBe(1e8 + 100);
    }
  );
});
it("moves selected operations across types into one subsidiary and preserves unselected sites", async () => {
  const f = world();
  const selected = new ObjectId();
  const untouched = new ObjectId();
  f.memory.collection("corporateSectors").docs.push(
    {
      _id: selected,
      corporationId: f.parentId,
      countryId: "US",
      stateId: "NY",
      sectorType: "energy",
      revenue: 200,
      currentGrowthCost: 0,
      capitalStock: 300,
    },
    {
      _id: untouched,
      corporationId: f.parentId,
      countryId: "US",
      stateId: "WA",
      sectorType: "energy",
      revenue: 100,
      currentGrowthCost: 0,
    }
  );
  const result = await spinOff(f.db, {
    ...f.input,
    sectorTypes: ["technology", "energy"],
    sectorIds: [f.site.toString(), selected.toString()],
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const moved = await f.db.collection("corporateSectors").findOne({ _id: selected });
  expect(moved?.corporationId.toString()).toBe(result.newCorporationId);
  expect(moved?.capitalStock).toBe(300);
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: untouched }))?.corporationId
  ).toEqual(f.parentId);
});
it("rolls back a multi-type spin-off if a selected site fails to move", async () => {
  const f = world();
  const second = new ObjectId();
  f.memory.collection("corporateSectors").docs.push({
    _id: second,
    corporationId: f.parentId,
    countryId: "US",
    stateId: "NY",
    sectorType: "energy",
    revenue: 200,
  });
  const fault = withInjectedCrash(f.memory, {
    collection: "corporateSectors",
    op: "updateOne",
    onCall: 2,
    afterWrite: true,
  });
  await expect(
    spinOff(fault.db, { ...f.input, sectorTypes: ["technology", "energy"] })
  ).rejects.toThrow();
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: f.site }))?.corporationId
  ).toEqual(f.parentId);
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: second }))?.corporationId
  ).toEqual(f.parentId);
  expect(await f.db.collection("corporations").countDocuments({})).toBe(1);
});
it("refuses a multi-type selection that omits its primary type", async () => {
  const f = world();
  const energySite = new ObjectId();
  f.memory.collection("corporateSectors").docs.push({
    _id: energySite,
    corporationId: f.parentId,
    countryId: "US",
    stateId: "NY",
    sectorType: "energy",
  });
  const result = await spinOff(f.db, {
    ...f.input,
    sectorTypes: ["technology", "energy"],
    sectorIds: [energySite.toString()],
  });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("primary sector") });
  expect(
    (await f.db.collection("corporateSectors").findOne({ _id: energySite }))?.corporationId
  ).toEqual(f.parentId);
});
