import { describe, it, expect, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import {
  corporationWithReservedHoldings,
  isSittingCeoOfControllingParent,
  loadReservedCorporatePositions,
  loadReservedCorporatePositionsByTarget,
  shouldRedactCorporationForViewer,
  reservedCorporatePositions,
  resolveControllingCorporateParent,
} from "./reservedCorporateHoldings";

const parentId = new ObjectId();
const childId = new ObjectId();

function child(shareholders: Corporation["shareholders"]): Corporation {
  return {
    _id: childId,
    name: "Child",
    totalShares: 100,
    shareholders,
  } as Corporation;
}

describe("reservedCorporatePositions", () => {
  it("groups open corp-placed sell orders for the target", () => {
    const orders = [
      {
        corporationId: childId,
        type: "sell",
        status: "open",
        placerCorporationId: parentId,
        sharesRemaining: 60,
      },
      {
        corporationId: childId,
        type: "buy",
        status: "open",
        placerCorporationId: parentId,
        sharesRemaining: 10,
      },
      {
        corporationId: new ObjectId(),
        type: "sell",
        status: "open",
        placerCorporationId: parentId,
        sharesRemaining: 99,
      },
    ] as ShareOrder[];
    const reserved = reservedCorporatePositions(orders, [], childId);
    expect(reserved).toHaveLength(1);
    expect(reserved[0].corporationId.equals(parentId)).toBe(true);
    expect(reserved[0].shares).toBe(60);
  });

  it("includes open corp listings", () => {
    const listings = [
      {
        corporationId: childId,
        status: "open",
        sellerCorporationId: parentId,
        sharesRemaining: 15,
      },
    ] as ShareListing[];
    const reserved = reservedCorporatePositions([], listings, childId);
    expect(reserved[0].shares).toBe(15);
  });
});

describe("corporationWithReservedHoldings", () => {
  it("adds reserved shares onto an existing corp holder", () => {
    const merged = corporationWithReservedHoldings(
      child([{ corporationId: parentId, shares: 10 }]),
      [{ corporationId: parentId, shares: 50 }]
    );
    expect(merged.shareholders?.[0].shares).toBe(60);
  });

  it("recreates a pulled holder so a 100% reserved sell still shows an owner", () => {
    const merged = corporationWithReservedHoldings(child([]), [
      { corporationId: parentId, shares: 100 },
    ]);
    expect(merged.shareholders).toHaveLength(1);
    expect(merged.shareholders?.[0].corporationId?.equals(parentId)).toBe(true);
    expect(merged.shareholders?.[0].shares).toBe(100);
    const parent = getControllingCorporateParent(merged);
    expect(parent?.corporationId.equals(parentId)).toBe(true);
    expect(parent?.ownershipPct).toBe(100);
  });
});

describe("resolveControllingCorporateParent", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
    db.collection("shareOrders");
    db.collection("shareListings");
  });

  it("returns the parent when live cap table is empty but a reserved sell remains", async () => {
    db.collectionMocks["shareOrders"]!.find = (() => ({
      toArray: async () => [
        {
          corporationId: childId,
          type: "sell",
          status: "open",
          placerCorporationId: parentId,
          sharesRemaining: 80,
        },
      ],
    })) as never;
    const parent = await resolveControllingCorporateParent(db as never, child([]));
    expect(parent?.corporationId.equals(parentId)).toBe(true);
    expect(parent?.ownershipPct).toBe(80);
  });

  it("returns null when nothing is reserved and nobody holds >50%", async () => {
    const parent = await resolveControllingCorporateParent(db as never, child([]));
    expect(parent).toBeNull();
  });
});

describe("isSittingCeoOfControllingParent", () => {
  let db: MockDb;
  const parentCeoUserId = new ObjectId();

  beforeEach(() => {
    db = createMockDb();
    db.collection("shareOrders");
    db.collection("shareListings");
    db.collection("corporations");
  });

  it("is true when the viewer is the sitting CEO of the >50% corporate parent", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue({
      _id: parentId,
      userId: parentCeoUserId,
      ceoVacant: false,
    });
    expect(
      await isSittingCeoOfControllingParent(
        db as never,
        child([{ corporationId: parentId, shares: 80 }]),
        parentCeoUserId.toString()
      )
    ).toBe(true);
  });

  it("is false when the viewer is not the parent CEO", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue({
      _id: parentId,
      userId: parentCeoUserId,
      ceoVacant: false,
    });
    expect(
      await isSittingCeoOfControllingParent(
        db as never,
        child([{ corporationId: parentId, shares: 80 }]),
        new ObjectId().toString()
      )
    ).toBe(false);
  });

  it("is false when the parent CEO seat is vacant", async () => {
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue({
      _id: parentId,
      userId: parentCeoUserId,
      ceoVacant: true,
    });
    expect(
      await isSittingCeoOfControllingParent(
        db as never,
        child([{ corporationId: parentId, shares: 80 }]),
        parentCeoUserId.toString()
      )
    ).toBe(false);
  });

  it("is false when no controlling parent exists", async () => {
    expect(
      await isSittingCeoOfControllingParent(db as never, child([]), parentCeoUserId.toString())
    ).toBe(false);
  });

  it("is false when there is no viewer", async () => {
    expect(
      await isSittingCeoOfControllingParent(
        db as never,
        child([{ corporationId: parentId, shares: 80 }]),
        undefined
      )
    ).toBe(false);
  });
});

