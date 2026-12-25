import { describe, expect, it } from "vitest";
import { COMMODITY_BASE_PRICES } from "@/lib/constants/commodities";
import {
  DEFAULT_DEMAND_SCALE_HOLD_TURNS,
  DEFAULT_DEMAND_SCALE_MAX,
  DEFAULT_DEMAND_SCALE_PLATEAUS,
  DEMAND_SCALE_RAMP_STAGE,
  allocateConservedSpendingPower,
  buildCountryRampTelemetry,
  demandScaleRampActive,
  demandScaleRampMeasureOn,
  normalizeDemandScaleRampConfig,
  scaleWideEconomyOrdersByCountry,
  stepDemandScaleRamp,
  type DemandScaleRampCountryState,
  type DemandScaleRampTelemetry,
} from "./demandScaleRamp";

const CALM_TELEMETRY: DemandScaleRampTelemetry = {
  activeCapacityGdpShare: 0.005,
  avgPriceRatio: 1.0,
  p90PriceRatio: 1.1,
  maxPriceRatio: 1.25,
  shortageGoodShare: 0.05,
  marketFillRate: 0.94,
  profitableSectorShare: 0.92,
  householdWalletTurns: 1.2,
  laborTightness: 0.15,
  extractionCeilingFactor: 1.0,
};

