import { describe, expect, it } from "vitest";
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
    };
    const singleOutlier = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, avgPriceRatio: 1.05, p90PriceRatio: 1.25, maxPriceRatio: 2.1 },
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

  it("auto-parks cleanly when physical labor or extraction walls bind", () => {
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
    expect(laborBound.leadMultiplier).toBeLessThan(1.0);
    expect(laborBound.nextState.greenStreakAtPlateau).toBe(0);

    const resourceBound = stepDemandScaleRamp(
      prev,
      { ...CALM_TELEMETRY, activeCapacityGdpShare: 0.009, extractionCeilingFactor: 0.72 },
      cfg,
      21
    );
    expect(resourceBound.tripwireReason).toBe("physical_supply_wall");
    expect(resourceBound.leadMultiplier).toBeLessThan(1.0);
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
    expect(tel.marketFillRate).toBeCloseTo(195 / 200, 6);
    expect(tel.profitableSectorShare).toBe(0.5);
    expect(tel.extractionCeilingFactor).toBe(0.8);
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
});
