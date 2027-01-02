import { describe, expect, it } from "vitest";
import {
  evaluatePreflight,
  KILL_SWITCH_FLAGS,
  REMOVED_ALWAYS_ON_FLAGS,
  type PreflightInput,
  type StateEvidence,
} from "./preflight2027";

const goodState = (id: string, countryId: string, extra: Partial<StateEvidence> = {}) => ({
  id,
  countryId,
  gdp: 10,
  population: 100,
  houseDistricts: 2,
  stateSenateSeats: 3,
  ...extra,
});

const allTrue: Record<string, unknown> = {
  ...Object.fromEntries(REMOVED_ALWAYS_ON_FLAGS.map((flag) => [flag, true])),
  ...Object.fromEntries(KILL_SWITCH_FLAGS.map((flag) => [flag, true])),
  nppAutonomyLevel: "v6",
};

function input(overrides: Partial<PreflightInput> = {}): PreflightInput {
  return {
    mode: "pre-reset",
    countries: ["US", "DE"],
    gameState: allTrue,
    states: [goodState("CA", "US"), goodState("BY", "DE")],
    seatRequirements: [
      { countryId: "US", field: "houseDistricts", level: "present", source: "test" },
      { countryId: "DE", field: "stateSenateSeats", level: "positive", source: "test" },
    ],
    legacy: {
      charactersLegacyApprovals: 0,
      nppsLegacyApprovals: 0,
      legislationTypesLegacyApprovals: 0,
    },
    priceIndexCountries: [],
    ...overrides,
  };
}

const failures = (i: PreflightInput) =>
  evaluatePreflight(i).filter((finding) => finding.severity === "fail");

