import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { loadReceiptLanePrices, receiptProductLanePrices } from "./receiptLanePrices";

function fakeDb(doc: unknown) {
  const findOne = vi.fn(async () => doc);
  return { db: { collection: () => ({ findOne }) } as unknown as Db, findOne };
}

describe("loadReceiptLanePrices", () => {
  it("reads the outcome by the turn engine's id for the receipt's turn", async () => {
    const { db, findOne } = fakeDb({ laneClearingPrices: { "energy|world": 10 } });
    const out = await loadReceiptLanePrices(db, {
      worldEpochId: "epoch-1",
      receiptTurn: 9,
      currentTurn: 10,
    });
    expect(findOne).toHaveBeenCalledWith(
      { _id: "epoch-1:9" },
      { projection: { laneClearingPrices: 1, buyerDemand: 1 } }
    );
    expect(out).toEqual({ laneClearingPrices: { "energy|world": 10 }, laneClearingTurn: 9 });
  });

  it("reads nothing without an epoch, a receipt, or a fresh receipt", async () => {
    for (const args of [
      { worldEpochId: undefined, receiptTurn: 9, currentTurn: 10 },
      { worldEpochId: "e", receiptTurn: undefined, currentTurn: 10 },
      { worldEpochId: "e", receiptTurn: 5, currentTurn: 10 },
    ]) {
      const { db, findOne } = fakeDb({ laneClearingPrices: {} });
      expect(await loadReceiptLanePrices(db, args)).toEqual({});
      expect(findOne).not.toHaveBeenCalled();
    }
  });

  it("returns nothing when the outcome has no lane prices", async () => {
    const { db } = fakeDb({ _id: "epoch-1" });
    expect(
      await loadReceiptLanePrices(db, { worldEpochId: "epoch-1", receiptTurn: 9, currentTurn: 9 })
    ).toEqual({});
  });
});

it("only uses prices from the receipt's own turn and product lanes", () => {
  const products = [
    { commodity: "energy", book: "state:CA" },
    { commodity: "steel", book: "world" },
  ];
  const prices = { "energy|state:CA": 7, "steel|world": 9 };
  expect(receiptProductLanePrices(products, "energy", 10, 10, prices)).toEqual([
    { book: "state:CA", price: 7 },
  ]);
  expect(receiptProductLanePrices(products, "energy", 10, 9, prices)).toEqual([]);
  expect(receiptProductLanePrices(products, "energy", 10, undefined, prices)).toEqual([]);
});