describe("demandScaleRamp rules (M4 milestone plateaus + circuit breakers)", () => {
  it("defaults safely to OFF with standard M4 plateaus and conserved M2 enabled", () => {
    expect(demandScaleRampMeasureOn({})).toBe(false);
    expect(demandScaleRampActive({})).toBe(false);
    expect(demandScaleRampMeasureOn({ demandScaleRampStage: 1 })).toBe(true);
    expect(demandScaleRampActive({ demandScaleRampStage: 1 })).toBe(false);
    expect(demandScaleRampActive({ demandScaleRampStage: 2 })).toBe(true);

    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    expect(cfg.stage).toBe(DEMAND_SCALE_RAMP_STAGE.ACTIVE);
    expect(cfg.paused).toBe(false);
    expect(cfg.maxDemandScale).toBe(DEFAULT_DEMAND_SCALE_MAX);
    expect(cfg.milestonePlateaus).toEqual(DEFAULT_DEMAND_SCALE_PLATEAUS);
    expect(cfg.plateauHoldTurns).toBe(DEFAULT_DEMAND_SCALE_HOLD_TURNS);
    expect(cfg.conserveM2).toBe(true);
  });

  it("pulls gently ahead of active capacity when all gates are calm and obeys the per-turn glide cap", () => {
    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    const prev: DemandScaleRampCountryState = {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 10,
    };
    const out = stepDemandScaleRamp(prev, CALM_TELEMETRY, cfg, 11);
    expect(out.brakeHeat).toBe(0);
    expect(out.tripwireReason).toBeNull();
    expect(out.leadMultiplier).toBeGreaterThan(1.1);
    // Clamped to +3.5%/turn max rise so scale can never jump suddenly.
    expect(out.demandScale).toBeCloseTo(0.005 * (1 + cfg.maxRisePerTurn), 8);
    expect(out.householdSpendingPowerShare).toBeCloseTo(
      out.demandScale * cfg.targetHouseholdPceShare,
      8
    );
    expect(out.residualWideEconomyFactor).toBeCloseTo(1 - out.demandScale, 8);
  });

  it("bounds glide conservatively within the first plateau and blocks plateau unlocks when labor coverage is incomplete", () => {
    const cfg = normalizeDemandScaleRampConfig({
      demandScaleRampStage: 2,
      demandScaleRampGlideShare: 1,
      demandScaleRampMaxRise: 0.1,
    });
    // Near the 1% ceiling, incomplete coverage does not climb to 1% and cannot unlock plateau 1.
    const nearCeilingPrev: DemandScaleRampCountryState = {
      demandScale: 0.0098,
      plateauIndex: 0,
      greenStreakAtPlateau: 11,
      turn: 10,
    };
    const incompleteNearCeiling = stepDemandScaleRamp(
      nearCeilingPrev,
      { ...CALM_TELEMETRY, laborCoverage: 0.5 },
      cfg,
      11
    );
    const fullNearCeiling = stepDemandScaleRamp(nearCeilingPrev, CALM_TELEMETRY, cfg, 11);

    expect(incompleteNearCeiling.demandScale).toBeCloseTo(
      nearCeilingPrev.demandScale * (1 - cfg.maxDropPerTurn),
      12
    );
    expect(fullNearCeiling.demandScale).toBeCloseTo(0.01, 12);
    expect(incompleteNearCeiling.nextState).toMatchObject({
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
    });

    // Starting at low scale (like countries missing regional employment ledgers), incomplete coverage
    // glides conservatively upward toward the 0.35x first-plateau band instead of stalling forever.
    let lowState: DemandScaleRampCountryState = {
      demandScale: 0.0005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 10,
    };
    for (let t = 11; t <= 40; t++) {
      lowState = stepDemandScaleRamp(
        lowState,
        {
          ...CALM_TELEMETRY,
          activeCapacityGdpShare: 0.0005,
          laborTightness: null,
          laborCoverage: 0,
        },
        cfg,
        t
      ).nextState;
    }
    expect(lowState.demandScale).toBeGreaterThan(0.003);
    expect(lowState.demandScale).toBeLessThan(0.0045);
    expect(lowState.plateauIndex).toBe(0);
    expect(lowState.greenStreakAtPlateau).toBe(0);

    // Even if plateauIndex is already > 0, incomplete labor coverage never glides above plateau 0
    // and calmly steps down toward the first-plateau band when above it.
    const abovePlateau0 = stepDemandScaleRamp(
      { demandScale: 0.012, plateauIndex: 1, greenStreakAtPlateau: 0, turn: 10 },
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.005, laborCoverage: 0.5 },
      cfg,
      11
    );
    expect(abovePlateau0.demandScale).toBeCloseTo(0.012 * (1 - cfg.maxDropPerTurn), 12);
  });

  it("freezes scale and plateau unlocks under soft-freeze kill switch (paused = true) while still allowing cooling", () => {
    const pausedCfg = normalizeDemandScaleRampConfig({
      demandScaleRampStage: 2,
      demandScaleRampPaused: true,
    });
    const prev: DemandScaleRampCountryState = {
      demandScale: 0.0098,
      plateauIndex: 0,
      greenStreakAtPlateau: 11,
      turn: 50,
      medianPriceEma: 1.0,
      p90PriceEma: 1.1,
      maxPriceEma: 1.25,
    };
    // Calm turn while paused: zero upward rise, plateau does NOT unlock, streak resets to 0.
    const held = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.01 },
      pausedCfg,
      51
    );
    expect(held.tripwireReason).toBe("operator_paused");
    expect(held.demandScale).toBeLessThanOrEqual(prev.demandScale);
    expect(held.nextState.plateauIndex).toBe(0);
    expect(held.nextState.greenStreakAtPlateau).toBe(0);

    // Overheated turn while paused: circuit breaker STILL cools demand down safely.
    const cooled = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095, avgPriceRatio: 1.6, p90PriceRatio: 2.5 },
      pausedCfg,
      51
    );
    expect(cooled.demandScale).toBeLessThan(prev.demandScale);
    expect(cooled.tripwireReason).toBe("tail_price_spike");
  });

  it("holds each M4 plateau for 12 consecutive green turns before unlocking next and resets on any red turn", () => {
    const cfg = normalizeDemandScaleRampConfig({
      demandScaleRampStage: 2,
      demandScaleRampHoldTurns: 12,
      demandScaleRampPlateaus: [0.01, 0.05, 0.1, 0.25],
    });
    let state: DemandScaleRampCountryState = {
      demandScale: 0.0096,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 99,
    };

    // 11 consecutive green turns at 1% plateau: still held at plateau 0 (1%).
    for (let t = 100; t < 111; t++) {
      const res = stepDemandScaleRamp(
        state,
        { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095 },
        cfg,
        t
      );
      state = res.nextState;
      expect(state.plateauIndex).toBe(0);
      expect(res.activeCeiling).toBe(0.01);
    }
    expect(state.greenStreakAtPlateau).toBe(11);

    // One hot turn breaks the streak back to 0 — cannot sneak past on turn 12!
    const hot = stepDemandScaleRamp(
      state,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095, avgPriceRatio: 1.32 },
      cfg,
      111
    );
    state = hot.nextState;
    expect(state.plateauIndex).toBe(0);
    expect(state.greenStreakAtPlateau).toBe(0);

    // Now 12 uninterrupted green turns unlock plateau 1 (5%).
    for (let t = 112; t < 124; t++) {
      const res = stepDemandScaleRamp(
        state,
        { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095 },
        cfg,
        t
      );
      state = res.nextState;
    }
    expect(state.plateauIndex).toBe(1);
    expect(state.greenStreakAtPlateau).toBe(0);
    const unlocked = stepDemandScaleRamp(
      state,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.011 },
      cfg,
      124
    );
    expect(unlocked.activeCeiling).toBe(0.05);
  });

  it("ignores a single mild outlier (e.g. military ordnance at 2.1x) while braking on broad p90 or extreme max spikes", () => {
    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    const prev: DemandScaleRampCountryState = {
      demandScale: 0.004,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 10,
      medianPriceEma: 1.0,
      p90PriceEma: 1.1,
      maxPriceEma: 1.25,
    };
    const singleOutlier = stepDemandScaleRamp(
      prev,
      {
        ...CALM_TELEMETRY,
        avgPriceRatio: 1.05,
        medianPriceRatio: 1.01,
        p90PriceRatio: 1.12,
        maxPriceRatio: 2.1,
      },
      cfg,
      11
    );
    expect(singleOutlier.brakeHeat).toBe(0);
    expect(singleOutlier.tripwireReason).toBeNull();

    const broadTailSpike = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, avgPriceRatio: 1.12, p90PriceRatio: 2.05, maxPriceRatio: 2.4 },
      cfg,
      11
    );
    expect(broadTailSpike.brakeHeat).toBe(1);
    expect(broadTailSpike.tripwireReason).toBe("tail_price_spike");
    expect(broadTailSpike.leadMultiplier).toBeLessThanOrEqual(1.0);
  });

  it("auto-parks cleanly without forced contraction when physical labor or extraction walls bind", () => {
    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    const prev: DemandScaleRampCountryState = {
      demandScale: 0.009,
      plateauIndex: 0,
      greenStreakAtPlateau: 5,
      turn: 20,
    };
    const laborBound = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.009, laborTightness: 1.05 },
      cfg,
      21
    );
    expect(laborBound.tripwireReason).toBe("physical_supply_wall");
    expect(laborBound.severeOverheat).toBe(0);
    expect(laborBound.leadMultiplier).toBe(1.0);
    expect(laborBound.demandScale).toBeCloseTo(prev.demandScale, 12);
    expect(laborBound.nextState.greenStreakAtPlateau).toBe(0);

    const resourceBound = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.009, extractionCeilingFactor: 0.72 },
      cfg,
      21
    );
    expect(resourceBound.tripwireReason).toBe("physical_supply_wall");
    expect(resourceBound.severeOverheat).toBe(0);
    expect(resourceBound.brakeHeat).toBeGreaterThanOrEqual(0.5);
    expect(resourceBound.demandScale).toBeCloseTo(prev.demandScale, 12);
  });

  it("is replay-idempotent when called again on the same turn", () => {
    const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
    const first = stepDemandScaleRamp(null, CALM_TELEMETRY, cfg, 42);
    const replay = stepDemandScaleRamp(first.nextState, CALM_TELEMETRY, cfg, 42);
    expect(replay.demandScale).toBe(first.demandScale);
    expect(replay.nextState).toEqual(first.nextState);
  });

  it("allocates conserved spending-power transfers strictly within available externalBroadMoney without overdraft", () => {
    const rows = allocateConservedSpendingPower({
      requests: [
        { walletId: "hh:US:CA", countryId: "US", amountAnchor: 600 },
        { walletId: "hh:US:TX", countryId: "US", amountAnchor: 400 },
        { walletId: "hh:IE:DUB", countryId: "IE", amountAnchor: 100 },
      ],
      availableBroadMoneyAnchorByCountry: new Map([
        ["US", 500], // half of requested 1000 -> pro-rata 50%
        ["IE", 0], // empty pool -> 0 allocated, zero overdraft
      ]),
    });
    const byId = new Map(rows.map((r) => [r.walletId, r]));
    expect(byId.get("hh:US:CA")?.amountAnchor).toBeCloseTo(300, 6);
    expect(byId.get("hh:US:CA")?.shortfallAnchor).toBeCloseTo(300, 6);
    expect(byId.get("hh:US:TX")?.amountAnchor).toBeCloseTo(200, 6);
    expect(byId.get("hh:IE:DUB")?.amountAnchor).toBe(0);
    expect(byId.get("hh:IE:DUB")?.shortfallAnchor).toBe(100);
  });

  it("derives telemetry from country books and tapers wideEconomy orders cleanly to zero at 100% scale", () => {
    const tel = buildCountryRampTelemetry({
      countryId: "US",
      activeCapacityVaAnchor: 5_000,
      bookGdpPerTurnAnchor: 100_000,
      priceRatios: [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.2, 2.2],
      priorBookRows: [
        { countryId: "US", commodity: "food", supply: 100, demand: 95, filled: 95 },
        { countryId: "US", commodity: "steel", supply: 100, demand: 130, filled: 100 },
      ],
      sectors: [
        { profit: 100, extractionUtilization: 0.95 },
        { profit: -10, extractionUtilization: 0.8 },
      ],
      laborTightness: 0.4,
      householdWalletCashAnchor: 150,
      householdTurnIncomeAnchor: 100,
    });
    expect(tel.activeCapacityGdpShare).toBeCloseTo(0.05, 6);
    expect(tel.maxPriceRatio).toBe(2.2);
    expect(tel.p90PriceRatio).toBe(1.2);
    expect(tel.shortageGoodShare).toBe(0.5);
    const expectedWeightedFill =
      (95 * COMMODITY_BASE_PRICES.food + 100 * COMMODITY_BASE_PRICES.steel) /
      (95 * COMMODITY_BASE_PRICES.food + 130 * COMMODITY_BASE_PRICES.steel);
    expect(tel.marketFillRate).toBeCloseTo(expectedWeightedFill, 6);
    expect(tel.profitableSectorShare).toBe(0.5);
    expect(tel.extractionCeilingFactor).toBeCloseTo(0.875, 6);
    expect(tel.householdWalletTurns).toBe(1.5);

    const tapered = scaleWideEconomyOrdersByCountry(
      [
        {
          id: "w1",
          accountId: "wide:US",
          countryId: "US",
          commodity: "food",
          book: "world",
          units: 100,
          maximumUnitPrice: 10,
          maximumSpend: 1000,
        },
        {
          id: "w2",
          accountId: "wide:UK",
          countryId: "UK",
          commodity: "food",
          book: "world",
          units: 100,
          maximumUnitPrice: 10,
          maximumSpend: 1000,
        },
      ],
      new Map([
        ["US", 0.75],
        ["UK", 0],
      ])
    );
    expect(tapered).toHaveLength(1);
    expect(tapered[0]?.units).toBe(75);
    expect(tapered[0]?.maximumSpend).toBe(750);
  });

  it("resets plateau hold streak on a green dip below plateau or a skipped turn while preserving same-turn replay", () => {
    const cfg = normalizeDemandScaleRampConfig({
      demandScaleRampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      demandScaleRampHoldTurns: 4,
    });
    const atPlateau: DemandScaleRampTelemetry = {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.0095,
    };
    const belowPlateau: DemandScaleRampTelemetry = {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.004,
    };

    // Build a 3-turn streak near the 1% plateau.
    let state: DemandScaleRampCountryState = {
      demandScale: 0.0098,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 10,
    };
    for (let t = 11; t <= 13; t++) {
      state = stepDemandScaleRamp(state, atPlateau, cfg, t).nextState;
    }
    expect(state.plateauIndex).toBe(0);
    expect(state.greenStreakAtPlateau).toBe(3);

    // Same-turn replay preserves exact streak and scale without double-stepping.
    const replayed = stepDemandScaleRamp(state, atPlateau, cfg, 13);
    expect(replayed.nextState).toEqual(state);

    // A green turn below the plateau must reset the hold streak to 0.
    const dipped = stepDemandScaleRamp({ ...state, demandScale: 0.005 }, belowPlateau, cfg, 14);
    expect(dipped.nextState.plateauIndex).toBe(0);
    expect(dipped.nextState.greenStreakAtPlateau).toBe(0);

    // A skipped turn (turn 13 -> turn 15) must reset the prior streak before counting turn 15.
    const skipped = stepDemandScaleRamp(state, atPlateau, cfg, 15);
    expect(skipped.nextState.plateauIndex).toBe(0);
    expect(skipped.nextState.greenStreakAtPlateau).toBe(1);
  });

  it("measures marketFillRate as base-price-weighted fulfilled demand over requested demand", () => {
    // 100 supplied, 200 requested, 100 filled => 50% demand fulfillment (fails 85% gate).
    const shortBook = buildCountryRampTelemetry({
      countryId: "US",
      activeCapacityVaAnchor: 1_000,
      bookGdpPerTurnAnchor: 100_000,
      priceRatios: [1.0],
      priorBookRows: [
        { countryId: "US", commodity: "food", supply: 100, demand: 200, filled: 100 },
      ],
    });
    expect(shortBook.marketFillRate).toBeCloseTo(0.5, 6);

    // 100 supplied, 50 requested, 50 filled => 100% demand fulfillment (passes 85% gate).
    const surplusBook = buildCountryRampTelemetry({
      countryId: "US",
      activeCapacityVaAnchor: 1_000,
      bookGdpPerTurnAnchor: 100_000,
      priceRatios: [1.0],
      priorBookRows: [{ countryId: "US", commodity: "food", supply: 100, demand: 50, filled: 50 }],
    });
    expect(surplusBook.marketFillRate).toBeCloseTo(1.0, 6);

    // Comparable weighting across commodities: high-unit cheap good filled cannot mask unfilled expensive good.
    const mixedBook = buildCountryRampTelemetry({
      countryId: "US",
      activeCapacityVaAnchor: 1_000,
      bookGdpPerTurnAnchor: 100_000,
      priceRatios: [1.0],
      priorBookRows: [
        { countryId: "US", commodity: "natural_gas", supply: 1000, demand: 1000, filled: 1000 },
        { countryId: "US", commodity: "vehicles", supply: 10, demand: 10, filled: 0 },
      ],
    });
    const expectedMixed =
      (1000 * COMMODITY_BASE_PRICES.natural_gas) /
      (1000 * COMMODITY_BASE_PRICES.natural_gas + 10 * COMMODITY_BASE_PRICES.vehicles);
    expect(mixedBook.marketFillRate).toBeCloseTo(expectedMixed, 6);
    expect(mixedBook.marketFillRate).toBeLessThan(0.15);

    // Reservation + fallback double-counting inflates raw `demand` above supply; telemetry
    // uses deduplicated first-choice demand (`requested - spilloverRequested`) so a surplus
    // market is not misclassified as short or under-filled.
    const deduplicatedBook = buildCountryRampTelemetry({
      countryId: "US",
      activeCapacityVaAnchor: 1_000,
      bookGdpPerTurnAnchor: 100_000,
      priceRatios: [1.0],
      priorBookRows: [
        {
          countryId: "US",
          commodity: "coal",
          supply: 380,
          demand: 827,
          requested: 320,
          spilloverRequested: 11,
          filled: 309,
        },
      ],
    });
    expect(deduplicatedBook.shortageGoodShare).toBe(0);
    expect(deduplicatedBook.marketFillRate).toBeCloseTo(1.0, 6);
  });
});