describe("evaluatePreflight", () => {
  it("passes a clean world", () => {
    expect(evaluatePreflight(input())).toEqual([]);
  });

  it("fails a removed flag that is explicitly false", () => {
    const found = failures(input({ gameState: { ...allTrue, coldWarEnabled: false } }));
    expect(found).toHaveLength(1);
    expect(found[0].detail).toContain("coldWarEnabled");
  });

  it("warns, not fails, when a kill switch is off", () => {
    const i = input({ gameState: { ...allTrue, eraSystemEnabled: false } });
    expect(failures(i)).toEqual([]);
    const found = evaluatePreflight(i);
    expect(found.map((f) => [f.severity, f.check])).toEqual([["warn", "kill-switches"]]);
    expect(found[0].detail).toContain("eraSystemEnabled");
  });

  it("does not list the kill switches as removed flags", () => {
    for (const flag of KILL_SWITCH_FLAGS) expect(REMOVED_ALWAYS_ON_FLAGS).not.toContain(flag);
  });

  it("warns, not fails, on absent flags in the running world and stays quiet in a fresh one", () => {
    const { macroGrowthV1: _dropped, ...rest } = allTrue;
    void _dropped;
    const running = evaluatePreflight(input({ gameState: rest }));
    expect(running.map((f) => f.severity)).toEqual(["warn"]);
    expect(evaluatePreflight(input({ gameState: rest, mode: "fresh" }))).toEqual([]);
  });

  it("warns when NPP autonomy is not v6, in both modes", () => {
    const found = evaluatePreflight(input({ gameState: { ...allTrue, nppAutonomyLevel: "v4" } }));
    expect(found.map((f) => [f.severity, f.check])).toEqual([["warn", "npp-autonomy-level"]]);
    const v5 = evaluatePreflight(
      input({ gameState: { ...allTrue, nppAutonomyLevel: "v5" }, mode: "fresh" })
    );
    expect(v5.map((f) => f.check)).toEqual(["npp-autonomy-level"]);
    expect(
      evaluatePreflight(input({ gameState: { ...allTrue, nppAutonomyLevel: "v6" }, mode: "fresh" }))
    ).toEqual([]);
    const unset = evaluatePreflight(
      input({ gameState: { ...allTrue, nppAutonomyLevel: undefined } })
    );
    expect(unset[0].detail).toContain("unset");
  });

  it("fails a fresh-world-only flag that is on in the running world", () => {
    const found = failures(input({ gameState: { ...allTrue, nppTurnoverEnabled: true } }));
    expect(found.map((f) => f.check)).toEqual(["fresh-world-only-flags"]);
  });

  it("fails when the gameState document is missing", () => {
    expect(failures(input({ gameState: null })).map((f) => f.check)).toEqual(["removed-flags"]);
  });

  it("fails states with non-positive or missing gdp and population", () => {
    const found = failures(
      input({
        states: [
          goodState("CA", "US", { gdp: 0 }),
          goodState("TX", "US", { population: undefined }),
          goodState("BY", "DE", { gdp: Number.NaN }),
        ],
      })
    );
    expect(found.map((f) => f.detail)).toEqual([
      expect.stringContaining("US: 1 of 2 state(s) without positive gdp, e.g. CA"),
      expect.stringContaining("US: 1 of 2 state(s) without positive population, e.g. TX"),
      expect.stringContaining("DE: 1 of 1 state(s) without positive gdp"),
    ]);
  });

  it("fails a country with no state documents", () => {
    const found = failures(input({ states: [goodState("CA", "US")] }));
    expect(found[0].detail).toBe("DE has no state documents");
  });

  it("requires a positive seat field where the spawner throws, and allows zero where it may", () => {
    const zeroed = [
      goodState("CA", "US"),
      goodState("DC", "US", { houseDistricts: 0 }),
      goodState("BY", "DE", { stateSenateSeats: 0 }),
    ];
    const found = failures(input({ states: zeroed }));
    expect(found).toHaveLength(1);
    expect(found[0].detail).toContain("DE.stateSenateSeats");
  });

  it("fails a present-level seat field that is absent or sums to zero", () => {
    const missing = failures(
      input({
        states: [goodState("CA", "US", { houseDistricts: undefined }), goodState("BY", "DE")],
      })
    );
    expect(missing[0].detail).toContain("US.houseDistricts missing or not a number");
    const zero = failures(
      input({ states: [goodState("CA", "US", { houseDistricts: 0 }), goodState("BY", "DE")] })
    );
    expect(zero[0].detail).toContain("totals zero");
  });

  it("ignores seat requirements for countries outside the checked set", () => {
    const found = failures(input({ countries: ["US"], states: [goodState("CA", "US")] }));
    expect(found).toEqual([]);
  });

  it("treats legacy fields as moot before a reset and as failures in a fresh world", () => {
    const legacy = {
      charactersLegacyApprovals: 4,
      nppsLegacyApprovals: 2,
      legislationTypesLegacyApprovals: 1,
    };
    const before = evaluatePreflight(input({ legacy }));
    expect(before.map((f) => f.severity)).toEqual(["warn", "warn", "warn"]);
    const after = evaluatePreflight(input({ legacy, mode: "fresh" }));
    expect(after.map((f) => f.severity)).toEqual(["fail", "fail", "fail"]);
  });

  it("fails when a stored priceIndex exists", () => {
    const found = failures(input({ priceIndexCountries: ["US", "UK"] }));
    expect(found.map((f) => f.check)).toEqual(["price-index"]);
  });
  it("reports retired law types: a warning before the reset, a failure in a fresh world", () => {
    const oldCatalogue = [
      { collection: "enactedLaws", id: "a1", lawIds: ["de_minimum_wage"] },
      { collection: "legislationTypes", id: "cn_ai_strategy", lawIds: ["cn_ai_strategy"] },
    ];
    const before = evaluatePreflight(input({ oldCatalogue }));
    expect(before.map((f) => [f.severity, f.check])).toEqual([
      ["warn", "old-catalogue"],
      ["warn", "old-catalogue"],
    ]);
    const fresh = failures(input({ mode: "fresh", oldCatalogue }));
    expect(fresh).toHaveLength(2);
    expect(before[0].detail).toContain("economy reset refuses");
    expect(fresh[0].detail).toContain("enactedLaws holds 1 document(s) naming retired law types");
  });

  it("flags idle turn fence fields: warning in pre-reset, failure in fresh, silent while processing", () => {
    const fenced = {
      ...allTrue,
      isProcessing: false,
      processingHeldAt: new Date("2026-12-24T00:00:00Z"),
    };
    const before = evaluatePreflight(input({ gameState: fenced }));
    expect(before.map((f) => [f.severity, f.check])).toEqual([["warn", "idle-turn-fence"]]);
    expect(before[0].detail).toContain("processingHeldAt");

    const after = failures(input({ mode: "fresh", gameState: fenced }));
    expect(after.map((f) => f.check)).toEqual(["idle-turn-fence"]);

    expect(evaluatePreflight(input({ gameState: { ...fenced, isProcessing: true } }))).toEqual([]);
  });

  it("warns on live gameConfig tuning overrides that differ from fresh-world defaults", () => {
    const found = evaluatePreflight(
      input({
        gameConfig: {
          producerDemandScaleRampStage: 2,
          producerDemandScaleRampMaxRise: 0.1,
          producerDemandFloorStage: 3,
          fomcEnabled: false,
          inflationRegimeV2Enabled: true,
        },
      })
    );
    expect(found.map((f) => [f.severity, f.check])).toEqual([["warn", "live-config-overrides"]]);
    expect(found[0].detail).toContain("producerDemandScaleRampMaxRise=0.1");
    expect(found[0].detail).toContain("fomcEnabled=false");
    expect(found[0].detail).toContain("inflationRegimeV2Enabled=true");

    expect(
      evaluatePreflight(
        input({
          gameConfig: {
            producerDemandScaleRampStage: 0,
            producerDemandScaleRampMaxRise: 0.035,
            producerDemandFloorStage: 1,
            producerPriceMaxMultiplier: 3,
            fomcEnabled: true,
            inflationRegimeV2Enabled: false,
          },
        })
      )
    ).toEqual([]);
  });

  it("warns when a 2027 world explicitly disables annual appropriations switches", () => {
    const found = evaluatePreflight(
      input({
        mode: "fresh",
        gameState: {
          ...allTrue,
          preset: "2027-default",
          appropriationsEnabled: false,
          annualAppropriationsEnforcementEnabled: false,
        },
      })
    );
    expect(found.map((f) => [f.severity, f.check])).toEqual([
      ["warn", "annual-appropriations-2027"],
    ]);
    expect(found[0].detail).toContain("appropriationsEnabled");
    expect(found[0].detail).toContain("annualAppropriationsEnforcementEnabled");

    expect(
      evaluatePreflight(
        input({
          mode: "fresh",
          gameState: {
            ...allTrue,
            preset: "2027-default",
            appropriationsEnabled: true,
            annualAppropriationsEnforcementEnabled: true,
            universalTaxesEnabled: true,
          },
        })
      )
    ).toEqual([]);

    const disabledTaxes = evaluatePreflight(
      input({
        mode: "fresh",
        gameState: {
          ...allTrue,
          preset: "2027-default",
          appropriationsEnabled: true,
          annualAppropriationsEnforcementEnabled: true,
          universalTaxesEnabled: false,
        },
      })
    );
    expect(disabledTaxes.map((f) => [f.severity, f.check])).toEqual([
      ["warn", "universal-taxes-2027"],
    ]);
  });
});
