import { expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { whollyOwnedBy } from "./sectorTransferSelection";

function fixture() {
  const memory = createInMemoryDb();
  const parent = new ObjectId(),
    childId = new ObjectId();
  memory.seed("shareOrders", []);
  memory.seed("shareListings", []);
  const child = {
    _id: childId,
    totalShares: 100,
    publicFloat: 0,
    shareholders: [{ corporationId: parent, shares: 100 }],
  } as unknown as Corporation;
  return { memory, db: memory as unknown as Db, parent, child };
}
it("accepts whole direct ownership, including shares escrowed in a parent sell order", async () => {
  const f = fixture();
  f.child.shareholders[0].shares = 70;
  f.memory.seed("shareOrders", [
    {
      corporationId: f.child._id,
      type: "sell",
      status: "open",
      placerCorporationId: f.parent,
      sharesRemaining: 30,
      sharesDebitedAtCreation: true,
    },
  ]);
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(true);
});
it("rejects minority owners, public float, missing shares and malformed totals", async () => {
  const f = fixture();
  f.child.shareholders = [
    { corporationId: f.parent, shares: 90 },
    { characterId: new ObjectId(), shares: 10 },
  ];
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
  f.child.shareholders = [{ corporationId: f.parent, shares: 100 }];
  f.child.publicFloat = 1;
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
  f.child.publicFloat = 0;
  f.child.shareholders[0].shares = 99;
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
  f.child.totalShares = 0;
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
});
it("rejects reserved shares belonging to another holder even if the table claims the parent owns all", async () => {
  const f = fixture();
  f.memory.seed("shareListings", [
    {
      corporationId: f.child._id,
      status: "open",
      sellerCorporationId: new ObjectId(),
      sharesRemaining: 1,
    },
  ]);
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
});

it("does not double-count legacy corporate orders whose shares remain on the cap table", async () => {
  const f = fixture();
  f.memory.seed("shareOrders", [
    {
      corporationId: f.child._id,
      type: "sell",
      status: "open",
      placerCorporationId: f.parent,
      sharesRemaining: 30,
    },
  ]);
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(true);
  f.memory.collection("shareOrders").docs[0].sharesRemaining = 101;
  expect(await whollyOwnedBy(f.db, f.child, f.parent)).toBe(false);
});