it("treats a fully exhausted active extraction allocation as a physical supply brake", () => {
  const telemetry = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 500,
    bookGdpPerTurnAnchor: 10_000,
    priceRatios: [1],
    sectors: [{ extractionUtilization: null }, { extractionUtilization: 0 }],
  });
  expect(telemetry.extractionCeilingFactor).toBe(0);
  expect(
    stepDemandScaleRamp(undefined, telemetry, normalizeDemandScaleRampConfig({}), 12).tripwireReason
  ).toBe("physical_supply_wall");
});

it("starts at the configured legacy household top-up rate before taking its first glide step", () => {
  const legacyShare = 0.0000714;
  const config = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    householdSpendingPowerShare: legacyShare,
  });
  const first = stepDemandScaleRamp(undefined, CALM_TELEMETRY, config, 362);
  const second = stepDemandScaleRamp(first.nextState, CALM_TELEMETRY, config, 363);
  expect(first.householdSpendingPowerShare).toBeCloseTo(legacyShare, 12);
  expect(second.householdSpendingPowerShare).toBeGreaterThan(legacyShare);
  expect(second.householdSpendingPowerShare).toBeLessThanOrEqual(
    legacyShare * (1 + config.maxRisePerTurn) + Number.EPSILON
  );
});

it("does not trap legacy high flat/cooling prices while still braking on new price acceleration", () => {
  const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
  // Turn-367-like legacy distribution: 8 shortage goods 3.3x..5.9x, oversupplied goods 0.43x..1.02x.
  const legacyPrices = [
    5.9, 5.9, 5.07, 4.47, 4.06, 3.9, 3.63, 3.31, 2.58, 2.37, 2.26, 1.87, 1.77, 1.69, 1.5, 1.31,
    1.27, 1.24, 1.23, 1.2, 1.12, 1.02, 1.02, 0.99, 0.87, 0.84, 0.43,
  ];
  const tel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 5_000,
    bookGdpPerTurnAnchor: 1_000_000,
    priceRatios: legacyPrices,
    laborTightness: 0.2,
    householdWalletCashAnchor: 120,
    householdTurnIncomeAnchor: 100,
  });
  expect(tel.medianPriceRatio).toBeCloseTo(1.69, 6);
  expect(tel.p90PriceRatio).toBeCloseTo(5.07, 6);
  expect(tel.maxPriceRatio).toBeCloseTo(5.9, 6);

  const flatTelemetry: DemandScaleRampTelemetry = {
    ...tel,
    shortageGoodShare: 0.35,
    profitableSectorShare: 0.45, // deflationary oversupply in non-shortage sectors
  };
  const turn1 = stepDemandScaleRamp(
    { demandScale: 0.004, plateauIndex: 0, greenStreakAtPlateau: 0, turn: 366 },
    flatTelemetry,
    cfg,
    367
  );
  expect(turn1.brakeHeat).toBe(0);
  expect(turn1.severeOverheat).toBe(0);
  expect(turn1.tripwireReason).toBeNull();
  expect(turn1.leadMultiplier).toBeGreaterThan(1.1);

  // Prices cool slightly on turn 368 while oversupplied sectors remain unprofitable: still full lead!
  const coolingTelemetry: DemandScaleRampTelemetry = {
    ...flatTelemetry,
    medianPriceRatio: 1.65,
    p90PriceRatio: 4.95,
    maxPriceRatio: 5.8,
  };
  const turn2 = stepDemandScaleRamp(turn1.nextState, coolingTelemetry, cfg, 368);
  expect(turn2.brakeHeat).toBe(0);
  expect(turn2.leadMultiplier).toBeGreaterThan(1.1);
  expect(turn2.demandScale).toBeGreaterThan(turn1.demandScale);

  // Same-turn replay preserves EMAs & state verbatim.
  expect(stepDemandScaleRamp(turn2.nextState, coolingTelemetry, cfg, 368).nextState).toEqual(
    turn2.nextState
  );

  // Now if broad prices actually surge +15% above rolling baseline, momentum brakes fire cleanly!
  const surge = stepDemandScaleRamp(
    turn2.nextState,
    {
      ...coolingTelemetry,
      medianPriceRatio: 1.95,
      p90PriceRatio: 5.9,
      maxPriceRatio: 6.5,
    },
    cfg,
    369
  );
  expect(surge.brakeHeat).toBe(1);
  expect(surge.severeOverheat).toBeGreaterThan(0);
  expect(surge.leadMultiplier).toBeLessThan(1.0);
});

