import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { checkSupplyContractParties } from "./guards";

describe("supply contract counterparty policy", () => {
  it("rejects new terms when either named company blocks the other", async () => {
    const a = new ObjectId();
    const b = new ObjectId();
    const supplier = { _id: a, blockedTradeCorporationIds: [b.toHexString()] } as Corporation;
    const buyer = { _id: b } as Corporation;
    expect(
      await checkSupplyContractParties({} as Db, { supplier, buyer, commodity: "iron" })
    ).toMatch(/blocked trade/);
    supplier.blockedTradeCorporationIds = [];
    buyer.blockedTradeCorporationIds = [a.toHexString()];
    expect(
      await checkSupplyContractParties({} as Db, { supplier, buyer, commodity: "iron" })
    ).toMatch(/blocked trade/);
  });
});
