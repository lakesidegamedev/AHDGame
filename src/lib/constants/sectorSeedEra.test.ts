import { describe, it, expect } from "vitest";
import {
  MODERN_MIN_STATE_ENTERPRISE_REVENUE,
  SECTOR_SEED_ERA_FLOORS,
  STATE_ENTERPRISE_SEED_SCALE,
  US_NATIONAL_SEED_GDP_BY_ERA,
  getEraNominalScale,
  getMinStateEnterpriseRevenue,
  getSectorSeedScale,
} from "./sectorSeedEra";
import { ERA_PRICE_LEVEL } from "@/lib/campaigns/rules/priceLevel";
import { getNationalBudgetSeedConfigsForPreset } from "@/lib/seeds/reference/budgets";

/**
 * Presets that MUST resolve the unmodified modern constants. Includes the two
 * 2019 aliases, an unknown string, and (separately) the no-argument call — the
 * seeder's own default parameter path.
 */
const UNCHANGED_PRESETS = [
  "2019-default",
  "2023-default",
  "empty",
  "2019-no-parties",
  "some-preset-that-does-not-exist",
];

describe("sector seed era calibration", () => {
  it("deflates the state enterprise floor for calibrated eras", () => {
    expect(getMinStateEnterpriseRevenue("1953-default")).toBe(37_000);
    expect(getMinStateEnterpriseRevenue("1953-default")).toBe(SECTOR_SEED_ERA_FLOORS["1953"]);
    expect(getMinStateEnterpriseRevenue("1953-default")).toBeLessThan(
      MODERN_MIN_STATE_ENTERPRISE_REVENUE
    );
    expect(getMinStateEnterpriseRevenue("1979-default")).toBe(170_000);
    expect(getMinStateEnterpriseRevenue("1979-default")).toBe(SECTOR_SEED_ERA_FLOORS["1979"]);
    expect(getMinStateEnterpriseRevenue("1979-default")).toBeLessThan(
      MODERN_MIN_STATE_ENTERPRISE_REVENUE
    );
    expect(getMinStateEnterpriseRevenue("1991-default")).toBe(360_000);
    expect(getMinStateEnterpriseRevenue("1991-default")).toBe(SECTOR_SEED_ERA_FLOORS["1991"]);
    expect(getMinStateEnterpriseRevenue("1991-default")).toBeLessThan(
      MODERN_MIN_STATE_ENTERPRISE_REVENUE
    );
    expect(getMinStateEnterpriseRevenue("1999-default")).toBe(500_000);
    expect(getMinStateEnterpriseRevenue("1999-default")).toBe(SECTOR_SEED_ERA_FLOORS["1999"]);
    expect(getMinStateEnterpriseRevenue("1999-default")).toBeLessThan(
      MODERN_MIN_STATE_ENTERPRISE_REVENUE
    );
    expect(getMinStateEnterpriseRevenue("2007-default")).toBe(660_000);
    expect(getMinStateEnterpriseRevenue("2007-default")).toBe(SECTOR_SEED_ERA_FLOORS["2007"]);
    expect(getMinStateEnterpriseRevenue("2007-default")).toBeLessThan(
      MODERN_MIN_STATE_ENTERPRISE_REVENUE
    );
  });

  it("is a no-op for every other preset, and with no preset at all", () => {
    for (const preset of UNCHANGED_PRESETS) {
      expect(getMinStateEnterpriseRevenue(preset)).toBe(MODERN_MIN_STATE_ENTERPRISE_REVENUE);
      expect(getSectorSeedScale(preset)).toBe(STATE_ENTERPRISE_SEED_SCALE);
    }
    expect(getMinStateEnterpriseRevenue()).toBe(MODERN_MIN_STATE_ENTERPRISE_REVENUE);
    expect(getSectorSeedScale()).toBe(STATE_ENTERPRISE_SEED_SCALE);
  });

  it("leaves the seed scale era-neutral (it is a GDP multiple)", () => {
    expect(getSectorSeedScale("1953-default")).toBe(STATE_ENTERPRISE_SEED_SCALE);
    expect(getSectorSeedScale("1979-default")).toBe(STATE_ENTERPRISE_SEED_SCALE);
    expect(getSectorSeedScale("1991-default")).toBe(STATE_ENTERPRISE_SEED_SCALE);
    expect(getSectorSeedScale("1999-default")).toBe(STATE_ENTERPRISE_SEED_SCALE);
    expect(getSectorSeedScale("2007-default")).toBe(STATE_ENTERPRISE_SEED_SCALE);
  });

  it("keeps calibrated floors proportional to each era's price level", () => {
    for (const era of ["1953", "1979", "1991", "1999", "2007"] as const) {
      const derived = MODERN_MIN_STATE_ENTERPRISE_REVENUE * ERA_PRICE_LEVEL[era];
      const authored = SECTOR_SEED_ERA_FLOORS[era]!;
      expect(authored / derived, era).toBeGreaterThan(0.8);
      expect(authored / derived, era).toBeLessThan(1.2);
    }
  });

  it("keeps US_NATIONAL_SEED_GDP_BY_ERA in sync with the national budget seeds", () => {
    for (const [era, expected] of Object.entries(US_NATIONAL_SEED_GDP_BY_ERA)) {
      const config = getNationalBudgetSeedConfigsForPreset(`${era}-default`).find(
        (c) => c.countryId === "US"
      );
      expect(config?.gdp).toBe(expected);
    }
  });
});