it("averages extraction utilization across sectors so one depleted mine does not freeze the country", () => {
  const tel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 5_000,
    bookGdpPerTurnAnchor: 1_000_000,
    priceRatios: [1.0],
    sectors: [
      { profit: 100, extractionUtilization: 1.0 },
      { profit: 100, extractionUtilization: 1.0 },
      { profit: 100, extractionUtilization: 1.0 },
      { profit: 100, extractionUtilization: 1.0 },
      { profit: 100, extractionUtilization: 0.6 },
    ],
  });
  expect(tel.extractionCeilingFactor).toBeCloseTo(0.92, 6);
  const res = stepDemandScaleRamp(
    { demandScale: 0.004, plateauIndex: 0, greenStreakAtPlateau: 0, turn: 10 },
    tel,
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    11
  );
  expect(res.tripwireReason).toBeNull();
  expect(res.brakeHeat).toBe(0);
});

it("reaches the 1% plateau within 48 turns when glide tuning is configured and snaps back on inflation", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMaxRise: 0.1,
    demandScaleRampMaxLead: 0.35,
    demandScaleRampGlideShare: 1,
  });
  let state: DemandScaleRampCountryState | undefined;
  let lastDecision = stepDemandScaleRamp(
    state,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0008 },
    cfg,
    1
  );
  state = lastDecision.nextState;
  for (let t = 2; t <= 48; t++) {
    lastDecision = stepDemandScaleRamp(
      state,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0008 * Math.pow(1.02, t - 1) },
      cfg,
      t
    );
    state = lastDecision.nextState;
  }
  expect(lastDecision.demandScale).toBeCloseTo(0.01, 6);

  // Moderate caution brake (brakeHeat = 0.5, severeOverheat = 0) zeroes glide and holds demandScale steady
  // instead of ratcheting down -4%/turn and crashing newly built factories.
  const partialBrake = stepDemandScaleRamp(
    state,
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.002,
      avgPriceRatio: 1.065,
      medianPriceRatio: 1.065, // +6.5% drift => brakeHeat = 0.5, severeOverheat = 0
      p90PriceRatio: 1.1,
    },
    cfg,
    49
  );
  expect(partialBrake.brakeHeat).toBeCloseTo(0.5, 6);
  expect(partialBrake.severeOverheat).toBe(0);
  expect(partialBrake.demandScale).toBeCloseTo(state.demandScale, 12);

  // If broad inflation accelerates sharply (severeOverheat > 0), demand cools smoothly below prevScale.
  const overheated = stepDemandScaleRamp(
    state,
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.002,
      avgPriceRatio: 1.2,
      medianPriceRatio: 1.2,
      p90PriceRatio: 1.35,
    },
    cfg,
    49
  );
  expect(overheated.brakeHeat).toBe(1);
  expect(overheated.severeOverheat).toBeCloseTo(1, 12);
  expect(overheated.demandScale).toBeCloseTo(
    state.demandScale * (1 - cfg.severeCoolingPerTurn),
    12
  );
});

it("blocks plateau unlocks whenever shortage_breadth (or any brake) is active", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampHoldTurns: 12,
    demandScaleRampPlateaus: [0.01, 0.05],
  });
  const stateNearUnlock: DemandScaleRampCountryState = {
    demandScale: 0.0098,
    plateauIndex: 0,
    greenStreakAtPlateau: 11,
    turn: 99,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.1,
  };
  // All non-shortage gates are green, but shortage_breadth trips (shortageGoodShare = 0.70 > 0.45).
  const blocked = stepDemandScaleRamp(
    stateNearUnlock,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095, shortageGoodShare: 0.7 },
    cfg,
    100
  );
  expect(blocked.tripwireReason).toBe("shortage_breadth");
  expect(blocked.brakeHeat).toBeGreaterThan(0);
  expect(blocked.nextState.plateauIndex).toBe(0);
  expect(blocked.nextState.greenStreakAtPlateau).toBe(0);
});

it("tapers glideShare smoothly under mild brakeHeat (< 0.5) and holds steady at tripwire heat (>= 0.5) without severe overheat", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMaxRise: 0.1,
    demandScaleRampMaxLead: 0.14,
    demandScaleRampGlideShare: 1,
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.002,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 10,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.1,
  };
  // Mild heat (~0.25 from walletTurns = 2.9): glide tapers to ~50% rather than hard-stalling at capacityTarget.
  const mild = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0018, householdWalletTurns: 2.9 },
    cfg,
    11
  );
  const noGlide = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0018, householdWalletTurns: 2.9 },
    { ...cfg, glideShare: 0 },
    11
  );
  expect(mild.brakeHeat).toBeCloseTo(0.25, 6);
  expect(mild.tripwireReason).toBeNull();
  expect(mild.demandScale).toBeGreaterThan(noGlide.demandScale);

  // At brakeHeat >= 0.5 (tripwire active, severeOverheat = 0): glide zeroes and demandScale holds at prev.demandScale.
  const atTripwire = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0018, householdWalletTurns: 3.1 },
    cfg,
    11
  );
  const atTripwireNoGlide = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0018, householdWalletTurns: 3.1 },
    { ...cfg, glideShare: 0 },
    11
  );
  expect(atTripwire.brakeHeat).toBeCloseTo(0.5, 6);
  expect(atTripwire.severeOverheat).toBe(0);
  expect(atTripwire.tripwireReason).toBe("wallet_overhang");
  expect(atTripwire.demandScale).toBeCloseTo(prev.demandScale, 12);
  expect(atTripwire.demandScale).toBeCloseTo(atTripwireNoGlide.demandScale, 12);
});

it("clears extraction wall heat at 0.85 utilization while still braking below 0.82", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampHoldTurns: 12,
    demandScaleRampPlateaus: [0.01, 0.05],
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.0098,
    plateauIndex: 0,
    greenStreakAtPlateau: 5,
    turn: 20,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.1,
  };
  const healthyExt = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095, extractionCeilingFactor: 0.85 },
    cfg,
    21
  );
  expect(healthyExt.brakeHeat).toBe(0);
  expect(healthyExt.tripwireReason).toBeNull();
  expect(healthyExt.nextState.greenStreakAtPlateau).toBe(6);

  const tightExt = stepDemandScaleRamp(
    prev,
    { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.0095, extractionCeilingFactor: 0.75 },
    cfg,
    21
  );
  expect(tightExt.brakeHeat).toBeGreaterThanOrEqual(0.5);
  expect(tightExt.tripwireReason).toBe("physical_supply_wall");
  expect(tightExt.nextState.greenStreakAtPlateau).toBe(0);
});

it("widens tail-price deadband during broad disinflation while still catching extreme tail spikes and inflationary drift", () => {
  const cfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.004,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 434,
    medianPriceEma: 2.6,
    p90PriceEma: 5.3,
    maxPriceEma: 6.3,
    shortageShareEma: 0.22,
  };

  // Broad disinflation (median falling -4%) with one hot p90 sector (+10% over EMA): does not stall ramp.
  const disinflationOutlier = stepDemandScaleRamp(
    prev,
    {
      ...CALM_TELEMETRY,
      medianPriceRatio: 2.5,
      p90PriceRatio: 5.83, // +10% drift
      maxPriceRatio: 6.35,
    },
    cfg,
    435
  );
  expect(disinflationOutlier.medianPriceDrift).toBeLessThan(0);
  expect(disinflationOutlier.brakeHeat).toBe(0);
  expect(disinflationOutlier.tripwireReason).toBeNull();

  // Same +10% p90 drift when median prices are rising (+1% drift): still brakes at 0.5 immediately.
  const inflationaryDrift = stepDemandScaleRamp(
    prev,
    {
      ...CALM_TELEMETRY,
      medianPriceRatio: 2.63,
      p90PriceRatio: 5.83,
      maxPriceRatio: 6.35,
    },
    cfg,
    435
  );
  expect(inflationaryDrift.medianPriceDrift).toBeGreaterThan(0);
  expect(inflationaryDrift.brakeHeat).toBeCloseTo(0.5, 2);
  expect(inflationaryDrift.tripwireReason).toBe("tail_price_spike");

  // Extreme p90 surge (+25% over EMA) STILL triggers tail_price_spike even during broad disinflation.
  const extremeTailDuringDisinflation = stepDemandScaleRamp(
    prev,
    {
      ...CALM_TELEMETRY,
      medianPriceRatio: 2.5,
      p90PriceRatio: 6.625, // +25% drift
      maxPriceRatio: 6.8,
    },
    cfg,
    435
  );
  expect(extremeTailDuringDisinflation.brakeHeat).toBeGreaterThanOrEqual(0.5);
  expect(extremeTailDuringDisinflation.tripwireReason).toBe("tail_price_spike");
});

