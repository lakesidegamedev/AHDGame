import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { CorporationLookups } from "./types";
import { buildGroupSupplyContext } from "./groupSupplyContext";
import { groupOperator } from "@/lib/corporations/groups/operator";
import type { SettleableSupplyAgreement } from "./settleSupplyAgreements";
function fixture() {
  const root = {
    _id: new ObjectId(),
    ceoId: new ObjectId(),
    ceoType: "character",
    totalShares: 100,
    shareholders: [],
    liquidCapital: 1e12,
    groupManagement: { name: "Group", supplyPolicy: "members" },
  } as unknown as Corporation;
  const child = {
    _id: new ObjectId(),
    ceoId: new ObjectId(),
    ceoType: "npp",
    totalShares: 100,
    shareholders: [{ corporationId: root._id, shares: 75 }],
    subsidiaryFormalizedAtTurn: 1,
    liquidCapital: 1e12,
  } as unknown as Corporation;
  const sector = {
    _id: new ObjectId(),
    corporationId: child._id,
    countryId: "US",
    stateId: "US-CA",
    sectorType: "manufacturing",
    revenue: 1e6,
    profitMargin: 30,
    operatingCapacityUnits: 100,
    producedUnits: 80,
  } as CorporateSector;
  const lookups = {
    corporations: [root, child],
    corpById: new Map([
      [root._id.toString(), root],
      [child._id.toString(), child],
    ]),
    sectorsByCorp: new Map([[child._id.toString(), [sector]]]),
    exchangeRatesByCurrency: new Map([["USD", 1]]),
    preset: "2019-default",
    eraUnitScale: 1,
    priceRatioByCommodity: new Map(),
  } as unknown as CorporationLookups;
  return { root, child, sector, lookups };
}
describe("loaded group market context", () => {
  it("reserves both state and corporation-wide buyer commitments exactly once", () => {
    const { child, sector, lookups } = fixture();
    const first = buildGroupSupplyContext(lookups, 20);
    const [commodity, buyers] = [...first.buyersByCommodity][0];
    const units = buyers[0].requiredUnits;
    const agreements = [
      {
        buyerCorpId: child._id.toString(),
        commodity,
        stateId: sector.stateId,
        volumeCap: units * 0.25,
      },
      { buyerCorpId: child._id.toString(), commodity, volumeCap: units * 0.25 },
    ] as SettleableSupplyAgreement[];
    const next = buildGroupSupplyContext(lookups, 20, agreements);
    expect(next.buyersByCommodity.get(commodity)?.[0].contractedUnits).toBeCloseTo(units * 0.5);
    expect(
      next.members.find((m) => m.id === child._id.toString())!.cashAvailableAnchor
    ).toBeLessThan(child.liquidCapital);
  });
  it("keeps every buyer and its commitments when only some sectors sell in this pass", () => {
    const { child, sector, lookups } = fixture();
    const buyer = { ...sector, _id: new ObjectId() };
    const owner = child._id.toString();
    lookups.sectorsByCorp.set(owner, [buyer, sector]);
    const sellerId = sector._id.toString();
    const buyerId = buyer._id.toString();
    const [commodity, rows] = [...buildGroupSupplyContext(lookups, 20).buyersByCommodity][0];
    const agreements = [
      { buyerCorpId: owner, commodity, volumeCap: rows[0].requiredUnits * 1.5 },
    ] as SettleableSupplyAgreement[];
    const full = buildGroupSupplyContext(lookups, 20, agreements);
    const scoped = buildGroupSupplyContext(
      lookups,
      20,
      agreements,
      undefined,
      new Map([[sellerId, owner]])
    );
    expect(scoped.buyersByCommodity).toEqual(full.buyersByCommodity);
    expect(scoped.buyersByCommodity.get(commodity)?.map((b) => b.sectorId)).toEqual([
      buyerId,
      sellerId,
    ]);
    expect(scoped.buyersByCommodity.get(commodity)?.[1].contractedUnits).toBeCloseTo(
      rows[0].requiredUnits / 2
    );
    expect(scoped.locationBySector).toEqual(
      new Map([[sellerId, full.locationBySector.get(sellerId)]])
    );
    expect(scoped.physicalBySectorCommodity).toEqual(
      new Map([[sellerId, full.physicalBySectorCommodity.get(sellerId)]])
    );
    expect(scoped.forecastByRoot).toEqual(full.forecastByRoot);
  });
  it.each(["suspended", "ceoVacant", "state", "cycle"])(
    "rejects invalid parent authority: %s",
    (kind) => {
      const { root, child, lookups } = fixture();
      if (kind === "suspended") root.suspended = true;
      if (kind === "ceoVacant") root.ceoVacant = true;
      if (kind === "state") root.countryOwnerId = "US";
      if (kind === "cycle") {
        root.subsidiaryFormalizedAtTurn = 1;
        root.shareholders = [{ corporationId: child._id, shares: 75 }];
      }
      expect(buildGroupSupplyContext(lookups, 20).members).toEqual([]);
    }
  );
  it("does not treat an NPP caretaker of a player corporation as an autonomous supplier", () => {
    const { root, child } = fixture();
    child.caretakerCeo = { mandate: "active" } as Corporation["caretakerCeo"];
    expect(groupOperator(child, root._id.toString()).operator).toBe("player");
    child.suspended = true;
    expect(groupOperator(child, root._id.toString()).vacant).toBe(true);
  });

  it("opens cross-border lanes when tradeRoutes is null (modern open trade) and respects tradeRoutes embargoes", () => {
    const { lookups } = fixture();
    expect(buildGroupSupplyContext(lookups, 20).tradeOpen).toBeUndefined();

    lookups.tradeRoutes = null;
    const open = buildGroupSupplyContext(lookups, 20);
    expect(open.tradeOpen?.("steel", "CA", "AT")).toBe(true);

    lookups.tradeRoutes = {
      affinityFor: (_c, from, to) => (from === "CA" && to === "AT" ? 1 : 0),
      importCostMultiplierFor: () => 1,
    };
    const filtered = buildGroupSupplyContext(lookups, 20);
    expect(filtered.tradeOpen?.("steel", "CA", "AT")).toBe(true);
    expect(filtered.tradeOpen?.("steel", "CA", "ES")).toBe(false);
  });
});