describe("loadReservedCorporatePositions", () => {
  it("queries sell orders and listings for the target", async () => {
    const db = createMockDb();
    db.collection("shareOrders");
    db.collection("shareListings");
    db.collectionMocks["shareOrders"]!.find = (() => ({
      toArray: async () => [
        {
          corporationId: childId,
          type: "sell",
          status: "open",
          placerCorporationId: parentId,
          sharesRemaining: 40,
        },
      ],
    })) as never;
    db.collectionMocks["shareListings"]!.find = (() => ({
      toArray: async () => [
        {
          corporationId: childId,
          status: "open",
          sellerCorporationId: parentId,
          sharesRemaining: 10,
        },
      ],
    })) as never;
    const reserved = await loadReservedCorporatePositions(db as never, childId);
    expect(reserved).toHaveLength(1);
    expect(reserved[0].shares).toBe(50);
  });
});

describe("shouldRedactCorporationForViewer", () => {
  let db: MockDb;
  const parentCeoUserId = new ObjectId();
  const subsidiaryCeoUserId = new ObjectId();

  function privateChild(): Corporation {
    return {
      ...child([{ corporationId: parentId, shares: 80 }]),
      isPrivate: true,
      userId: subsidiaryCeoUserId,
    } as Corporation;
  }

  beforeEach(() => {
    db = createMockDb();
    db.collection("shareOrders");
    db.collection("shareListings");
    db.collection("corporations");
    db.collectionMocks["corporations"]!.findOne.mockResolvedValue({
      _id: parentId,
      userId: parentCeoUserId,
      ceoVacant: false,
    });
  });

  it("does not redact a public corporation", async () => {
    const corp = { ...privateChild(), isPrivate: false } as Corporation;
    expect(await shouldRedactCorporationForViewer(db as never, corp, undefined, false)).toBe(false);
  });

  it("does not redact for the subsidiary's own CEO", async () => {
    expect(
      await shouldRedactCorporationForViewer(
        db as never,
        privateChild(),
        subsidiaryCeoUserId.toString(),
        false
      )
    ).toBe(false);
  });

  it("does not redact for the sitting CEO of the controlling parent", async () => {
    expect(
      await shouldRedactCorporationForViewer(
        db as never,
        privateChild(),
        parentCeoUserId.toString(),
        false
      )
    ).toBe(false);
  });

  it("redacts for an unrelated viewer and for anonymous viewers", async () => {
    expect(
      await shouldRedactCorporationForViewer(
        db as never,
        privateChild(),
        new ObjectId().toString(),
        false
      )
    ).toBe(true);
    expect(
      await shouldRedactCorporationForViewer(db as never, privateChild(), undefined, false)
    ).toBe(true);
  });

  it("does not redact for admins or moderators in mod view", async () => {
    expect(
      await shouldRedactCorporationForViewer(db as never, privateChild(), undefined, true)
    ).toBe(false);
    expect(
      await shouldRedactCorporationForViewer(db as never, privateChild(), undefined, false, true)
    ).toBe(false);
  });
});

it("loads all reserved corporate positions in two projected reads without mixing targets", async () => {
  const db = createMockDb();
  const target2 = new ObjectId();
  const holder2 = new ObjectId();
  const orders = [
    {
      corporationId: childId,
      placerCorporationId: parentId,
      type: "sell",
      status: "open",
      sharesRemaining: 20,
    },
    {
      corporationId: target2,
      placerCorporationId: holder2,
      type: "sell",
      status: "open",
      sharesRemaining: 7,
    },
  ];
  const listings = [
    { corporationId: childId, sellerCorporationId: parentId, status: "open", sharesRemaining: 5 },
  ];
  const orderCursor = db.collection("shareOrders").find();
  const listingCursor = db.collection("shareListings").find();
  orderCursor.toArray.mockResolvedValue(orders);
  listingCursor.toArray.mockResolvedValue(listings);
  db.collection("shareOrders").find.mockClear();
  db.collection("shareListings").find.mockClear();
  const result = await loadReservedCorporatePositionsByTarget(db as never);
  expect(result.get(childId.toString())).toEqual([{ corporationId: parentId, shares: 25 }]);
  expect(result.get(target2.toString())).toEqual([{ corporationId: holder2, shares: 7 }]);
  expect(db.collection("shareOrders").find).toHaveBeenCalledTimes(1);
  expect(db.collection("shareListings").find).toHaveBeenCalledTimes(1);
  expect(orderCursor.project).toHaveBeenCalledWith(
    expect.objectContaining({ sharesRemaining: 1, placerCorporationId: 1 })
  );
  expect(listingCursor.project).toHaveBeenCalledWith(
    expect.objectContaining({ sharesRemaining: 1, sellerCorporationId: 1 })
  );
});
