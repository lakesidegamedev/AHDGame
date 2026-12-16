import { expect, it } from "vitest";
import { createProductionOrderRouter } from "./productionOrderRouting";
import { wideEconomyFillBook } from "./wideEconomyRules";

it("keeps extra supply for final buyers and base supply for unrestricted plant inputs", () => {
  const product = { commodity: "steel", countryId: "US", units: 4 };
  const offer = {
    ...product,
    accountId: "background",
    book: wideEconomyFillBook("world"),
    unitPrice: 3,
  };
  const router = createProductionOrderRouter({
    excludedBuyers: new Set(["blocked"]),
    landedGate: (order) => ({ ...order, eligibleOfferIds: ["mill"] }),
    wideOffers: [{ ...offer, id: "base" }],
    wideBoostOffers: [{ ...offer, id: "extra" }],
    wideExportTo: new Set(),
  });
  const input = {
    ...product,
    id: "recipe",
    accountId: "plant",
    book: "world",
    maximumUnitPrice: 4,
  };
  const blocked = { ...input, id: "excluded", accountId: "blocked" };
  const reserved = { ...input, id: "reserved", supplierOfferId: "mill" };
  const buyer = { ...input, id: "buyer", accountId: "buyer", maximumSpend: 16 };
  const inputs = router.plantInputs([Object.freeze(input), blocked, Object.freeze(reserved)]);
  expect(Object.keys(inputs[0])).toStrictEqual([
    ...Object.keys(input),
    "eligibleOfferIds",
    "fallbackOfferIds",
  ]);
  expect(inputs).toStrictEqual([
    { ...input, eligibleOfferIds: ["mill"], fallbackOfferIds: ["base"] },
    { ...reserved, eligibleOfferIds: ["mill"] },
  ]);
  const expected = {
    ...buyer,
    eligibleOfferIds: ["mill"],
    fallbackOfferIds: ["base", "extra"],
    fallbackCashOnly: true,
  };
  expect(router.finalBuyers([blocked, buyer])).toStrictEqual([expected]);
  expect(router.finalBuyers([{ ...buyer, units: 2, maximumSpend: 8 }])).toStrictEqual([
    { ...expected, units: 2, maximumSpend: 8 },
  ]);
});
