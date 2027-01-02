import { describe, expect, it } from "vitest";
import {
  readCompanyControls,
  scopedChange,
  siteControlsUpdate,
  type ControlledSite,
  type SiteGoods,
} from "./companyControls";
import type { PricingSetting, Scoped } from "./controlPanel";

const entry = (goods: string[], site: ControlledSite = {}): SiteGoods => ({ site, goods });
const options = { now: new Date(0), capacityLocked: false, restartFields: { restarted: true } };
const usual: PricingSetting = { target: 0, floor: null, tolerance: "quick", inputs: "normal" };

describe("reading the company's settings back from its sites", () => {
  it("shows the usual rules for a company that never touched anything", () => {
    expect(readCompanyControls([entry(["steel"]), entry(["coal"])])).toEqual({
      pricing: { company: usual, byGood: {} },
      production: { company: { output: 0, plantsRunning: 100 }, byGood: {} },
      wage: 100,
      pricingExceptions: 0,
      productionExceptions: 0,
      wageExceptions: 0,
    });
  });

  it("gives a good its own setting when its sites agree, and counts the odd site out", () => {
    const controls = readCompanyControls([
      entry(["steel"], { pricingPosture: 0.1 }),
      entry(["steel"], { pricingPosture: 0.1 }),
      entry(["steel"]),
      entry(["coal"]),
      entry(["coal"]),
      entry(["iron"], { wageLevel: 1.5, mothballed: true }),
    ]);
    expect(controls.pricing.company.target).toBe(0);
    expect(controls.pricing.byGood).toEqual({ steel: { ...usual, target: 10 } });
    expect(controls.pricingExceptions).toBe(1);
    expect(controls.production.byGood).toEqual({ iron: { output: 0, plantsRunning: 0 } });
    expect(controls.wageExceptions).toBe(1);
  });
});

describe("writing what the CEO moved", () => {
  it("reaches every site and leaves untouched settings alone", () => {
    const update = siteControlsUpdate(
      entry(["steel"], { priceFloorMarkup: 0.25 }),
      { pricing: { all: { target: -10 } } },
      options
    );
    expect(update?.$set).toMatchObject({ pricingPosture: -0.1 });
    expect(update?.$set).not.toHaveProperty("priceFloorMarkup");
    expect(update?.$unset ?? {}).not.toHaveProperty("priceFloorMarkup");
  });

  it("stores nothing for a setting back at its usual value", () => {
    const update = siteControlsUpdate(
      entry(["steel"], { priceHoldTurns: null, inputBuying: "any" }),
      { pricing: { all: { tolerance: "quick", inputs: "normal" } } },
      options
    );
    expect(update?.$unset).toMatchObject({ priceHoldTurns: "", inputBuying: "" });
  });

  it("prices a by-product apart from the site's main good", () => {
    const update = siteControlsUpdate(
      entry(["steel", "slag"]),
      { pricing: { goods: { slag: { target: -25, floor: 10 } } } },
      options
    );
    expect(update?.$set).not.toHaveProperty("pricingPosture");
    expect(update?.$set.goodPricing).toEqual({ slag: { posture: -0.25, floorMarkup: 0.1 } });
  });

  it("skips a site that makes none of the goods moved", () => {
    const change = { pricing: { goods: { coal: { target: 5 } } } };
    expect(siteControlsUpdate(entry(["steel"]), change, options)).toBeNull();
  });

  it("pauses and restarts plants, but never at a site that is for sale", () => {
    const pause = { production: { all: { plantsRunning: 0 } } };
    expect(siteControlsUpdate(entry(["steel"]), pause, options)?.$set.mothballed).toBe(true);
    expect(
      siteControlsUpdate(entry(["steel"]), pause, { ...options, capacityLocked: true })
    ).toBeNull();
    const restart = siteControlsUpdate(
      entry(["steel"], { mothballed: true }),
      { production: { all: { plantsRunning: 75 } } },
      options
    );
    expect(restart?.$set).toMatchObject({
      mothballed: false,
      activeCapacityPercent: 75,
      restarted: true,
    });
  });
});

describe("what gets sent", () => {
  const saved: Scoped<PricingSetting> = {
    company: usual,
    byGood: { steel: { ...usual, target: 10 } },
  };

  it("is nothing when nothing moved", () => {
    expect(scopedChange(saved, saved)).toBeUndefined();
  });

  it("names a good with its own setting, so a company change does not reach it", () => {
    const change = scopedChange(saved, { ...saved, company: { ...usual, target: -5 } });
    expect(change).toEqual({ all: { target: -5 }, goods: { steel: {} } });
    expect(
      siteControlsUpdate(entry(["steel"], { pricingPosture: 0.1 }), { pricing: change }, options)
    ).toBeNull();
  });

  it("brings a good back to the company's setting", () => {
    expect(scopedChange(saved, { company: usual, byGood: {} })).toEqual({
      goods: { steel: { target: 0 } },
    });
  });
});
