import { describe, it, expect } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import { parentSectorAbandonBarrier } from "./abandonSector";

const parentId = new ObjectId("000000000000000000000001");
const subId = new ObjectId("000000000000000000000002");
const totalShares = 10_000_000;

function sub(over: Partial<Corporation> = {}): Corporation {
  return {
    _id: subId,
    name: "Managed Subsidiary",
    shareholders: [{ corporationId: parentId, shares: Math.round(0.6 * totalShares) }],
    totalShares,
    subsidiaryFormalizedAtTurn: 50,
    ...over,
  } as unknown as Corporation;
}

function parent(over: Partial<Corporation> = {}): Corporation {
  return {
    _id: parentId,
    name: "Parent Group",
    shareholders: [],
    totalShares,
    ...over,
  } as unknown as Corporation;
}

function world(...corps: Corporation[]) {
  const memory = createInMemoryDb();
  memory.seed("corporations", corps);
  return memory;
}

describe("parentSectorAbandonBarrier (unit rule)", () => {
  it("blocks a subsidiary's own open Competition Act case in this industry", async () => {
    const memory = world(
      sub({
        antitrustCase: {
          countryId: "US",
          sectorType: "energy",
          sharePercent: 55,
          thresholdPercent: 50,
          openedTurn: 100,
          decideByTurn: 110,
        },
      }),
      parent()
    );
    const blocked = await parentSectorAbandonBarrier(
      memory as unknown as Db,
      memory.collection("corporations").docs.find((c) => c._id.equals(subId)) as Corporation,
      "energy"
    );
    expect(blocked).toContain("Competition Act");

    const otherIndustry = await parentSectorAbandonBarrier(
      memory as unknown as Db,
      memory.collection("corporations").docs.find((c) => c._id.equals(subId)) as Corporation,
      "retail"
    );
    expect(otherIndustry).toBeNull();
  });

  it("blocks from the group root through the control chain", async () => {
    const memory = world(
      sub(),
      parent({
        antitrustCase: {
          countryId: "US",
          sectorType: "energy",
          sharePercent: 62,
          thresholdPercent: 50,
          openedTurn: 100,
          decideByTurn: 110,
          decision: "order",
          decidedTurn: 105,
        },
      })
    );
    const target = memory
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(await parentSectorAbandonBarrier(memory as unknown as Db, target, "energy")).toContain(
      "Competition Act"
    );
  });

  it("lets a dismissed case through", async () => {
    const memory = world(
      sub(),
      parent({
        antitrustCase: {
          countryId: "US",
          sectorType: "energy",
          sharePercent: 55,
          thresholdPercent: 50,
          openedTurn: 100,
          decideByTurn: 110,
          decision: "dismiss",
          decidedTurn: 108,
        },
      })
    );
    const target = memory
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(await parentSectorAbandonBarrier(memory as unknown as Db, target, "energy")).toBeNull();
  });

  it("blocks an active merger-remedy divestiture for the same industry", async () => {
    const memory = world(
      sub(),
      parent({
        pendingDivestiture: {
          reviewId: new ObjectId(),
          sectorType: "energy",
          dueTurn: 120,
          thresholdPercent: 40,
          countryId: "US",
        },
      })
    );
    const target = memory
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(await parentSectorAbandonBarrier(memory as unknown as Db, target, "energy")).toContain(
      "merger review"
    );
    expect(await parentSectorAbandonBarrier(memory as unknown as Db, target, "retail")).toBeNull();
  });

  it("blocks a control order against the subsidiary itself, not against an ancestor", async () => {
    const withOwnOrder = world(
      sub({
        antitrustDivestiture: {
          reason: "subsidiaryCap",
          countryId: "US",
          rootCorporationId: parentId,
          sinceTurn: 100,
          dueTurn: 118,
        },
      }),
      parent()
    );
    const own = withOwnOrder
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(
      await parentSectorAbandonBarrier(withOwnOrder as unknown as Db, own, "energy")
    ).toContain("give up control");

    const ancestorOrder = world(
      sub(),
      parent({
        antitrustDivestiture: {
          reason: "foreignBan",
          countryId: "US",
          rootCorporationId: parentId,
          sinceTurn: 100,
          dueTurn: 118,
        },
      })
    );
    const target = ancestorOrder
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(
      await parentSectorAbandonBarrier(ancestorOrder as unknown as Db, target, "energy")
    ).toBeNull();
  });

  it("allows a clean chain", async () => {
    const memory = world(sub(), parent());
    const target = memory
      .collection("corporations")
      .docs.find((c) => c._id.equals(subId)) as Corporation;
    expect(await parentSectorAbandonBarrier(memory as unknown as Db, target, "energy")).toBeNull();
  });
});