it("holds demandScale steady across sustained caution brakes and cools proportionally to severeOverheat", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMaxRise: 0.1,
    demandScaleRampMaxLead: 0.35,
    demandScaleRampGlideShare: 1,
  });
  let state: DemandScaleRampCountryState = {
    demandScale: 0.008,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 447,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.15,
  };

  // Sustained caution-only brakes (wallet overhang + low fill rate during disinflation) hold scale at 0.008.
  for (let t = 448; t < 458; t++) {
    const res = stepDemandScaleRamp(
      state,
      {
        ...CALM_TELEMETRY,
        activeCapacityGdpShare: 0.002,
        marketFillRate: 0.68,
        householdWalletTurns: 3.4,
      },
      cfg,
      t
    );
    expect(res.brakeHeat).toBeGreaterThanOrEqual(0.5);
    expect(res.severeOverheat).toBe(0);
    expect(res.demandScale).toBeCloseTo(0.008, 12);
    state = res.nextState;
  }

  // Mild severeOverheat (+14% median price drift => severeOverheat = 0.25) cools gently at severeCoolingPerTurn (0.04 * 0.25).
  const mildOverheat = stepDemandScaleRamp(
    state,
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.002,
      avgPriceRatio: 1.14,
      medianPriceRatio: 1.14,
    },
    cfg,
    458
  );
  expect(mildOverheat.severeOverheat).toBeCloseTo(0.25, 6);
  expect(mildOverheat.demandScale).toBeCloseTo(0.008 * (1 - cfg.severeCoolingPerTurn * 0.25), 12);
});

it("smooths fill-rate and shortage brakes during broad disinflation while preserving plateau unlock gates and inflationary sensitivity", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMaxRise: 0.1,
    demandScaleRampMaxLead: 0.35,
    demandScaleRampGlideShare: 1,
    demandScaleRampHoldTurns: 12,
    demandScaleRampPlateaus: [0.01, 0.05],
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.003,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 465,
    medianPriceEma: 1.2,
    p90PriceEma: 3.0,
    maxPriceEma: 4.5,
    shortageShareEma: 0.22,
  };

  // Disinflation + 87.5% fill rate + 26% short services (live T466 profile): zero brakeHeat, climbs cleanly.
  const disinflationClimb = stepDemandScaleRamp(
    prev,
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.0015,
      medianPriceRatio: 1.16,
      p90PriceRatio: 3.1,
      maxPriceRatio: 4.5,
      marketFillRate: 0.875,
      shortageGoodShare: 0.26,
      householdWalletTurns: 2.5,
    },
    cfg,
    466
  );
  expect(disinflationClimb.brakeHeat).toBe(0);
  expect(disinflationClimb.tripwireReason).toBeNull();
  expect(disinflationClimb.demandScale).toBeCloseTo(0.003 * 1.1, 12);

  // Disinflation + 82% fill rate: glides smoothly to plateau 0, yet still cannot unlock plateau 1 (< 85% fill).
  const blockedUnlock = stepDemandScaleRamp(
    { ...prev, demandScale: 0.0098, greenStreakAtPlateau: 11 },
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.0095,
      medianPriceRatio: 1.16,
      p90PriceRatio: 3.1,
      maxPriceRatio: 4.5,
      marketFillRate: 0.82,
      shortageGoodShare: 0.26,
    },
    cfg,
    466
  );
  expect(blockedUnlock.brakeHeat).toBe(0);
  expect(blockedUnlock.nextState.plateauIndex).toBe(0);
  expect(blockedUnlock.nextState.greenStreakAtPlateau).toBe(0);

  // Same 77% fill rate under positive price drift: promptly trips shortage_breadth and holds scale.
  const inflationaryFillShortage = stepDemandScaleRamp(
    prev,
    {
      ...CALM_TELEMETRY,
      activeCapacityGdpShare: 0.0015,
      medianPriceRatio: 1.22, // +1.67% positive drift
      p90PriceRatio: 3.0,
      maxPriceRatio: 4.5,
      marketFillRate: 0.77,
      shortageGoodShare: 0.22,
    },
    cfg,
    466
  );
  expect(inflationaryFillShortage.brakeHeat).toBeGreaterThanOrEqual(0.5);
  expect(inflationaryFillShortage.tripwireReason).toBe("shortage_breadth");
  expect(inflationaryFillShortage.demandScale).toBeCloseTo(prev.demandScale, 12);
});

it("steps demandScale down to target across multiple turns on a calm capacity loss when glide is disabled", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampGlideShare: 0,
  });
  let state: DemandScaleRampCountryState = {
    demandScale: 0.009,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 100,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.05,
  };
  const reducedCapacityTelemetry: DemandScaleRampTelemetry = {
    ...CALM_TELEMETRY,
    activeCapacityGdpShare: 0.004,
  };
  const expectedTarget = 0.004 * (1 + cfg.maxLeadPremium);

  // Turn 1 steps down gently by maxDropPerTurn (-1%) rather than sticking at prevScale.
  const firstDrop = stepDemandScaleRamp(state, reducedCapacityTelemetry, cfg, 101);
  expect(cfg.maxDropPerTurn).toBe(0.01);
  expect(firstDrop.brakeHeat).toBe(0);
  expect(firstDrop.severeOverheat).toBe(0);
  expect(firstDrop.demandScale).toBeCloseTo(0.009 * (1 - cfg.maxDropPerTurn), 12);
  state = firstDrop.nextState;

  // Across calm turns at -1%/turn, demandScale converges cleanly to the new capacity target.
  for (let t = 102; t <= 180; t++) {
    const step = stepDemandScaleRamp(state, reducedCapacityTelemetry, cfg, t);
    expect(step.demandScale).toBeLessThanOrEqual(state.demandScale);
    state = step.nextState;
  }
  expect(state.demandScale).toBeCloseTo(expectedTarget, 6);

  // Even when a caution brake coincides with a capacity drop (glide disabled), scale still steps down
  // gently toward the unbraked capacity target rather than freezing at the stale high scale.
  const capacityDropUnderCaution = stepDemandScaleRamp(
    { ...state, demandScale: 0.009, turn: 180 },
    { ...reducedCapacityTelemetry, householdWalletTurns: 3.2 },
    cfg,
    181
  );
  expect(capacityDropUnderCaution.brakeHeat).toBeGreaterThanOrEqual(0.5);
  expect(capacityDropUnderCaution.severeOverheat).toBe(0);
  expect(capacityDropUnderCaution.demandScale).toBeCloseTo(0.009 * (1 - cfg.maxDropPerTurn), 12);
});

