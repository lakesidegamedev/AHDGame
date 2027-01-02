import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import type { CorporateSector } from "@/lib/db/types";
import type { LabourContext } from "@/lib/labour/laborCost";
import { STRIKE_MARGIN_PENALTY_PP, STRIKE_REVENUE_THROTTLE } from "@/lib/labour/strikes";
import { TURNS_PER_DAY, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { annualWageFromDaily } from "@/lib/unions/unionServices";
import {
  resolveSectorHeadcount,
  fundedPayrollShare,
  resolveSectorLabourEconomics,
  resolveSectorLabourProductionEffects,
} from "./sectorLabour";
import { makeLabourDemandByState } from "@/lib/labour/labourMarket";

function sector(strikeStartedAtTurn: number | null = null): CorporateSector {
  return {
    _id: new ObjectId("64b000000000000000000001"),
    strikeStartedAtTurn,
  } as CorporateSector;
}

function labour(overrides: Partial<LabourContext> = {}): LabourContext {
  return {
    wagesEnabled: true,
    unionsEnabled: true,
    fullEnabled: true,
    ...overrides,
  };
}

describe("resolveSectorLabourProductionEffects", () => {
  it("applies only capped clandestine slowdown during a budget ban, never a legal strike", () => {
    const target = { ...sector(42), sectorType: "manufacturing" } as CorporateSector;
    const effect = resolveSectorLabourProductionEffects(
      labour({
        unionsBannedByCountry: new Set(["US"]),
        undergroundStrengthByCountrySector: new Map([["US:manufacturing", 35]]),
      }),
      target,
      undefined,
      undefined,
      "US"
    );
    expect(effect.strikeActive).toBe(false);
    expect(effect.outputFactor).toBeCloseTo(0.92);
    expect(effect.strikeMarginModifier).toBe(0);
  });

  it("is neutral when there is no strike or industrial action", () => {
    expect(resolveSectorLabourProductionEffects(labour(), sector())).toEqual({
      strikeActive: false,
      outputFactor: 1,
      staffingFactor: 1,
      strikeMarginModifier: 0,
    });
  });

  it("combines strike and bargaining action into one output factor", () => {
    const target = sector(42);
    const effects = resolveSectorLabourProductionEffects(
      labour({
        industrialActionOutputFactorBySectorId: new Map([[target._id.toString(), 0.9]]),
      }),
      target
    );

    expect(effects).toEqual({
      strikeActive: true,
      outputFactor: (1 - STRIKE_REVENUE_THROTTLE) * 0.9,
      staffingFactor: 1,
      strikeMarginModifier: STRIKE_MARGIN_PENALTY_PP,
    });
  });

  it("suppresses strike damage immediately when a no-strike agreement settles", () => {
    const target = sector(42);
    expect(
      resolveSectorLabourProductionEffects(
        labour({ noStrikeProtectedSectorIds: new Set([target._id.toString()]) }),
        target
      )
    ).toEqual({
      strikeActive: false,
      outputFactor: 1,
      staffingFactor: 1,
      strikeMarginModifier: 0,
    });
  });

  it("ignores industrial action when unions are disabled", () => {
    const target = sector();
    expect(
      resolveSectorLabourProductionEffects(
        labour({
          unionsEnabled: false,
          industrialActionOutputFactorBySectorId: new Map([[target._id.toString(), 0.5]]),
        }),
        target
      ).outputFactor
    ).toBe(1);
  });

  it("clamps malformed industrial-action factors at the economic boundary", () => {
    const target = sector();
    const factor = (value: number) =>
      resolveSectorLabourProductionEffects(
        labour({
          industrialActionOutputFactorBySectorId: new Map([[target._id.toString(), value]]),
        }),
        target
      ).outputFactor;

    expect(factor(-1)).toBe(0);
    expect(factor(2)).toBe(1);
    expect(factor(Number.NaN)).toBe(1);
  });

  it("applies collective agreement package productivity multipliers clamped to [0.5, 1.5]", () => {
    const target = sector();
    const factor = (value: number, unionsEnabled = true) =>
      resolveSectorLabourProductionEffects(
        labour({
          unionsEnabled,
          collectiveAgreementPackageProductivityMultiplierBySectorId: new Map([
            [target._id.toString(), value],
          ]),
        }),
        target
      ).outputFactor;

    expect(factor(0.92)).toBeCloseTo(0.92, 10);
    expect(factor(1.08)).toBeCloseTo(1.08, 10);
    expect(factor(0.2)).toBe(0.5);
    expect(factor(2.4)).toBe(1.5);
    expect(factor(0.92, false)).toBe(1);
  });
});

describe("resolveSectorLabourEconomics", () => {
  function economicsInput(wageFloor?: number) {
    const id = new ObjectId("64b000000000000000000001");
    return {
      labour: labour({
        ...(wageFloor != null && {
          collectiveAgreementWageFloorBySectorId: new Map([[id.toString(), wageFloor]]),
        }),
      }),
      sector: {
        _id: id,
        stateId: "NY",
        sectorType: "manufacturing",
        wageLevel: 1,
        unionization: 40,
      } as CorporateSector,
      sectorCountryId: "US",
      currentTurn: 120,
      hourlyRevenue: 1000,
      grossMaintenance: 600,
      computedWorkers: 500,
      techLaborCostMultiplier: 1,
      wageIndexByState: new Map(),
      automationIndexByState: new Map(),
      labourDemandByState: new Map(),
      pendingStrikeEvents: [],
    };
  }

  it("keeps full payroll while skipping union state transitions", () => {
    const input = economicsInput();
    const full = resolveSectorLabourEconomics({ ...input, pendingStrikeEvents: [] });
    const events: typeof input.pendingStrikeEvents = [];
    const payroll = resolveSectorLabourEconomics({
      ...input,
      payrollOnly: true,
      pendingStrikeEvents: events,
    });
    expect(payroll).toMatchObject({
      maintenance: full.maintenance,
      sectorLaborCost: full.sectorLaborCost,
      wagePerWorker: full.wagePerWorker,
    });
    expect(payroll.newUnionization).toBeUndefined();
    expect(payroll.newStrikeStartedAtTurn).toBeUndefined();
    expect(events).toEqual([]);
  });

  it("restores hardware payroll only for explicit plants, retaining wage floors and pay reporting", () => {
    const input = economicsInput(1.3);
    input.sector.sectorType = "technology";
    input.sector.strategyId = "hardware";
    const legacy = resolveSectorLabourEconomics({ ...input, currentYear: 1991 });
    const explicit = resolveSectorLabourEconomics({
      ...input,
      currentYear: 1991,
      explicitPlantCostsEnabled: true,
    });
    expect(explicit.sectorLaborCost).toBeCloseTo(legacy.sectorLaborCost * (0.2625 / 0.35), 10);
    expect(explicit.wagePerWorker).toBeCloseTo(legacy.wagePerWorker! * (0.2625 / 0.35), 10);
    expect(explicit.sectorLaborCost).toBeGreaterThan(1000 * 0.33);
    for (const strategyId of ["standard", "software"]) {
      const sector = { ...input.sector, strategyId };
      expect(
        resolveSectorLabourEconomics({
          ...input,
          sector,
          currentYear: 1991,
          explicitPlantCostsEnabled: true,
        }).sectorLaborCost
      ).toBe(resolveSectorLabourEconomics({ ...input, sector, currentYear: 1991 }).sectorLaborCost);
    }
  });

  it("cheapens payroll under the hiring subsidy and leaves the automation index alone", () => {
    const plain = economicsInput();
    const subsidised = economicsInput();
    const base = resolveSectorLabourEconomics(plain);
    const cheaper = resolveSectorLabourEconomics({
      ...subsidised,
      employerWageCostMultiplier: 0.95,
    });
    // The subsidy cuts the employer's bill, not the worker's pay.
    expect(cheaper.wagePerWorker).toBeCloseTo(base.wagePerWorker!, 10);
    expect(cheaper.sectorLaborCost).toBeLessThan(base.sectorLaborCost);
    expect(subsidised.automationIndexByState).toEqual(plain.automationIndexByState);
    expect(
      resolveSectorLabourEconomics({ ...economicsInput(), employerWageCostMultiplier: 1 })
        .sectorLaborCost
    ).toBe(base.sectorLaborCost);
  });

  it("prices an agreement wage floor above the employer's own wage level", () => {
    const unfloored = resolveSectorLabourEconomics(economicsInput());
    const floored = resolveSectorLabourEconomics(economicsInput(1.3));

    expect(floored.sectorLaborCost).toBeGreaterThan(unfloored.sectorLaborCost);
  });

  it("emits per-worker daily pay, the basis union dues are priced against", () => {
    // Nothing wrote `wagePerWorker` before this, so every union's average
    // annual wage was 0: dues could not be set at all (ceiling 0), no dues
    // approval penalty ever applied (approval sat at the 55 base for every
    // union), and the service bill was 0 so services ran free.
    const result = resolveSectorLabourEconomics(economicsInput());

    expect(result.wagePerWorker).toBeGreaterThan(0);
    // Per-worker per-turn labour cost, converted to a real day.
    expect(result.wagePerWorker).toBeCloseTo((result.sectorLaborCost / 500) * TURNS_PER_DAY, 9);
    // Read back through the dues model, an annual wage is the per-turn figure
    // over a game year, the same basis the labour bill itself is charged on.
    expect(annualWageFromDaily(result.wagePerWorker!)).toBeCloseTo(
      (result.sectorLaborCost / 500) * TURNS_PER_YEAR,
      9
    );
  });

  it("scales per-worker pay with the wage level, so dues burden tracks real pay", () => {
    const base = resolveSectorLabourEconomics(economicsInput());
    const floored = resolveSectorLabourEconomics(economicsInput(1.3));

    expect(floored.wagePerWorker!).toBeGreaterThan(base.wagePerWorker!);
  });

  it("omits per-worker pay for a sector with no headcount rather than dividing by zero", () => {
    const result = resolveSectorLabourEconomics({
      ...economicsInput(),
      computedWorkers: 0,
    });

    expect(result.wagePerWorker).toBeUndefined();
  });

  it("never writes the floor back into the employer's wage level", () => {
    // Persisting it would make every settlement permanent, since nothing
    // lowers the field again when the agreement expires.
    const floored = resolveSectorLabourEconomics(economicsInput(1.3));

    expect(floored).not.toHaveProperty("negotiatedWageLevelToPersist");
  });

  it("applies collective agreement package labor cost multiplier to payroll when unions are enabled", () => {
    const baseInput = economicsInput();
    const sectorId = baseInput.sector._id.toString();
    const base = resolveSectorLabourEconomics(baseInput);

    const higher = resolveSectorLabourEconomics({
      ...economicsInput(),
      labour: labour({
        collectiveAgreementPackageLaborCostMultiplierBySectorId: new Map([[sectorId, 1.15]]),
      }),
    });
    const lower = resolveSectorLabourEconomics({
      ...economicsInput(),
      labour: labour({
        collectiveAgreementPackageLaborCostMultiplierBySectorId: new Map([[sectorId, 0.9]]),
      }),
    });
    const disabled = resolveSectorLabourEconomics({
      ...economicsInput(),
      labour: labour({
        unionsEnabled: false,
        collectiveAgreementPackageLaborCostMultiplierBySectorId: new Map([[sectorId, 1.15]]),
      }),
    });
    const baseUnionsDisabled = resolveSectorLabourEconomics({
      ...economicsInput(),
      labour: labour({ unionsEnabled: false }),
    });

    expect(higher.sectorLaborCost).toBeGreaterThan(base.sectorLaborCost);
    expect(lower.sectorLaborCost).toBeLessThan(base.sectorLaborCost);
    expect(disabled.sectorLaborCost).toBe(baseUnionsDisabled.sectorLaborCost);
  });

  it("softens strike risk for positive package morale and increases it for negative package morale", () => {
    const id = new ObjectId("64b000000000000000000001");
    // Choose expectation/wage so raw gap = 0.13 (just above base threshold 0.12)
    // and unionization = 80 (above threshold 55).
    const baseSector = {
      _id: id,
      stateId: "NY",
      sectorType: "manufacturing",
      wageLevel: 0.87,
      unionization: 80,
      workerExpectationIndex: 1.02, // trends down to 1.00 -> gap = 0.13
    } as CorporateSector;

    const runWithMorale = (morale?: number) => {
      const events: Array<{ event: string }> = [];
      resolveSectorLabourEconomics({
        labour: labour({
          ...(morale !== undefined && {
            collectiveAgreementPackageMoraleDeltaBySectorId: new Map([[id.toString(), morale]]),
          }),
        }),
        sector: baseSector,
        sectorCountryId: "US",
        currentTurn: 120,
        hourlyRevenue: 1000,
        grossMaintenance: 600,
        computedWorkers: 500,
        techLaborCostMultiplier: 1,
        wageIndexByState: new Map(),
        automationIndexByState: new Map(),
        pendingStrikeEvents: events as never,
      });
      return events;
    };

    // Neutral (absent) triggers strike at gap = 0.13 > 0.12
    expect(runWithMorale(undefined)).toHaveLength(1);
    expect(runWithMorale(0)).toHaveLength(1);
    // Positive morale (+10 => softening 0.10) damps gap to 0.117 <= 0.12 => no strike
    expect(runWithMorale(10)).toHaveLength(0);

    // Now place raw gap = 0.115 (just below base threshold 0.12)
    const borderlineSector = {
      ...baseSector,
      wageLevel: 0.885,
    } as CorporateSector;
    const runBorderlineWithMorale = (morale?: number) => {
      const events: Array<{ event: string }> = [];
      resolveSectorLabourEconomics({
        labour: labour({
          ...(morale !== undefined && {
            collectiveAgreementPackageMoraleDeltaBySectorId: new Map([[id.toString(), morale]]),
          }),
        }),
        sector: borderlineSector,
        sectorCountryId: "US",
        currentTurn: 120,
        hourlyRevenue: 1000,
        grossMaintenance: 600,
        computedWorkers: 500,
        techLaborCostMultiplier: 1,
        wageIndexByState: new Map(),
        automationIndexByState: new Map(),
        pendingStrikeEvents: events as never,
      });
      return events;
    };

    expect(runBorderlineWithMorale(undefined)).toHaveLength(0);
    // Negative morale (-10 => threshold lowered from 0.12 to 0.12 / 1.10 ≈ 0.109) => triggers strike
    expect(runBorderlineWithMorale(-10)).toHaveLength(1);
  });
});

describe("resolveSectorHeadcount on a funded turn", () => {
  const base = {
    revenue: 1_000_000,
    stateId: "s1",
    rawWorkforceSkillByState: new Map<string, number>(),
    politicalBoard: undefined,
    staffingFactor: 1,
  };

  it("staffs from revenue as before when there is no funded headcount", () => {
    const demand = makeLabourDemandByState();
    const out = resolveSectorHeadcount({ ...base, labourDemandByState: demand });
    expect(out.desiredWorkers).toBeGreaterThan(0);
    expect(demand.get("s1")).toBe(out.desiredWorkers);
  });

  it("uses the funded plan's staffed headcount and records that as the region's labour demand", () => {
    const demand = makeLabourDemandByState();
    const out = resolveSectorHeadcount({
      ...base,
      labourDemandByState: demand,
      fundedHeadcount: { desiredWorkers: 40, workers: 30 },
    });
    expect(out).toMatchObject({ desiredWorkers: 40, workers: 30 });
    expect(demand.get("s1")).toBe(40);
  });

  it("an idle plant (zero funded headcount) adds no labour demand however large its nameplate", () => {
    const demand = makeLabourDemandByState();
    const out = resolveSectorHeadcount({
      ...base,
      labourDemandByState: demand,
      fundedHeadcount: { desiredWorkers: 0, workers: 0 },
    });
    expect(out).toMatchObject({ desiredWorkers: 0, workers: 0 });
    expect(demand.get("s1") ?? 0).toBe(0);
  });
});

describe("resolveSectorHeadcount with an automation crew factor", () => {
  const base = {
    revenue: 1_000_000,
    stateId: "s1",
    rawWorkforceSkillByState: new Map<string, number>(),
    politicalBoard: undefined,
    staffingFactor: 1,
  };

  it("wants fewer workers and records the ones it shed", () => {
    const conventional = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
    });
    const demand = makeLabourDemandByState();
    const displaced = makeLabourDemandByState();
    const automated = resolveSectorHeadcount({
      ...base,
      labourDemandByState: demand,
      labourPerUnitFactor: 0.5,
      automationDisplacedByState: displaced,
    });
    expect(automated.desiredWorkers).toBe(Math.round(conventional.desiredWorkers * 0.5));
    expect(demand.get("s1")).toBe(automated.desiredWorkers);
    expect(displaced.get("s1")).toBeCloseTo(automated.desiredWorkers, 6);
  });

  it("leaves a conventional plant unchanged and sheds no one", () => {
    const displaced = makeLabourDemandByState();
    const plain = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
    });
    const out = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
      labourPerUnitFactor: 1,
      automationDisplacedByState: displaced,
    });
    expect(out.desiredWorkers).toBe(plain.desiredWorkers);
    expect(displaced.get("s1") ?? 0).toBe(0);
  });

  it("compares a funded automated plant against its own method-adjusted crew", () => {
    const out = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
      labourPerUnitFactor: 0.5,
      fundedHeadcount: { desiredWorkers: 7, workers: 7 },
    });
    const automated = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
      labourPerUnitFactor: 0.5,
    });
    expect(out.referenceDesiredWorkers).toBe(automated.desiredWorkers);
  });
});

