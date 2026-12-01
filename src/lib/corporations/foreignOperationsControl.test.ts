import { loadForeignOperationsControllers } from "./foreignOperationsControlLoader";
import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  foreignOperationsControlGraph,
  foreignOperationsControllers,
} from "./foreignOperationsControl";

const parent = new ObjectId();
const middle = new ObjectId();
const child = new ObjectId();
const corp = (id: ObjectId, holder?: ObjectId, shares = 0): Corporation =>
  ({
    _id: id,
    totalShares: 100,
    shareholders: holder ? [{ corporationId: holder, shares }] : [],
  }) as Corporation;

const rows = [corp(parent), corp(middle, parent, 40), corp(child, middle, 60)];
const known = new Set(rows.map((row) => row._id.toString()));

describe("foreign operation control snapshot", () => {
  it("includes reserved sell shares and follows nested controlling parents", () => {
    const graph = foreignOperationsControlGraph(
      rows,
      new Map([[middle.toString(), [{ corporationId: parent, shares: 20 }]]])
    );
    expect(foreignOperationsControllers(child.toString(), graph, known)).toEqual([
      child.toString(),
      middle.toString(),
      parent.toString(),
    ]);
    const afterSale = foreignOperationsControlGraph(rows, new Map());
    expect(foreignOperationsControllers(child.toString(), afterSale, known)).toEqual([
      child.toString(),
      middle.toString(),
    ]);
  });
  it("rejects incomplete or cyclic control snapshots", () => {
    expect(() =>
      foreignOperationsControllers(
        child.toString(),
        new Map([[child.toString(), parent.toString()]]),
        new Set([child.toString()])
      )
    ).toThrow();
    expect(() =>
      foreignOperationsControllers(
        child.toString(),
        new Map([[child.toString(), child.toString()]]),
        known
      )
    ).toThrow();
  });
  it("loads only the requested control chains and counts unsold reservations", async () => {
    const db = createInMemoryDb();
    const unrelated = new ObjectId();
    db.seed("corporations", [...rows.map((row) => ({ ...row })), { ...corp(unrelated) }]);
    db.seed("shareOrders", [
      {
        corporationId: middle,
        type: "sell",
        status: "open",
        placerCorporationId: parent,
        sharesRemaining: 20,
      },
    ]);
    db.seed("shareListings", []);
    const loaded = await loadForeignOperationsControllers(db as unknown as Db, [child]);
    expect(loaded.get(child.toString())).toEqual([
      child.toString(),
      middle.toString(),
      parent.toString(),
    ]);
  });
  it("includes unplaced IPO shares in the control snapshot", async () => {
    const db = createInMemoryDb();
    const sub = { ...corp(child, parent, 40), pendingIpoShares: 30 };
    db.seed("corporations", [{ ...corp(parent) }, sub]);
    db.seed("shareOrders", []);
    db.seed("shareListings", []);
    const loaded = await loadForeignOperationsControllers(db as unknown as Db, [child]);
    expect(loaded.get(child.toString())).toEqual([child.toString(), parent.toString()]);
  });
});