it("cools gently on price-spike severeOverheat and holds without contracting on physical supply walls", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMaxRise: 0.1,
    demandScaleRampMaxLead: 0.35,
    demandScaleRampGlideShare: 1,
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.005,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 200,
    medianPriceEma: 1.0,
    p90PriceEma: 1.1,
    maxPriceEma: 1.25,
    shortageShareEma: 0.1,
  };
  // Installed capacity (0.008) keeps capacityTarget (~0.00752) strictly above prev.demandScale (0.005).
  const highCapBase: DemandScaleRampTelemetry = {
    ...CALM_TELEMETRY,
    activeCapacityGdpShare: 0.008,
  };

  // Caution tripwire without severeOverheat holds steady at prevScale (does not grow into overhang).
  const cautionAboveTarget = stepDemandScaleRamp(
    prev,
    { ...highCapBase, householdWalletTurns: 3.1 },
    cfg,
    201
  );
  expect(cautionAboveTarget.brakeHeat).toBeCloseTo(0.5, 6);
  expect(cautionAboveTarget.severeOverheat).toBe(0);
  expect(cautionAboveTarget.tripwireReason).toBe("wallet_overhang");
  expect(cautionAboveTarget.demandScale).toBeCloseTo(prev.demandScale, 12);

  // Mild severeOverheat (+14% median price drift => severeOverheat = 0.25) cools gently below prevScale.
  const mildOverheatAboveTarget = stepDemandScaleRamp(
    prev,
    { ...highCapBase, avgPriceRatio: 1.14, medianPriceRatio: 1.14 },
    cfg,
    201
  );
  expect(mildOverheatAboveTarget.severeOverheat).toBeCloseTo(0.25, 6);
  expect(mildOverheatAboveTarget.demandScale).toBeCloseTo(
    prev.demandScale * (1 - cfg.severeCoolingPerTurn * 0.25),
    12
  );
  expect(mildOverheatAboveTarget.demandScale).toBeLessThan(prev.demandScale);

  // Full severeOverheat from price inflation (+20% median drift) cools at severeCoolingPerTurn (-4%/turn).
  const fullInflationAboveTarget = stepDemandScaleRamp(
    prev,
    { ...highCapBase, avgPriceRatio: 1.2, medianPriceRatio: 1.2, p90PriceRatio: 1.35 },
    cfg,
    201
  );
  expect(fullInflationAboveTarget.severeOverheat).toBeCloseTo(1, 12);
  expect(cfg.severeCoolingPerTurn).toBe(0.04);
  expect(fullInflationAboveTarget.demandScale).toBeCloseTo(
    prev.demandScale * (1 - cfg.severeCoolingPerTurn),
    12
  );

  // Physical labor wall at capacity holds instead of forcing contraction.
  const laborWallAtCapacity = stepDemandScaleRamp(
    { ...prev, demandScale: 0.008 },
    { ...highCapBase, laborTightness: 1.25 },
    cfg,
    201
  );
  expect(laborWallAtCapacity.tripwireReason).toBe("physical_supply_wall");
  expect(laborWallAtCapacity.severeOverheat).toBe(0);
  expect(laborWallAtCapacity.demandScale).toBeCloseTo(0.008, 12);

  // Starved economy far below installed capacity (0.037% vs 29.9% capacity) must not recover
  // into a binding extraction or labor wall; it holds at its current scale instead.
  const starvedState: DemandScaleRampCountryState = {
    ...prev,
    demandScale: 0.00037,
    plateauIndex: 1,
    medianPriceEma: 3.2,
    p90PriceEma: 9.4,
    maxPriceEma: 9.4,
    shortageShareEma: 0.67,
  };
  const starvedCalmTelemetry: DemandScaleRampTelemetry = {
    ...CALM_TELEMETRY,
    activeCapacityGdpShare: 0.299,
    medianPriceRatio: 3.1,
    p90PriceRatio: 9.42,
    maxPriceRatio: 9.42,
    shortageGoodShare: 0.67,
    marketFillRate: 0.74,
    extractionCeilingFactor: 0.47,
  };
  const starvedWallBound = stepDemandScaleRamp(
    starvedState,
    starvedCalmTelemetry,
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(starvedWallBound.tripwireReason).toBe("physical_supply_wall");
  expect(starvedWallBound.severeOverheat).toBe(0);
  expect(starvedWallBound.demandScale).toBeCloseTo(0.00037, 12);

  // With no supply wall or shortage brake, the same starved economy recovers gently (+2%/turn).
  const starvedRecovery = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      extractionCeilingFactor: 0.95,
      laborTightness: 0.8,
      householdWalletTurns: 2.9,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(starvedRecovery.tripwireReason).toBeNull();
  expect(starvedRecovery.severeOverheat).toBe(0);
  expect(starvedRecovery.demandScale).toBeCloseTo(0.00037 * 1.02, 12);

  // A genuine shortage brake also blocks underutilized recovery even with healthy capacity walls.
  const starvedShortage = stepDemandScaleRamp(
    { ...starvedState, shortageShareEma: 0.1 },
    {
      ...starvedCalmTelemetry,
      extractionCeilingFactor: 0.95,
      laborTightness: 0.8,
      shortageGoodShare: 0.3,
      marketFillRate: 0.5,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(starvedShortage.tripwireReason).toBe("shortage_breadth");
  expect(starvedShortage.demandScale).toBeCloseTo(0.00037, 12);

  // When deeply starved (<10% of installed capacity) with slack labor, >=85% fill, and calm prices,
  // allow bounded catch-up recovery (capped by maxRisePerTurn and +5%/turn) even when extraction
  // deposits sit below ceiling.
  const deepStarvedClearing = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.89,
      laborTightness: 0.37,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(deepStarvedClearing.tripwireReason).toBe("physical_supply_wall");
  expect(deepStarvedClearing.severeOverheat).toBe(0);
  expect(deepStarvedClearing.demandScale).toBeCloseTo(0.00037 * 1.035, 12);

  const deepStarvedHighCap = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.89,
      laborTightness: 0.37,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2, demandScaleRampMaxRise: 0.08 }),
    201
  );
  expect(deepStarvedHighCap.demandScale).toBeCloseTo(0.00037 * 1.05, 12);

  // A binding labor wall still blocks deeply starved recovery even at >=85% fill.
  const deepStarvedLaborWall = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.92,
      laborTightness: 0.96,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(deepStarvedLaborWall.tripwireReason).toBe("physical_supply_wall");
  expect(deepStarvedLaborWall.demandScale).toBeCloseTo(0.00037, 12);

  // Incomplete labor coverage blocks deeply starved recovery even with healthy fill and slack tightness.
  const deepStarvedPartialLabor = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.92,
      laborTightness: 0.37,
      laborCoverage: 0.5,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(deepStarvedPartialLabor.demandScale).toBeCloseTo(0.00037, 12);

  // Missing fill telemetry must not default to a healthy 100% fill and unlock recovery.
  const deepStarvedUnobservedFill = stepDemandScaleRamp(
    starvedState,
    {
      ...starvedCalmTelemetry,
      marketFillRate: undefined as unknown as number,
      laborTightness: 0.37,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 }),
    201
  );
  expect(deepStarvedUnobservedFill.demandScale).toBeCloseTo(0.00037, 12);

  // Taper thresholds measure fractions of installed capacity, not the plateau-capped ceiling:
  // at plateau 0 (1% GDP) with 29.9% installed capacity, 0.6% GDP sits below the 10% capacity
  // fast band (2.99% GDP), so recovery keeps the full +5%/turn rather than tapering to +2%.
  const plateauZeroFastBand = stepDemandScaleRamp(
    { ...starvedState, demandScale: 0.006, plateauIndex: 0 },
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.89,
      laborTightness: 0.37,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2, demandScaleRampMaxRise: 0.08 }),
    201
  );
  expect(plateauZeroFastBand.demandScale).toBeCloseTo(0.006 * 1.05, 12);

  // Between 10% and 25% of installed capacity the rise tapers smoothly down toward +2%/turn.
  const midTaper = stepDemandScaleRamp(
    { ...starvedState, demandScale: 0.05, plateauIndex: 3 },
    {
      ...starvedCalmTelemetry,
      marketFillRate: 0.89,
      laborTightness: 0.37,
      extractionCeilingFactor: 0.44,
    },
    normalizeDemandScaleRampConfig({ demandScaleRampStage: 2, demandScaleRampMaxRise: 0.08 }),
    202
  );
  // deepStarvedCeiling = 0.299 * 0.25 = 0.07475, fast ceiling = 0.0299.
  const midRise = 0.02 + 0.03 * ((0.07475 - 0.05) / (0.07475 - 0.0299));
  expect(midTaper.demandScale).toBeCloseTo(0.05 * (1 + midRise), 12);
});