describe("fundedPayrollShare", () => {
  const base = {
    revenue: 1_000_000 * 0.46,
    stateId: "s1",
    rawWorkforceSkillByState: new Map<string, number>(),
    politicalBoard: undefined,
    staffingFactor: 1,
  };

  it("prices a 1% funded run at about 1% of a 0.46 crew share payroll", () => {
    const reference = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
    }).desiredWorkers;
    const funded = Math.max(1, Math.round(reference * 0.01));
    const out = resolveSectorHeadcount({
      ...base,
      labourDemandByState: makeLabourDemandByState(),
      fundedHeadcount: { desiredWorkers: funded, workers: funded },
    });
    expect(out.referenceDesiredWorkers).toBe(reference);
    const share = fundedPayrollShare({
      fundedDesiredWorkers: out.desiredWorkers,
      referenceDesiredWorkers: out.referenceDesiredWorkers,
    });
    expect(share).toBeCloseTo(funded / reference, 10);
    expect(share).toBeLessThan(0.02);
    // Basis per worker is unchanged by the funded run: payroll / workers agrees.
    const basis = 0.46 * 1_000_000;
    expect((basis * share) / funded).toBeCloseTo(basis / reference, 6);
  });

  it("never exceeds 1 and treats a missing reference as a full basis", () => {
    expect(fundedPayrollShare({ fundedDesiredWorkers: 50, referenceDesiredWorkers: 10 })).toBe(1);
    expect(fundedPayrollShare({ fundedDesiredWorkers: 5, referenceDesiredWorkers: 0 })).toBe(1);
    expect(fundedPayrollShare({ fundedDesiredWorkers: 0, referenceDesiredWorkers: 10 })).toBe(0);
  });
});

