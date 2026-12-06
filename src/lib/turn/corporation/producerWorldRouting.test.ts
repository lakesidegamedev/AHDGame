import { describe, expect, it } from "vitest";
import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import { buildWorldRouteOffers } from "./producerWorldRouting";

describe("buildWorldRouteOffers", () => {
  it("preserves producer and background order and country tags across consumers", () => {
    const plan = {
      id: "plant-1",
      outputs: [
        { commodity: "steel", book: "world" },
        { commodity: "electricity", book: "state:CA" },
        { commodity: "food", book: "world" },
      ],
    } as ProductionPlan;
    const offers = buildWorldRouteOffers(
      [{ plan }],
      [{ id: "background:DE:steel", commodity: "steel", countryId: "DE" }],
      new Map([["plant-1", "US"]])
    );
    expect(offers).toEqual([
      { id: '["plant-1","output","steel"]', commodity: "steel", sellerCountry: "US" },
      { id: '["plant-1","output","food"]', commodity: "food", sellerCountry: "US" },
      { id: "background:DE:steel", commodity: "steel", sellerCountry: "DE" },
    ]);
  });
});