it("weights extractionCeilingFactor by extractionWeight so tiny bound miners stay clear while large bound mines hold expansion", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMax: 0.01,
    demandScaleRampGlideShare: 1,
    demandScaleRampMaxRise: 0.1,
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.001,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 485,
    medianPriceEma: 2.2,
    p90PriceEma: 6.6,
    maxPriceEma: 6.65,
    shortageShareEma: 0.3,
  };

  const mostlyUnbound = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 1_500_000_000,
    bookGdpPerTurnAnchor: 980_000_000_000,
    priceRatios: [2.1],
    laborTightness: 0.05,
    laborCoverage: 1,
    householdWalletCashAnchor: 250_000_000,
    householdTurnIncomeAnchor: 450_000_000,
    sectors: [
      { profit: 5_000_000, extractionUtilization: 0.99, extractionWeight: 100_000_000 },
      ...Array.from({ length: 50 }, () => ({
        profit: 5_000,
        extractionUtilization: 0.35,
        extractionWeight: 100_000,
      })),
      { profit: 0, extractionUtilization: 0, extractionWeight: 0 },
    ],
  });
  expect(mostlyUnbound.extractionCeilingFactor).toBeGreaterThan(0.95);
  const climb = stepDemandScaleRamp(prev, mostlyUnbound, cfg, 486);
  expect(climb.severeOverheat).toBe(0);
  expect(climb.tripwireReason).toBeNull();
  expect(climb.demandScale).toBeCloseTo(prev.demandScale * 1.1, 12);

  const majorBound = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 1_500_000_000,
    bookGdpPerTurnAnchor: 980_000_000_000,
    priceRatios: [2.1],
    laborTightness: 0.05,
    laborCoverage: 1,
    householdWalletCashAnchor: 250_000_000,
    householdTurnIncomeAnchor: 450_000_000,
    sectors: [
      { profit: 5_000_000, extractionUtilization: 0.58, extractionWeight: 100_000_000 },
      { profit: 5_000, extractionUtilization: 1.0, extractionWeight: 100_000 },
    ],
  });
  expect(majorBound.extractionCeilingFactor).toBeLessThan(0.6);
  // At capacity (prevScale >= 0.8 * capShare), large bound extraction holds scale instead of shrinking.
  const holdAtCap = stepDemandScaleRamp({ ...prev, demandScale: 0.0014 }, majorBound, cfg, 486);
  expect(holdAtCap.tripwireReason).toBe("physical_supply_wall");
  expect(holdAtCap.brakeHeat).toBe(1);
  expect(holdAtCap.severeOverheat).toBe(0);
  expect(holdAtCap.demandScale).toBeCloseTo(0.0014, 12);
});

it("clears physical_supply_wall when overbuilt mines still fill raw extractable demand, and engages when extractables run short", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMax: 0.25,
    demandScaleRampGlideShare: 1,
    demandScaleRampMaxRise: 0.1,
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.0012,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: 825,
    medianPriceEma: 2.0,
    p90PriceEma: 4.0,
    maxPriceEma: 6.0,
    shortageShareEma: 0.1,
  };

  // Overbuilt mines (extractionCeilingFactor = 0.28) but raw commodities are 100% filled (surplus):
  const surplusTel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 360_000_000_000,
    bookGdpPerTurnAnchor: 980_000_000_000,
    priceRatios: [2.0],
    laborTightness: 0.4,
    laborCoverage: 1,
    householdWalletCashAnchor: 200_000_000,
    householdTurnIncomeAnchor: 400_000_000,
    priorBookRows: [
      { countryId: "US", commodity: "iron", supply: 1159, demand: 953, filled: 953 },
      { countryId: "US", commodity: "oil", supply: 1994, demand: 1489, filled: 1489 },
    ],
    sectors: [{ profit: 5_000_000, extractionUtilization: 0.28, extractionWeight: 100_000_000 }],
  });
  expect(surplusTel.extractionCeilingFactor).toBeCloseTo(0.28, 6);
  expect(surplusTel.extractableFillRate).toBe(1);
  const surplusStep = stepDemandScaleRamp(prev, surplusTel, cfg, 826);
  expect(surplusStep.tripwireReason).toBeNull();
  expect(surplusStep.brakeHeat).toBe(0);
  expect(surplusStep.demandScale).toBeGreaterThan(prev.demandScale);

  // Once M4 demand surges and iron goes genuinely short (80% filled) on deposit-capped mines:
  const shortTel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 360_000_000_000,
    bookGdpPerTurnAnchor: 980_000_000_000,
    priceRatios: [2.0],
    laborTightness: 0.4,
    laborCoverage: 1,
    householdWalletCashAnchor: 200_000_000,
    householdTurnIncomeAnchor: 400_000_000,
    priorBookRows: [
      { countryId: "US", commodity: "iron", supply: 800, demand: 1000, filled: 800 },
      { countryId: "US", commodity: "oil", supply: 1994, demand: 1489, filled: 1489 },
    ],
    sectors: [{ profit: 5_000_000, extractionUtilization: 0.28, extractionWeight: 100_000_000 }],
  });
  expect(shortTel.worstExtractableFillRate).toBeCloseTo(0.8, 6);
  const shortStep = stepDemandScaleRamp(prev, shortTel, cfg, 826);
  expect(shortStep.tripwireReason).toBe("physical_supply_wall");
  expect(shortStep.brakeHeat).toBe(1);
});

it("accelerates brake-free mature economies below capacity and lets surplus mines unlock plateaus up to 50%", () => {
  expect(DEFAULT_DEMAND_SCALE_MAX).toBe(0.5);
  expect(DEFAULT_DEMAND_SCALE_PLATEAUS).toEqual([0.01, 0.05, 0.1, 0.25, 0.5]);

  const defaultCfg = normalizeDemandScaleRampConfig({ demandScaleRampStage: 2 });
  // Mature economy (18.5% installed capacity) sitting at 1% with zero brakes accelerates at +12%/turn even under default 3.5% cap.
  const matureCalmPrev: DemandScaleRampCountryState = {
    demandScale: 0.01,
    plateauIndex: 1,
    greenStreakAtPlateau: 0,
    turn: 855,
    medianPriceEma: 1.8,
    p90PriceEma: 4.5,
    maxPriceEma: 7.0,
    shortageShareEma: 0.05,
  };
  const matureSurplusTel: DemandScaleRampTelemetry = {
    ...CALM_TELEMETRY,
    activeCapacityGdpShare: 0.185,
    extractionCeilingFactor: 0.48,
    extractableFillRate: 1.0,
    worstExtractableFillRate: 1.0,
    marketFillRate: 0.97,
    laborTightness: 0.72,
    laborCoverage: 1,
    expectedInflationPct: -0.8,
    primeRatePct: 1.0,
    neutralPrimeRatePct: 2.75,
    targetInflationPct: 2.0,
  };
  const catchUp = stepDemandScaleRamp(matureCalmPrev, matureSurplusTel, defaultCfg, 856);
  expect(catchUp.brakeHeat).toBe(0);
  expect(catchUp.demandScale).toBeCloseTo(0.01 * 1.12, 10);

  // Low-capacity country (< 5% capacity) does not trigger mature catch-up and stays capped at default 3.5%.
  const lowCapStep = stepDemandScaleRamp(
    { ...matureCalmPrev, demandScale: 0.002, plateauIndex: 0 },
    { ...matureSurplusTel, activeCapacityGdpShare: 0.02 },
    defaultCfg,
    856
  );
  expect(lowCapStep.demandScale).toBeCloseTo(0.002 * 1.035, 10);

  // Passive central bank (prime >= neutral) stays frozen during mild deflation (-0.8%) even with excess capacity.
  const passiveDefl = stepDemandScaleRamp(
    { ...matureCalmPrev, demandScale: 0.05, plateauIndex: 1, greenStreakAtPlateau: 5 },
    { ...matureSurplusTel, primeRatePct: 3.0 },
    defaultCfg,
    856
  );
  expect(passiveDefl.nextState.greenStreakAtPlateau).toBe(0);

  // With active easing (1.0% vs 2.75% neutral) and surplus mines, 12 green turns unlock 10% despite mild deflation.
  let state: DemandScaleRampCountryState = {
    ...matureCalmPrev,
    demandScale: 0.05,
    plateauIndex: 1,
    greenStreakAtPlateau: 0,
  };
  for (let i = 0; i < 12; i++) {
    state = stepDemandScaleRamp(state, matureSurplusTel, defaultCfg, 856 + i).nextState;
  }
  expect(state.plateauIndex).toBe(2);

  // Deep entrenched deflation (-2.0%) still pauses plateau unlocks even with active easing.
  const deepDefl = stepDemandScaleRamp(
    { ...matureCalmPrev, demandScale: 0.05, plateauIndex: 1, greenStreakAtPlateau: 5 },
    { ...matureSurplusTel, expectedInflationPct: -2.0 },
    defaultCfg,
    856
  );
  expect(deepDefl.nextState.greenStreakAtPlateau).toBe(0);
});