describe("per-state minimum wage and union-law bias in sectorLabour", () => {
  it("applies max(federal, state) minimum wage floor to payroll in the state", async () => {
    const { resolveSectorPayroll } = await import("./sectorLabour");
    const { makeAutomationIndexAccumulator, makeWageIndexAccumulator } =
      await import("@/lib/labour/laborCost");
    const { ObjectId } = await import("mongodb");
    const sector = {
      _id: new ObjectId(),
      stateId: "CA",
      countryId: "US",
      sectorType: "retail",
      wageLevel: 1,
    } as unknown as import("@/lib/db/types").CorporateSector;

    const basePayroll = resolveSectorPayroll({
      labour: {
        wagesEnabled: true,
        minWageRatioByCountry: new Map([["US", 0.28]]),
      },
      sector,
      sectorCountryId: "US",
      currentTurn: 10,
      hourlyRevenue: 1000,
      grossMaintenance: 800,
      computedWorkers: 50,
      techLaborCostMultiplier: 1,
      wageIndexByState: new Map([["CA", makeWageIndexAccumulator()]]),
      automationIndexByState: new Map([["CA", makeAutomationIndexAccumulator()]]),
    });

    const stateRaisedPayroll = resolveSectorPayroll({
      labour: {
        wagesEnabled: true,
        minWageRatioByCountry: new Map([["US", 0.28]]),
        minWageRatioByState: new Map([["CA", 0.65]]),
      },
      sector,
      sectorCountryId: "US",
      currentTurn: 10,
      hourlyRevenue: 1000,
      grossMaintenance: 800,
      computedWorkers: 50,
      techLaborCostMultiplier: 1,
      wageIndexByState: new Map([["CA", makeWageIndexAccumulator()]]),
      automationIndexByState: new Map([["CA", makeAutomationIndexAccumulator()]]),
    });

    expect(stateRaisedPayroll.sectorLaborCost).toBeGreaterThan(basePayroll.sectorLaborCost * 1.15);
  });

  it("shifts unionization drift from state right-to-work vs collective bargaining bias", async () => {
    const { resolveSectorLabourEconomics } = await import("./sectorLabour");
    const { makeAutomationIndexAccumulator, makeWageIndexAccumulator } =
      await import("@/lib/labour/laborCost");
    const { ObjectId } = await import("mongodb");
    const makeRun = (stateBias: number) =>
      resolveSectorLabourEconomics({
        labour: {
          wagesEnabled: true,
          unionsEnabled: true,
          fullEnabled: true,
          unionLawBiasByCountry: new Map([["US", 0]]),
          unionLawBiasByState: new Map([["MI", stateBias]]),
        },
        sector: {
          _id: new ObjectId(),
          stateId: "MI",
          countryId: "US",
          sectorType: "manufacturing",
          wageLevel: 1,
          unionization: 25,
        } as unknown as import("@/lib/db/types").CorporateSector,
        sectorCountryId: "US",
        currentTurn: 10,
        hourlyRevenue: 1000,
        grossMaintenance: 800,
        computedWorkers: 50,
        techLaborCostMultiplier: 1,
        wageIndexByState: new Map([["MI", makeWageIndexAccumulator()]]),
        automationIndexByState: new Map([["MI", makeAutomationIndexAccumulator()]]),
        pendingStrikeEvents: [],
      });

    const proUnion = makeRun(35);
    const rightToWork = makeRun(-35);
    expect(proUnion.newUnionization!).toBeGreaterThan(rightToWork.newUnionization!);
  });
});
