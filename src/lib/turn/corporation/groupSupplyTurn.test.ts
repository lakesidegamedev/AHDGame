import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { buildMarketContext } from "@/lib/market/marketContext";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { registerReservedCorporatePositions } from "@/lib/corporations/corporateOwnership";
import {
  configureGroupSupply,
  groupForecastWriteOps,
  supplyGroupSnapshot,
} from "./groupSupplyTurn";
import type { CorporationLookups } from "./types";
describe("group economic activation gates", () => {
  it("uses the opening control block once without reopening any collection", async () => {
    const { db } = createTransactionalMemoryDb();
    const reads = vi.spyOn(db, "collection");
    const parent = makeCorporation();
    const child = makeCorporation({
      totalShares: 100,
      shareholders: [{ corporationId: parent._id, shares: 30 }],
      subsidiaryFormalizedAtTurn: 1,
    });
    const reserved = [{ corporationId: parent._id, shares: 20 }];
    registerReservedCorporatePositions(child, reserved);
    const opening = () =>
      supplyGroupSnapshot([parent, child], new Map([[child._id.toString(), reserved]]));
    // Neither reserved shares nor unplaced IPO inventory may tip an exact
    // half into control under the supply query's projection.
    child.pendingShareIssuance = {
      remainingShares: 10,
      requestedShares: 10,
      source: "ipo",
      issuedUpfront: true,
      createdAtTurn: 2,
      initialPriceLocal: 1,
    };
    expect(opening().membersByRootId.size).toBe(0);
    reserved[0].shares++;
    const snapshot = opening();
    const market = buildMarketContext("plants");
    expect(await configureGroupSupply(db, market, false, snapshot)).toBeUndefined();
    const groups = await configureGroupSupply(db, market, true, snapshot);
    expect(groups).toBe(snapshot);
    expect(groups?.rootByCorpId.get(child._id.toString())).toBe(parent._id.toString());
    expect(groups?.eligibleManagementRoots).toEqual(new Set([parent._id.toString()]));
    expect(child.shareholders[0].shares).toBe(30);
    expect(reads).not.toHaveBeenCalled();
  });

  it("adds zero group reads and writes unless the coordination gate and plants are enabled", async () => {
    const db = {
      collection: () => {
        throw new Error("unexpected database read");
      },
    } as unknown as Db;
    for (const mode of ["off", "realization", "clearing", "capital", "plants"] as const) {
      for (const enabled of [false, true]) {
        if (mode === "plants" && enabled) continue;
        const market = buildMarketContext(mode);
        expect(await configureGroupSupply(db, market, enabled)).toBeUndefined();
        expect(market.groupSupplyEnabled).toBe(false);
        expect(groupForecastWriteOps(market, {} as CorporationLookups)).toEqual([]);
      }
    }
  });
});
