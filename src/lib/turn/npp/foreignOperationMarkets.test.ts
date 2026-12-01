import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadNppForeignOperationMarkets } from "./foreignOperationMarkets";

const parent = new ObjectId();
const child = new ObjectId();
const owner = new ObjectId();
const corp = (id: ObjectId, holder?: ObjectId) =>
  ({
    _id: id,
    totalShares: 100,
    shareholders: holder ? [{ corporationId: holder, shares: 40 }] : [],
  }) as Corporation;

describe("NPP foreign operation snapshot", () => {
  it("follows reserved control from a preloaded cohort and expires at the boundary", async () => {
    const db = createInMemoryDb();
    const rows = [corp(parent), corp(child, parent)];
    db.seed("foreignOperationsRestrictions", [
      {
        _id: "policy",
        hostCountryId: "US",
        corporationId: parent,
        sectorType: "energy",
        createdBy: owner,
        createdTurn: 1,
        expiresTurn: 10,
      },
    ]);
    db.seed("shareOrders", [
      {
        corporationId: child,
        type: "sell",
        status: "open",
        placerCorporationId: parent,
        sharesRemaining: 20,
      },
    ]);
    db.seed("shareListings", []);
    const before = await loadNppForeignOperationMarkets(db as unknown as Db, 9, [rows[1]], rows);
    expect(before.get(child.toString())).toEqual(new Set([JSON.stringify(["US", "energy"])]));
    await db.collection("shareOrders").deleteMany({});
    expect(await loadNppForeignOperationMarkets(db as unknown as Db, 9, [rows[1]], rows)).toEqual(
      new Map()
    );
    expect(await loadNppForeignOperationMarkets(db as unknown as Db, 10, [rows[1]], rows)).toEqual(
      new Map()
    );
  });
});