it("measures fill and shortage telemetry against funded demand so unfunded orders cannot trip physical_supply_wall", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampMax: 0.25,
    demandScaleRampGlideShare: 1,
    demandScaleRampMaxRise: 0.1,
  });
  const prev: DemandScaleRampCountryState = {
    demandScale: 0.04,
    plateauIndex: 1,
    greenStreakAtPlateau: 4,
    turn: 870,
    medianPriceEma: 1.6,
    p90PriceEma: 2.5,
    maxPriceEma: 3.1,
    shortageShareEma: 0.04,
  };

  // Unfunded orders from an insolvent buyer leave requested > funded while every funded
  // order fills cleanly; deposit-capped mines (extractionCeilingFactor = 0.72) must not
  // falsely trip physical_supply_wall or shortage_breadth.
  const unfundedTel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 164_000_000_000,
    bookGdpPerTurnAnchor: 1_000_000_000_000,
    priceRatios: [1.6],
    laborTightness: 0.74,
    laborCoverage: 1,
    householdWalletCashAnchor: 550_000_000,
    householdTurnIncomeAnchor: 1_000_000_000,
    priorBookRows: [
      {
        countryId: "US",
        commodity: "coal",
        supply: 519,
        demand: 1175,
        requested: 560,
        funded: 414,
        filled: 414,
      },
      {
        countryId: "US",
        commodity: "oil",
        supply: 2213,
        demand: 3662,
        requested: 1548,
        funded: 1214,
        filled: 1305,
      },
      {
        countryId: "US",
        commodity: "natural_gas",
        supply: 4639,
        demand: 14095,
        requested: 4748,
        funded: 3886,
        filled: 4003,
      },
      {
        countryId: "US",
        commodity: "fertilizers",
        supply: 304,
        demand: 329,
        requested: 237,
        funded: 120,
        filled: 121,
      },
      {
        countryId: "US",
        commodity: "energy",
        supply: 17261,
        demand: 30425,
        requested: 17467,
        funded: 13830,
        filled: 14439,
      },
    ],
    sectors: [{ profit: 5_000_000, extractionUtilization: 0.72, extractionWeight: 100_000_000 }],
  });
  expect(unfundedTel.marketFillRate).toBe(1);
  expect(unfundedTel.extractableFillRate).toBe(1);
  expect(unfundedTel.worstExtractableFillRate).toBe(1);
  expect(unfundedTel.shortageGoodShare).toBe(0);
  const unfundedStep = stepDemandScaleRamp(prev, unfundedTel, cfg, 871);
  expect(unfundedStep.tripwireReason).toBeNull();
  expect(unfundedStep.brakeHeat).toBe(0);
  expect(unfundedStep.demandScale).toBeGreaterThan(prev.demandScale);

  // Genuine physical shortage on funded demand (coal only 72.5% filled vs funded orders)
  // still trips physical_supply_wall.
  const realShortTel = buildCountryRampTelemetry({
    countryId: "US",
    activeCapacityVaAnchor: 164_000_000_000,
    bookGdpPerTurnAnchor: 1_000_000_000_000,
    priceRatios: [1.6],
    laborTightness: 0.74,
    laborCoverage: 1,
    householdWalletCashAnchor: 550_000_000,
    householdTurnIncomeAnchor: 1_000_000_000,
    priorBookRows: [
      {
        countryId: "US",
        commodity: "coal",
        supply: 300,
        demand: 1175,
        requested: 560,
        funded: 414,
        filled: 300,
      },
      {
        countryId: "US",
        commodity: "oil",
        supply: 2213,
        demand: 3662,
        requested: 1548,
        funded: 1214,
        filled: 1214,
      },
    ],
    sectors: [{ profit: 5_000_000, extractionUtilization: 0.72, extractionWeight: 100_000_000 }],
  });
  expect(realShortTel.worstExtractableFillRate).toBeCloseTo(300 / 414, 6);
  const realShortStep = stepDemandScaleRamp(prev, realShortTel, cfg, 871);
  expect(realShortStep.tripwireReason).toBe("physical_supply_wall");
  expect(realShortStep.brakeHeat).toBeGreaterThan(0.5);
});

it("tolerates trace sub-0.15 brakeHeat on plateau unlocks, decays amber caution by 1, and resets on tripwires", () => {
  const cfg = normalizeDemandScaleRampConfig({
    demandScaleRampStage: 2,
    demandScaleRampHoldTurns: 12,
    demandScaleRampPlateaus: [0.01, 0.05, 0.1],
    demandScaleRampMax: 0.1,
  });
  let state: DemandScaleRampCountryState = {
    demandScale: 0.05,
    plateauIndex: 1,
    greenStreakAtPlateau: 0,
    turn: 874,
    medianPriceEma: 1.5,
    p90PriceEma: 2.5,
    maxPriceEma: 3.1,
    shortageShareEma: 0.08,
  };

  // Trace brakeHeat (~0.01 from a single resource at 94.4% fill while overall fill is 99%)
  // must still count as green and unlock the 10% plateau after 12 turns.
  const traceNoiseTel: DemandScaleRampTelemetry = {
    ...CALM_TELEMETRY,
    activeCapacityGdpShare: 0.16,
    medianPriceRatio: 1.45,
    p90PriceRatio: 2.5,
    maxPriceRatio: 3.1,
    marketFillRate: 0.99,
    profitableSectorShare: 0.84,
    laborTightness: 0.74,
    laborCoverage: 1,
    extractionCeilingFactor: 0.8,
    extractableFillRate: 0.985,
    worstExtractableFillRate: 0.944,
  };
  for (let i = 0; i < 6; i++) {
    const step = stepDemandScaleRamp(state, traceNoiseTel, cfg, 875 + i);
    expect(step.brakeHeat).toBeGreaterThan(0);
    expect(step.brakeHeat).toBeLessThanOrEqual(0.15);
    expect(step.tripwireReason).toBeNull();
    state = step.nextState;
  }
  expect(state.plateauIndex).toBe(1);
  expect(state.greenStreakAtPlateau).toBe(6);

  // Mild sub-tripwire amber caution (0.15 < brakeHeat < 0.50) steps the streak back by 1
  // instead of wiping all accumulated progress to 0.
  const amberTel: DemandScaleRampTelemetry = {
    ...traceNoiseTel,
    extractionCeilingFactor: 0.76,
    worstExtractableFillRate: 0.89,
  };
  const amberStep = stepDemandScaleRamp(state, amberTel, cfg, 881);
  expect(amberStep.brakeHeat).toBeGreaterThan(0.15);
  expect(amberStep.brakeHeat).toBeLessThan(0.5);
  expect(amberStep.tripwireReason).toBeNull();
  expect(amberStep.nextState.greenStreakAtPlateau).toBe(5);

  // Completing the remaining 7 calm turns unlocks the 10% plateau cleanly.
  state = amberStep.nextState;
  for (let i = 0; i < 7; i++) {
    state = stepDemandScaleRamp(state, traceNoiseTel, cfg, 882 + i).nextState;
  }
  expect(state.plateauIndex).toBe(2);
  expect(state.greenStreakAtPlateau).toBe(0);

  // Real tripwire (brakeHeat >= 0.50) still hard-resets an in-progress streak to 0.
  const tripwireTel: DemandScaleRampTelemetry = {
    ...traceNoiseTel,
    extractionCeilingFactor: 0.7,
    worstExtractableFillRate: 0.8,
  };
  const tripped = stepDemandScaleRamp(
    { ...state, plateauIndex: 1, greenStreakAtPlateau: 9, turn: 890 },
    tripwireTel,
    cfg,
    891
  );
  expect(tripped.tripwireReason).toBe("physical_supply_wall");
  expect(tripped.brakeHeat).toBeGreaterThanOrEqual(0.5);
  expect(tripped.nextState.greenStreakAtPlateau).toBe(0);
});
