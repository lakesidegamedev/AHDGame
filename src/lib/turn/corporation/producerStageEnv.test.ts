import { describe, expect, it } from "vitest";
import { producerStageEnv } from "./producerStageEnv";

describe("producer stage env", () => {
  it("keeps the procurement spill off unless its stage is on", () => {
    expect(producerStageEnv(null).procurementSpillShare).toBe(0);
    expect(producerStageEnv({ producerProcurementSpillShare: 1 }).procurementSpillShare).toBe(0);
    expect(producerStageEnv({ producerProcurementSpillStage: 0 }).procurementSpillShare).toBe(0);
  });

  it("uses the default share when the stage is on and honours an explicit share", () => {
    expect(producerStageEnv({ producerProcurementSpillStage: 1 }).procurementSpillShare).toBe(1);
    expect(
      producerStageEnv({ producerProcurementSpillStage: 1, producerProcurementSpillShare: 0.4 })
        .procurementSpillShare
    ).toBe(0.4);
  });
});

describe("producer stage env shortage growth", () => {
  it("passes the shortage growth stage through and leaves it off by default", () => {
    expect(producerStageEnv(null).shortageGrowthStage).toBeUndefined();
    expect(producerStageEnv({ producerShortageGrowthStage: 1 }).shortageGrowthStage).toBe(1);
  });
});

describe("producer stage env national public demand", () => {
  it("passes the national public demand stage through and leaves it off by default", () => {
    expect(producerStageEnv(null).nationalPublicDemandStage).toBeUndefined();
    expect(
      producerStageEnv({ producerNationalPublicDemandStage: 1 }).nationalPublicDemandStage
    ).toBe(1);
  });
});

describe("producer stage env public home first", () => {
  it("passes the public home-first stage through and leaves it off by default", () => {
    expect(producerStageEnv(null).publicHomeFirstStage).toBeUndefined();
    expect(producerStageEnv({ producerPublicHomeFirstStage: 1 }).publicHomeFirstStage).toBe(1);
  });

  it("passes the public fair-share stage through and leaves it off by default", () => {
    expect(producerStageEnv(null).publicFairShareStage).toBeUndefined();
    expect(producerStageEnv({ producerPublicFairShareStage: 1 }).publicFairShareStage).toBe(1);
  });
});

describe("producer stage env demand floor", () => {
  it("passes the demand floor stage through and leaves it off by default", () => {
    expect(producerStageEnv(null).demandFloorStage).toBeUndefined();
    expect(producerStageEnv({ producerDemandFloorStage: 1 }).demandFloorStage).toBe(1);
  });
});

describe("producer stage env sales advance price", () => {
  it("judges the sales advance at clearing prices only when the stage is on", () => {
    expect(producerStageEnv(null).salesAdvanceAtClearing).toBe(false);
    expect(producerStageEnv({ producerSalesAdvancePriceStage: 0 }).salesAdvanceAtClearing).toBe(
      false
    );
    expect(producerStageEnv({ producerSalesAdvancePriceStage: 1 }).salesAdvanceAtClearing).toBe(
      true
    );
  });
});

describe("producer stage env zombie restart", () => {
  it("lets idle plants probe only when the stage is on", () => {
    expect(producerStageEnv(null).restartProbes).toBe(false);
    expect(producerStageEnv({ producerZombieRestartStage: 0 }).restartProbes).toBe(false);
    expect(producerStageEnv({ producerZombieRestartStage: 1 }).restartProbes).toBe(true);
  });
});

describe("producer stage env wage share", () => {
  it("keeps the wage share off unless its stage is on", () => {
    expect(producerStageEnv(null).wageShareTarget).toBe(0);
    expect(producerStageEnv({ producerWageShareTarget: 0.5 }).wageShareTarget).toBe(0);
  });

  it("uses the default target when the stage is on and honours explicit settings", () => {
    expect(producerStageEnv({ producerWageShareStage: 1 }).wageShareTarget).toBe(0.6);
    expect(producerStageEnv({ producerWageShareStage: 1 }).wageShareSurplusCap).toBe(0.75);
    const set = producerStageEnv({
      producerWageShareStage: 1,
      producerWageShareTarget: 0.5,
      producerWageShareSurplusCap: 0.4,
    });
    expect(set.wageShareTarget).toBe(0.5);
    expect(set.wageShareSurplusCap).toBe(0.4);
  });
});

describe("producer stage env labour-linked wages", () => {
  it("is off unless its stage is on", () => {
    expect(producerStageEnv(null).labourWage).toBeNull();
    expect(producerStageEnv({ producerLabourWageMaxShare: 0.7 }).labourWage).toBeNull();
    expect(producerStageEnv({ producerLabourWageMaxShare: 0.7 }).wageShareTarget).toBe(0);
  });

  it("turns the wage share raise on with defaults and honours explicit settings", () => {
    const on = producerStageEnv({ producerLabourWageStage: 1 });
    expect(on.wageShareTarget).toBe(0.6);
    expect(on.labourWage).toEqual({
      naturalRate: 4.5,
      slackRate: 12,
      maxShare: 0.55,
      floorShare: 0.3,
      step: 0.03,
    });
    const set = producerStageEnv({
      producerLabourWageStage: 1,
      producerLabourWageNaturalRate: 5,
      producerLabourWageSlackRate: 10,
      producerLabourWageMaxShare: 0.7,
      producerLabourWageFloorShare: 0.25,
      producerLabourWageStep: 0.05,
    }).labourWage;
    expect(set).toEqual({
      naturalRate: 5,
      slackRate: 10,
      maxShare: 0.7,
      floorShare: 0.25,
      step: 0.05,
    });
  });
});

describe("producer stage env own-site valuation credit", () => {
  it("is off unless its stage is on", () => {
    expect(producerStageEnv(null).ownSiteValuationCredit).toBe(false);
    expect(producerStageEnv({ fundedValuationOwnSiteCreditStage: 0 }).ownSiteValuationCredit).toBe(
      false
    );
    expect(producerStageEnv({ fundedValuationOwnSiteCreditStage: 1 }).ownSiteValuationCredit).toBe(
      true
    );
  });
});

describe("producer stage env wider economy", () => {
  it("runs the wider economy unless a world switches it off", () => {
    expect(producerStageEnv(null).wideEconomyStage).toBe(1);
    expect(producerStageEnv({}).wideEconomyStage).toBe(1);
    expect(producerStageEnv({ wideEconomyStage: 0 }).wideEconomyStage).toBe(0);
    expect(producerStageEnv({ wideEconomyStage: 2 }).wideEconomyStage).toBe(2);
  });
});

describe("producer stage env extraction rebalance", () => {
  it("keeps extraction rebalance off by default and passes stage and start turn through", () => {
    expect(producerStageEnv(null).extractionRebalanceStage).toBe(0);
    expect(producerStageEnv(null).extractionRebalanceStartTurn).toBeUndefined();
    const on = producerStageEnv({
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 418,
    });
    expect(on.extractionRebalanceStage).toBe(1);
    expect(on.extractionRebalanceStartTurn).toBe(418);
  });
});
