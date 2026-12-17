import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { sectorSalePriceRefusal } from "./sectorSaleRelatedParty";

function fixture() {
  const db = createInMemoryDb();
  const parent = new ObjectId();
  const seller = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    totalShares: 100,
    shareholders: [],
  } as unknown as Corporation;
  const buyer = {
    _id: new ObjectId(),
    userId: new ObjectId(),
    totalShares: 100,
    shareholders: [],
  } as unknown as Corporation;
  db.seed("corporations", [
    { ...seller },
    { ...buyer },
    { _id: parent, totalShares: 100, shareholders: [] },
  ]);
  db.seed("shareOrders", []);
  db.seed("shareListings", []);
  return { db: db as never, memory: db, parent, seller, buyer };
}
describe("sector sale related price", () => {
  it("preserves old listings and equal-reference sales", async () => {
    const { db, seller, buyer } = fixture();
    buyer.userId = seller.userId;
    expect(await sectorSalePriceRefusal(db, seller, buyer, { priceAnchor: 80 })).toBeNull();
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, {
        priceAnchor: 100,
        suggestedPriceAnchor: 100,
      })
    ).toBeNull();
  });
  it.each([80, 120])(
    "refuses related custom prices in either direction: %s",
    async (priceAnchor) => {
      const { db, seller, buyer } = fixture();
      buyer.userId = seller.userId;
      expect(
        await sectorSalePriceRefusal(db, seller, buyer, { priceAnchor, suggestedPriceAnchor: 100 })
      ).toContain("suggested");
    }
  );
  it("allows unrelated discounts and markups", async () => {
    const { db, seller, buyer } = fixture();
    for (const priceAnchor of [80, 120])
      expect(
        await sectorSalePriceRefusal(db, seller, buyer, { priceAnchor, suggestedPriceAnchor: 100 })
      ).toBeNull();
  });
  it("detects a material stake held in reserved orders", async () => {
    const { db, memory, seller, buyer } = fixture();
    memory.seed("shareOrders", [
      {
        corporationId: seller._id,
        type: "sell",
        status: "open",
        placerCorporationId: buyer._id,
        sharesRemaining: 5,
        sharesDebitedAtCreation: true,
      },
    ]);
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, {
        priceAnchor: 80,
        suggestedPriceAnchor: 100,
      })
    ).toContain("suggested");
  });
  it("does not double-count old sale reservations still held in the cap table", async () => {
    const { db, memory, seller, buyer } = fixture();
    seller.shareholders = [{ corporationId: buyer._id, shares: 3 }];
    memory.seed("shareOrders", [
      {
        corporationId: seller._id,
        type: "sell",
        status: "open",
        placerCorporationId: buyer._id,
        sharesRemaining: 3,
      },
    ]);
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, {
        priceAnchor: 80,
        suggestedPriceAnchor: 100,
      })
    ).toBeNull();
  });
  it("detects sibling corporations with a common controller", async () => {
    const { db, parent, seller, buyer } = fixture();
    seller.shareholders = [{ corporationId: parent, shares: 60 }];
    buyer.shareholders = [{ corporationId: parent, shares: 60 }];
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, {
        priceAnchor: 80,
        suggestedPriceAnchor: 100,
      })
    ).toContain("suggested");
  });
  it("detects a common individual controller even when most of their shares are on sale", async () => {
    const { db, memory, seller, buyer } = fixture();
    const controller = new ObjectId();
    seller.shareholders = [{ characterId: controller, shares: 30 }];
    buyer.shareholders = [{ characterId: controller, shares: 60 }];
    memory.seed("shareOrders", [
      {
        corporationId: seller._id,
        characterId: controller,
        type: "sell",
        status: "open",
        sharesRemaining: 25,
        sharesDebitedAtCreation: true,
      },
    ]);
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, {
        priceAnchor: 80,
        suggestedPriceAnchor: 100,
      })
    ).toContain("suggested");
  });
  it("fails closed for malformed reference prices", async () => {
    const { db, seller, buyer } = fixture();
    expect(
      await sectorSalePriceRefusal(db, seller, buyer, { priceAnchor: 80, suggestedPriceAnchor: 0 })
    ).toContain("invalid");
  });
});