describe("getEraNominalScale", () => {
  it("returns exactly 1 for every uncalibrated era, and no preset", () => {
    for (const preset of UNCHANGED_PRESETS) {
      expect(getEraNominalScale(preset), preset).toBe(1);
    }
    expect(getEraNominalScale()).toBe(1);
    expect(getEraNominalScale("2019-default")).toBe(1);
  });

  it("deflates 1953, 1979 and 1991 by the per-capita era price level", () => {
    expect(getEraNominalScale("1953-default")).toBe(ERA_PRICE_LEVEL["1953"]);
    expect(getEraNominalScale("1953-default")).toBeGreaterThan(0.03);
    expect(getEraNominalScale("1953-default")).toBeLessThan(0.05);

    expect(getEraNominalScale("1979-default")).toBe(ERA_PRICE_LEVEL["1979"]);
    expect(getEraNominalScale("1979-default")).toBeGreaterThan(0.15);
    expect(getEraNominalScale("1979-default")).toBeLessThan(0.2);

    expect(getEraNominalScale("1991-default")).toBe(ERA_PRICE_LEVEL["1991"]);
    expect(getEraNominalScale("1991-default")).toBeGreaterThan(0.3);
    expect(getEraNominalScale("1991-default")).toBeLessThan(0.4);

    expect(getEraNominalScale("1999-default")).toBe(ERA_PRICE_LEVEL["1999"]);
    expect(getEraNominalScale("1999-default")).toBeGreaterThan(0.45);
    expect(getEraNominalScale("1999-default")).toBeLessThan(0.55);

    expect(getEraNominalScale("2007-default")).toBe(ERA_PRICE_LEVEL["2007"]);
    expect(getEraNominalScale("2007-default")).toBeGreaterThan(0.6);
    expect(getEraNominalScale("2007-default")).toBeLessThan(0.75);
  });

  it("scales the NPP default founding book to roughly the era sector floor", () => {
    const modernRatio = 2_000_000 / MODERN_MIN_STATE_ENTERPRISE_REVENUE;
    for (const preset of [
      "1953-default",
      "1979-default",
      "1991-default",
      "1999-default",
      "2007-default",
    ] as const) {
      const eraRatio =
        (2_000_000 * getEraNominalScale(preset)) / getMinStateEnterpriseRevenue(preset);
      expect(eraRatio, preset).toBeGreaterThan(modernRatio * 0.8);
      expect(eraRatio, preset).toBeLessThan(modernRatio * 1.2);
    }
  });
});
