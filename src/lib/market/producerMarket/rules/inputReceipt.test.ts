import { describe, expect, it } from "vitest";
import { buildInputReceipt, needOnlyForRun } from "./inputReceipt";

const base = {
  commodity: "steel",
  neededUnits: 100,
  stockUnits: 10,
  boughtUnits: 50,
  unsoldWithinLimitUnits: 0,
  unsoldAboveLimitUnits: 0,
};

describe("buildInputReceipt", () => {
  it("reports no blocker when the input arrived in full", () => {
    expect(buildInputReceipt({ ...base, boughtUnits: 90 })).toEqual({
      commodity: "steel",
      neededUnits: 100,
      arrivedUnits: 100,
      missingUnits: 0,
    });
  });

  it("keeps the receipt field order and omits the blocker for rounding dust", () => {
    const recorded = { nearestMiss: "buyer_budget" as const, bookHadOffers: true };
    const full = buildInputReceipt({
      ...base,
      boughtUnits: 90 - 1e-10,
      ownSiteUnits: 0,
      recorded,
    });
    expect(full.missingUnits).toBe(0);
    expect(full.ownSiteUnits).toBe(0);
    expect(full).not.toHaveProperty("blocker");
    const short = buildInputReceipt({ ...base, ownSiteUnits: 10, recorded });
    expect(short.blocker).toBe("buyer_budget");
    expect(Object.keys(short)).toEqual([
      "commodity",
      "neededUnits",
      "arrivedUnits",
      "missingUnits",
      "ownSiteUnits",
      "blocker",
    ]);
  });

  it("distinguishes a missing book from a freight capacity shortage", () => {
    const freight = { ...base, commodity: "freight" };
    const recorded = { nearestMiss: null, bookHadOffers: false };
    expect(buildInputReceipt({ ...freight, recorded }).blocker).toBe("no_offers");
    expect(
      buildInputReceipt({
        ...freight,
        recorded: { ...recorded, bookHadOffers: true },
      }).blocker
    ).toBe("freight_capacity");
  });

  it("names sold out sellers when nothing was left unsold", () => {
    const r = buildInputReceipt(base);
    expect(r.missingUnits).toBe(40);
    expect(r.blocker).toBe("sold_out");
  });

  it("names the price when only offers above the limit remained", () => {
    expect(buildInputReceipt({ ...base, unsoldAboveLimitUnits: 500 }).blocker).toBe(
      "price_above_limit"
    );
  });

  it("names a delivery gap when supply within the limit stayed unsold", () => {
    expect(
      buildInputReceipt({ ...base, unsoldWithinLimitUnits: 5, unsoldAboveLimitUnits: 500 }).blocker
    ).toBe("not_delivered");
  });

  it("records own-site units without touching the other fields", () => {
    const plain = buildInputReceipt(base);
    const own = buildInputReceipt({ ...base, ownSiteUnits: 30 });
    expect(own).toEqual({ ...plain, ownSiteUnits: 30 });
    expect(buildInputReceipt(base)).not.toHaveProperty("ownSiteUnits");
  });

  it("never reports more own-site units than were delivered", () => {
    expect(buildInputReceipt({ ...base, ownSiteUnits: 500 }).ownSiteUnits).toBe(50);
  });
});

describe("needOnlyForRun", () => {
  const short = () => buildInputReceipt({ ...base, recorded: undefined });

  it("clears the gap on an input that covered the run another input held back", () => {
    const receipt = short();
    expect(receipt.blocker).toBeDefined();
    needOnlyForRun(receipt, 60);
    expect(receipt).toEqual({
      commodity: "steel",
      neededUnits: 60,
      arrivedUnits: 60,
      missingUnits: 0,
    });
  });

  it("keeps the gap on an input that did not cover that run either", () => {
    const receipt = short();
    needOnlyForRun(receipt, 70);
    expect(receipt).toEqual(short());
  });
});
