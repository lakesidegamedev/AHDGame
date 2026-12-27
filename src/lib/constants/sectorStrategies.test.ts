import { describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/nextjs";
import type { Db } from "mongodb";
import { checkPersistedSectorTypes } from "@/lib/corporations/checkPersistedSectorTypes";
import {
  createStrategyRatesLookup,
  getEffectiveStrategyRates,
  getMediaOperatingModelStrategies,
  getSectorStrategies,
  getStrategy,
  STRATEGY_TRANSITION_TURNS,
  SECTOR_STRATEGIES,
} from "./sectorStrategies";
import { COMMODITY_TYPES } from "./commodities";
import { MEDIA_OPERATING_MODELS } from "@/lib/mediaOperatingModels/catalog";

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));

describe("startup sector type diagnostics", () => {
  it("logs unknown type counts without changing persisted sectors", async () => {
    const unknownTypes = [
      { _id: "retired_sector", count: 3 },
      { _id: null, count: 1 },
    ];
    const aggregate = vi.fn(() => ({ toArray: async () => unknownTypes }));
    const collection = vi.fn(() => ({ aggregate }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await checkPersistedSectorTypes({ collection } as unknown as Db);
      expect(collection).toHaveBeenCalledExactlyOnceWith("corporateSectors");
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "[sector-types] unknown persisted types in corporateSectors:",
        unknownTypes
      );
    } finally {
      log.mockRestore();
    }
  });

  it("stays quiet when every persisted sector type is recognized", async () => {
    const db = { collection: () => ({ aggregate: () => ({ toArray: async () => [] }) }) };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await checkPersistedSectorTypes(db as unknown as Db);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe("unknown persisted sector types", () => {
  it("uses empty rates and reports the type only once across repeated turn reads", async () => {
    vi.mocked(Sentry.captureMessage).mockClear();
    const rates = getEffectiveStrategyRates("retired_sector", "legacy", null, null, 1065);
    expect(rates).toEqual({ supply: {}, demand: {}, isTransitioning: false });
    expect(getEffectiveStrategyRates("retired_sector", "legacy", null, null, 1066)).toEqual(rates);
    await vi.waitFor(() => {
      expect(Sentry.captureMessage).toHaveBeenCalledExactlyOnceWith(
        "Unknown persisted sector type: using inert strategy",
        { level: "error", extra: { sectorType: "retired_sector" } }
      );
    });
  });

  it("handles unknown types during an active strategy transition", () => {
    expect(getEffectiveStrategyRates("removed_sector", "new", "old", 1060, 1065)).toEqual({
      supply: {},
      demand: {},
      isTransitioning: true,
    });
  });

  it.each(["__proto__", "constructor", "toString"])("rejects inherited key %s", (sectorType) => {
    expect(getEffectiveStrategyRates(sectorType, "standard", null, null, 1065)).toEqual({
      supply: {},
      demand: {},
      isTransitioning: false,
    });
  });

  it("falls back to the named standard recipe, not the catalog's first entry", () => {
    const standard = SECTOR_STRATEGIES.media.find((s) => s.id === "standard");
    expect(getStrategy("media", "removed_strategy")).toBe(standard);
    // Several catalogs prepend future recipes, so index 0 can be a locked
    // recipe. The fallback must never be positional.
    expect(SECTOR_STRATEGIES.media[0]?.id).not.toBe("standard");
  });

  it.each(["media", "manufacturing", "extraction", "financial"])(
    "keeps a valid explicit strategy unchanged in %s",
    (sectorType) => {
      for (const strategy of SECTOR_STRATEGIES[sectorType as keyof typeof SECTOR_STRATEGIES]) {
        expect(getStrategy(sectorType, strategy.id, "1991-default").id).toBe(strategy.id);
      }
    }
  );
});

describe("2027 focused mining recipes", () => {
  it.each(["oil_gas", "natural_gas_drilling", "rare_earth_mining"])(
    "uses less industrial chemicals for %s in 2027",
    (id) => {
      const original = getStrategy("extraction", id, "1991-default");
      const current = getStrategy("extraction", id, "2027-default");
      expect(original.demand.chemicals).toBe(0.15);
      expect(current.demand.chemicals).toBe(0.12);
      expect(current.supply).toEqual(original.supply);
    }
  );

  it("blends the chemical requirement during a switch from diversified mining", () => {
    const result = getEffectiveStrategyRates(
      "extraction",
      "natural_gas_drilling",
      "standard",
      100,
      100 + STRATEGY_TRANSITION_TURNS / 2,
      "2027-default"
    );
    expect(result.isTransitioning).toBe(true);
    expect(result.demand.chemicals).toBeCloseTo(0.1);
    expect(getStrategy("extraction", "standard", "2027-default").demand.chemicals).toBe(0.08);
  });
});

describe("2027 diversified and fuel mining inputs", () => {
  it.each(["standard", "oil_gas", "natural_gas_drilling"])(
    "uses the 2027 material requirements for %s",
    (id) => {
      const baseline = SECTOR_STRATEGIES.extraction.find((strategy) => strategy.id === id)!;
      const expected = { ...baseline.demand };
      for (const commodity of ["energy", "steel", "vehicles"] as const) {
        const amount = expected[commodity];
        if (amount != null) expected[commodity] = amount * 0.85;
      }
      if (id === "standard") {
        for (const commodity of ["energy", "vehicles", "freight"] as const) {
          expected[commodity] = expected[commodity]! * 0.65;
        }
      } else {
        expected.chemicals = 0.12;
      }

      const current = getStrategy("extraction", id, "2027-default");
      expect(current.demand).toEqual(expected);
      expect(current.supply).toEqual(baseline.supply);
      expect(getStrategy("extraction", id, "1973-default").demand).toEqual(baseline.demand);
    }
  );

  it("blends diversified freight requirements while a gas site retools", () => {
    const result = getEffectiveStrategyRates(
      "extraction",
      "standard",
      "natural_gas_drilling",
      100,
      100 + STRATEGY_TRANSITION_TURNS / 2,
      "2027-default"
    );
    expect(result.isTransitioning).toBe(true);
    expect(result.demand.freight).toBeCloseTo(0.0325, 4);
  });

  it("keeps rare-earth electricity and equipment use at the existing rates", () => {
    const baseline = getStrategy("extraction", "rare_earth_mining", "1973-default");
    expect(getStrategy("extraction", "rare_earth_mining", "2027-default").demand).toEqual({
      ...baseline.demand,
      chemicals: 0.12,
    });
  });
});

describe("media operating model strategies", () => {
  it.each([
    ["media", "newspaper", 0.5],
    ["media", "cable_tv", 0.5],
    ["media", "streaming_platform", 0.5],
  ])("resolves active virtual strategy %s:%s through legacy readers", (sectorType, id, budget) => {
    const strategy = getStrategy(sectorType, id);
    expect(strategy.mediaOperatingModelId).toBe(id);
    expect(Object.values(strategy.supply).reduce((sum, rate) => sum + (rate ?? 0), 0)).toBeCloseTo(
      budget
    );
    expect(getEffectiveStrategyRates(sectorType, id, null, null, 500).supply).toEqual(
      strategy.supply
    );
  });

  it("keeps models out of the existing selectable strategy list unless the gate is on", () => {
    expect(getSectorStrategies("media").some((strategy) => strategy.mediaOperatingModelId)).toBe(
      false
    );
    expect(
      getSectorStrategies("media", true).filter((strategy) => strategy.mediaOperatingModelId)
    ).toEqual(getMediaOperatingModelStrategies("media"));
  });

  it("dual-reads a persisted model id even when the model selector gate is off", () => {
    const streamingMedia = getMediaOperatingModelStrategies("media").find(
      (strategy) => strategy.id === "streaming_platform"
    )!;
    expect(getSectorStrategies("media", false).map((strategy) => strategy.id)).not.toContain(
      "streaming_platform"
    );
    expect(getEffectiveStrategyRates("media", "streaming_platform", null, null, 500)).toEqual({
      supply: streamingMedia.supply,
      demand: streamingMedia.demand,
      isTransitioning: false,
    });
  });

  it("uses the catalog's named existing input strategy for every recipe", () => {
    for (const model of MEDIA_OPERATING_MODELS) {
      for (const sectorType of model.sectorTypes) {
        const recipe = model.recipes[sectorType]!;
        const existingInput = SECTOR_STRATEGIES[sectorType].find(
          (strategy) => strategy.id === recipe.inputStrategyId
        )!;
        const modelStrategy = getMediaOperatingModelStrategies(sectorType).find(
          (strategy) => strategy.id === model.id
        )!;

        expect(modelStrategy.demand, `${sectorType}:${model.id}`).toEqual(existingInput.demand);
      }
    }
  });
});

describe("persisted media sectors", () => {
  it("resolves their existing strategies while the product rollout is withdrawn", () => {
    expect(() =>
      getEffectiveStrategyRates("media", "legacy_broadcast", null, null, 1065)
    ).not.toThrow();
    expect(SECTOR_STRATEGIES.media).toBeDefined();
  });
});

describe("telecom wireline lean recipe (demand audit step 5)", () => {
  const telecom = SECTOR_STRATEGIES.telecommunications;
  const wireline = telecom.find((s) => s.id === "wireline")!;
  const standard = telecom.find((s) => s.id === "standard")!;

  it("exists, needs no tech unlock, and keeps the standard default untouched", () => {
    expect(wireline).toBeDefined();
    expect(wireline.requiresTechUnlock ?? false).toBe(false);
    expect(standard).toBeDefined();
  });

  it("cuts the dearest component inputs hardest versus standard", () => {
    for (const c of ["rare_earth", "electronics", "construction_services", "energy"] as const) {
      expect(wireline.demand[c] ?? 0, `wireline ${c}`).toBeLessThan(standard.demand[c] ?? 0);
    }
    // Same output composition (network + software), smaller level.
    expect(Object.keys(wireline.supply).sort()).toEqual(Object.keys(standard.supply).sort());
  });
});

describe("defence strategies cover every arsenal domain", () => {
  const defence = SECTOR_STRATEGIES.defense;

  it("offers a strategy for naval, missile and aerospace lines", () => {
    const ids = defence.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(["naval_systems", "missile_systems", "aerospace"]));
  });

  // The existing five are load-bearing: sectors already store these ids, so a rename
  // orphans live plants onto an unknown strategy.
  it("keeps every pre-existing defence strategy id", () => {
    const ids = defence.map((s) => s.id);
    for (const id of ["standard", "directed_energy", "cyber", "heavy_armor", "munitions"]) {
      expect(ids).toContain(id);
    }
  });

  it("gives every defence strategy a supply and a demand mix", () => {
    for (const s of defence) {
      expect(Object.keys(s.supply).length, `${s.id} supply`).toBeGreaterThan(0);
      expect(Object.keys(s.demand).length, `${s.id} demand`).toBeGreaterThan(0);
    }
  });

  it("uses only real commodities on both sides", () => {
    const known = new Set<string>(COMMODITY_TYPES);
    for (const s of defence) {
      for (const c of [...Object.keys(s.supply), ...Object.keys(s.demand)]) {
        expect(known.has(c), `${s.id} references unknown commodity ${c}`).toBe(true);
      }
    }
  });

  it("has unique ids", () => {
    const ids = defence.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  // Measured on the live testing world before authoring these: energy sits at D/S 2.25 and
  // freight at 1.612, the two tightest markets a defence plant touches. A new line that
  // leaned on either the way the existing entries do would tighten an already-short market
  // for every sector, not just defence ones.
  it("keeps the new lines off the two tightest commodity markets", () => {
    for (const id of ["naval_systems", "missile_systems", "aerospace"]) {
      const s = defence.find((x) => x.id === id)!;
      expect(s.demand.energy ?? 0, `${id} energy demand`).toBeLessThanOrEqual(0.1);
      expect(s.demand.freight ?? 0, `${id} freight demand`).toBeLessThanOrEqual(0.1);
    }
  });

  // rare_earth carries a structural-shortage warning in commodities.ts. The live world
  // does not currently show it price-short, but the ceiling stays at the level the most
  // rare-earth-hungry existing defence line already sets.
  it("never demands more rare_earth than the existing munitions line", () => {
    const munitions = defence.find((s) => s.id === "munitions")!;
    const ceiling = munitions.demand.rare_earth ?? 0;
    for (const id of ["naval_systems", "missile_systems", "aerospace"]) {
      const s = defence.find((x) => x.id === id)!;
      expect(s.demand.rare_earth ?? 0, `${id} rare_earth`).toBeLessThanOrEqual(ceiling);
    }
  });
});

describe("logistics freight-only strategy", () => {
  const logistics = SECTOR_STRATEGIES.logistics;
  const standard = logistics.find((s) => s.id === "standard")!;
  const freightOnly = logistics.find((s) => s.id === "freight_only")!;
  const total = (rates: Partial<Record<string, number>>) =>
    Object.values(rates).reduce((sum: number, v) => sum + (v ?? 0), 0);

  it("is a base strategy with no tech unlock or decade gate", () => {
    expect(freightOnly).toBeDefined();
    expect(freightOnly.requiresTechUnlock).toBeUndefined();
    expect(freightOnly.minDecade).toBeUndefined();
  });

  it("supplies only freight, at standard's total output share", () => {
    expect(Object.keys(freightOnly.supply)).toEqual(["freight"]);
    expect(freightOnly.supply.freight).toBe(0.7);
    expect(total(freightOnly.supply)).toBeCloseTo(total(standard.supply), 10);
  });

  it("has the same inputs as standard, and leaves standard unchanged", () => {
    expect(freightOnly.demand).toEqual(standard.demand);
    expect(standard.supply).toEqual({ freight: 0.45, consulting_services: 0.25 });
  });

  it("resolves through getStrategy in a 1991 world", () => {
    expect(getStrategy("logistics", "freight_only", "1991-default")).toEqual(freightOnly);
  });
});

describe("building materials manufacturing", () => {
  it.each([false, true])(
    "retools vehicle output into building materials (advertising: %s)",
    (advertisingInput) => {
      const strategy = getSectorStrategies("manufacturing").find(
        (item) => item.id === "building_materials"
      );
      expect(strategy?.supply).toEqual({ building_materials: 0.5 });
      const ratesAt = (elapsed: number) =>
        getEffectiveStrategyRates(
          "manufacturing",
          "building_materials",
          "vehicle_assembly",
          100,
          100 + elapsed,
          "2027-default",
          undefined,
          { advertisingInput }
        );

      expect(ratesAt(STRATEGY_TRANSITION_TURNS / 2).supply).toEqual({
        vehicles: 0.25,
        building_materials: 0.25,
      });
      const finished = ratesAt(STRATEGY_TRANSITION_TURNS);
      expect(finished.supply).toEqual({ building_materials: 0.5 });
      expect(finished.isTransitioning).toBe(false);
      expect(finished.demand.advertising).toBe(advertisingInput ? 0.07 : undefined);
      expect(Object.values(finished.demand).reduce((total, rate) => total + rate, 0)).toBeCloseTo(
        0.4
      );
    }
  );
});

describe("per-pass strategy rates", () => {
  it("shares only stable recipes and preserves each transition and turn", () => {
    const sector = { sectorType: "media", strategyId: "cable_tv" };
    const ratesFor = createStrategyRatesLookup(500);
    const target = ratesFor(sector);
    expect(target).toEqual(getEffectiveStrategyRates("media", "cable_tv", null, null, 500));
    expect(ratesFor({ ...sector })).toBe(target);
    for (const start of [498, 493]) {
      const changing = {
        ...sector,
        transitionFromStrategyId: "standard",
        transitionStartTurn: start,
      };
      expect(ratesFor(changing)).toEqual(
        getEffectiveStrategyRates("media", "cable_tv", "standard", start, 500)
      );
    }
    expect(ratesFor(sector)).toBe(target);
    expect(createStrategyRatesLookup(501)(sector)).not.toBe(target);
    expect(ratesFor({ sectorType: "energy" })).not.toBe(ratesFor({ sectorType: "media" }));
    expect(ratesFor({ sectorType: "media", strategyId: "standard" })).toBe(
      ratesFor({ sectorType: "media" })
    );
  });
});
