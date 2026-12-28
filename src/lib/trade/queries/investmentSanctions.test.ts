import { describe, expect, it } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import { checkForeignInvestmentSanctions } from "./investmentSanctions";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";

function lane(doc: Partial<TradeEmbargo>): Partial<TradeEmbargo> {
  return {
    commodity: "all",
    mode: "block",
    direction: "both",
    ...doc,
  };
}

function seedLanes(db: MockDb, rows: Partial<TradeEmbargo>[]) {
  const col = db.collection("tradeEmbargoes");
  col.find.mockImplementation(() => ({
    toArray: async () => rows,
  }));
}

describe("checkForeignInvestmentSanctions", () => {
  it("skips the database for domestic investment", async () => {
    const db = createMockDb();
    const verdict = await checkForeignInvestmentSanctions(db as unknown as Db, {
      ownerCountryId: "RU",
      hostCountryId: "RU",
      currentTurn: 50,
      preset: "2027-default",
      year: 2027,
    });
    expect(verdict).toEqual({ allowed: true });
    expect(db.collection("tradeEmbargoes").find).not.toHaveBeenCalled();
  });

  it("makes one indexed read and blocks active comprehensive bilateral lanes", async () => {
    const db = createMockDb();
    seedLanes(db, [
      lane({
        sourceCountry: "US",
        targetCountry: "CN",
        direction: "both",
      }),
    ]);
    const verdict = await checkForeignInvestmentSanctions(db as unknown as Db, {
      ownerCountryId: "US",
      hostCountryId: "CN",
      currentTurn: 50,
      preset: "2019-default",
      year: 2019,
    });
    expect(verdict).toMatchObject({
      allowed: false,
      reason: "bilateral_sanctions_embargo",
    });
    const col = db.collection("tradeEmbargoes");
    expect(col.find).toHaveBeenCalledTimes(1);
    const filter = col.find.mock.calls[0][0];
    expect(filter).toMatchObject({
      $and: [
        { commodity: "all", mode: "block" },
        {
          $or: [
            { sourceCountry: "US", targetCountry: "CN" },
            { sourceCountry: "CN", targetCountry: "US" },
          ],
        },
      ],
    });
  });

  it("applies the 2027 Western-to-Russia lockout and honors lifted tombstones", async () => {
    const db = createMockDb();
    seedLanes(db, []);
    const locked = await checkForeignInvestmentSanctions(db as unknown as Db, {
      ownerCountryId: "DE",
      hostCountryId: "RU",
      currentTurn: 50,
      preset: "2027-default",
      year: 2027,
    });
    expect(locked).toMatchObject({ allowed: false, reason: "russia_2027_lockout" });

    const liftedDb = createMockDb();
    seedLanes(liftedDb, [
      lane({
        sourceCountry: "DE",
        targetCountry: "RU",
        direction: "both",
        expiresTurn: -1,
      }),
    ]);
    const lifted = await checkForeignInvestmentSanctions(liftedDb as unknown as Db, {
      ownerCountryId: "DE",
      hostCountryId: "RU",
      currentTurn: 50,
      preset: "2027-default",
      year: 2027,
    });
    expect(lifted).toEqual({ allowed: true });
  });

  it("leaves non-Western and non-sanctioned lanes unaffected", async () => {
    const db = createMockDb();
    seedLanes(db, []);
    expect(
      await checkForeignInvestmentSanctions(db as unknown as Db, {
        ownerCountryId: "CN",
        hostCountryId: "RU",
        currentTurn: 50,
        preset: "2027-default",
        year: 2027,
      })
    ).toEqual({ allowed: true });
    expect(
      await checkForeignInvestmentSanctions(db as unknown as Db, {
        ownerCountryId: "US",
        hostCountryId: "BR",
        currentTurn: 50,
        preset: "2027-default",
        year: 2027,
      })
    ).toEqual({ allowed: true });
  });
});
