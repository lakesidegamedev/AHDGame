import { siteStatement } from "@/lib/corporations/rules/siteStatement";
import { describe, it, expect } from "vitest";
import { soldShareForList, unitsSoldShare } from "@/lib/corporations/fundedClearingReading";
import { ObjectId } from "mongodb";
import { buildSectorPlantsSection } from "./sectorDetailSections";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";

function sectorFixture(patch: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    countryId: "US",
    stateId: "CA",
    sectorType: "manufacturing",
    targetGrowthRate: 0,
    currentGrowthRate: 0,
    currentGrowthCost: 0,
    revenue: 1_000_000,
    profitMargin: 20,
    workers: 100,
    workersDesired: 400,
    labourStaffingFactor: 0.25,
    capitalStock: 200,
    producedUnits: 150,
    soldUnits: 120,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  } as CorporateSector;
}

const BASE_ARGS = {
  sectorType: "manufacturing" as const,
  currentTurn: 100,
  currentYear: 1953,
  governorCap: 0.15,
  governorRampTurns: 48,
  marketSharePercent: 10,
  competitorCount: 3,
  primeRate: 4,
  ceoAcumen: NEUTRAL_STAT,
  hostCostOfLivingIndex: 100,
  techGrowthCostMultiplier: 1,
  corpCapitalAnchor: 10_000_000,
  workers: 100,
  money: {
    realizedRevenueAnchor: 1_000,
    maintenanceNetAnchor: 600,
    labourAnchor: 200,
    growthCostAnchor: 50,
    profitAnchor: 150,
    inputsAnchor: 300,
  },
  regulatoryBurdenPp: 0,
  crisisMarginPenaltyPp: 0,
  depositBound: false,
  fxSpreadRate: 0,
};

describe("buildSectorPlantsSection", () => {
  it("separates internal charges from other costs and excludes allocated income from sale prices", () => {
    const s = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture(),
      money: {
        ...BASE_ARGS.money,
        realizedRevenueAnchor: 1040,
        maintenanceNetAnchor: 650,
        profitAnchor: 140,
        internalSupplyIncomeAnchor: 40,
        internalSupplyChargeAnchor: 50,
      },
    });
    expect(s.pnl.internalSupplyIncomeAnchor).toBe(40);
    expect(s.pnl.internalSupplyChargeAnchor).toBe(50);
    expect(s.pnl.avgSalePriceAnchor).toBeCloseTo(1000 / 120, 8);
    expect(
      s.pnl.revenueAnchor -
        s.pnl.inputsAnchor -
        s.pnl.labourAnchor -
        s.pnl.upkeepAnchor -
        s.pnl.complianceAnchor -
        s.pnl.otherOperatingAnchor -
        s.pnl.growthAndBuildAnchor -
        (s.pnl.internalSupplyChargeAnchor ?? 0)
    ).toBeCloseTo(s.pnl.profitAnchor, 8);
  });
  it("itemises a funded turn's running costs from the settled record, leaving no plug", () => {
    // totalCost 1000 = inputs 300 + wages 200 + site bill 180 (60 idle) + premium 20
    // + write-off 10 + management overhead 150 + growth 90 + compliance 50.
    const statement = siteStatement({ turn: 5, revenue: 1200, totalCost: 1000 });
    const s = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture(),
      money: {
        ...BASE_ARGS.money,
        statement,
        realizedRevenueAnchor: 1200,
        maintenanceNetAnchor: 0,
        inputsAnchor: 300,
        labourAnchor: 200,
        growthCostAnchor: 90,
        profitAnchor: 200,
        fundedComplianceAnchor: 50,
        fundedParts: {
          idleUpkeepAnchor: 60,
          siteRunningAnchor: 120,
          minorInputPremiumAnchor: 20,
          inventoryWriteOffAnchor: 10,
          managementOverheadAnchor: 150,
          growthAnchor: 90,
        },
      },
    });
    expect(s.pnl.upkeepAnchor).toBe(60);
    expect(s.pnl.otherBreakdown).toMatchObject({
      siteRunningAnchor: 120,
      minorInputPremiumAnchor: 20,
      inventoryWriteOffAnchor: 10,
      managementOverheadAnchor: 150,
      managementOverheadRecorded: true,
    });
    expect(s.pnl.otherBreakdown?.remainderAnchor).toBeCloseTo(0, 8);
  });
  it("keeps a free supplier estimate separate from its actual loss on legacy payloads", () => {
    // Everything went to own sites for free: no revenue, the whole bill booked.
    const money = {
      ...BASE_ARGS.money,
      realizedRevenueAnchor: 0,
      maintenanceNetAnchor: 600,
      profitAnchor: -850,
    };
    const supplier = sectorFixture({
      soldUnits: 0,
      producerSettlement: {
        turn: 99,
        products: [
          { commodity: "steel", producedUnits: 5, internalDeliveredUnits: 5, askingUnitPrice: 20 },
        ],
      } as unknown as CorporateSector["producerSettlement"],
    });
    const booked = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({ soldUnits: 0 }),
      money,
    });
    expect(booked.truth.fillAdjustedMarginPct).toBeNull();
    expect(booked.pnl.ownSiteMemoAnchor).toBeUndefined();
    const s = buildSectorPlantsSection({ ...BASE_ARGS, eraUnitScale: 1, sector: supplier, money });
    // 5 units a turn at 20, over a 24-turn day.
    expect(s.pnl.ownSiteMemoAnchor).toBe(2400);
    expect(s.pnl.revenueAnchor).toBe(0);
    expect(s.pnl.profitAnchor).toBe(-850);
    expect(s.truth.fillAdjustedMarginPct).toBeNull();
  });
  it("adds no memo once the deliveries were priced", () => {
    const s = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({
        producerSettlement: {
          turn: 99,
          products: [
            {
              commodity: "steel",
              producedUnits: 5,
              internalDeliveredUnits: 5,
              askingUnitPrice: 20,
            },
          ],
        } as unknown as CorporateSector["producerSettlement"],
      }),
      money: {
        ...BASE_ARGS.money,
        realizedRevenueAnchor: 1040,
        profitAnchor: 190,
        internalSupplyIncomeAnchor: 40,
      },
    });
    expect(s.pnl.ownSiteMemoAnchor).toBeUndefined();
    expect(s.truth.fillAdjustedMarginPct).toBeCloseTo((190 / 1040) * 100, 8);
  });
  it("does not attribute all idle output to an unquantified deposit constraint", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sectorType: "extraction",
      depositBound: true,
      sector: sectorFixture({
        sectorType: "extraction",
        operatingCapacityUnits: 6_291_110,
        producedUnits: 787_066,
        soldUnits: 633_305,
        throughputFactor: 0.965,
        labourStaffingFactor: 1,
      }),
    });
    expect(result.idleCauses.some((cause) => cause.cause === "deposits")).toBe(false);
    expect(result.idleCauses.find((cause) => cause.cause === "other")?.units).toBeGreaterThan(0);
    expect(result.idleCauses.reduce((sum, cause) => sum + cause.units, 0)).toBeCloseTo(
      result.idleUnits!,
      6
    );
  });

  it("names the binding resource when a capped extraction deposit holds capacity back", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sectorType: "extraction",
      sector: sectorFixture({
        sectorType: "extraction",
        operatingCapacityUnits: 1000,
        producedUnits: 184,
        soldUnits: 184,
        labourStaffingFactor: 0.919,
        capacityUtilization: 0.184,
        capacityBindingResource: "iron",
        producerSettlement: {
          turn: 100,
          activeUnits: 1000,
          offeredUnits: 184,
          soldUnits: 184,
          producedUnits: 184,
          plannedRunShare: 1,
          billedRunShare: 1,
          runCutBy: [],
          products: [],
        } as unknown as CorporateSector["producerSettlement"],
      }),
    });
    const deposits = result.idleCauses.find((cause) => cause.cause === "deposits");
    expect(deposits?.heldInput).toBe("Iron Ore");
    expect(deposits?.units).toBeGreaterThan(0);
    expect(result.idleCauses.some((cause) => cause.cause === "other")).toBe(false);
    expect(result.idleCauses.reduce((sum, cause) => sum + cause.units, 0)).toBeCloseTo(
      result.idleUnits!,
      6
    );
  });

  it("splits capacity into produced, sold, unsold and idle without losing units", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ plantCount: 7 }),
    });
    expect(s.plantCount).toBe(7);
    expect(s.capacityUnits).toBe(200);
    expect(s.producedUnits).toBe(150);
    expect(s.soldUnits).toBe(120);
    expect(s.unsoldUnits).toBe(30);
    expect(s.idleUnits).toBe(50);
    expect(s.fillRate).toBeCloseTo(0.8, 6);
  });

  it("does not count output delivered to the company's own sites as unsold (ticket 1757)", () => {
    // Turn 621 shape: 104.34/day made, 29.11 sold, the rest handed free to
    // the owner's US sites. The settlement receipt is per hour.
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        capitalStock: 250,
        producedUnits: 104.34,
        soldUnits: 29.11,
        producerSettlement: {
          turn: 100,
          activeUnits: 10.4167,
          offeredUnits: 4.3474,
          producedUnits: 4.3474,
          soldUnits: 1.2129,
          plannedRunShare: 1,
          products: [
            {
              commodity: "energy",
              book: "world",
              producedUnits: 4.3474,
              offeredUnits: 4.3474,
              soldUnits: 1.2129,
              internalDeliveredUnits: 3.1345,
              askingUnitPrice: 53.88,
            },
          ],
        } as unknown as CorporateSector["producerSettlement"],
      }),
    });
    expect(s.ownSiteUnits).toBeCloseTo(75.23, 1);
    expect(s.unsoldUnits).toBeCloseTo(0, 1);
    expect(s.idleCauses.some((c) => c.cause === "demand")).toBe(false);
  });

  it("reconciles funded group supply rebates received so otherBreakdown has zero remainder", () => {
    const s = buildSectorPlantsSection({
      ...BASE_ARGS,
      sector: sectorFixture(),
      eraUnitScale: 1,
      money: {
        ...BASE_ARGS.money,
        statement: {
          turn: 749,
          externalRevenue: 500,
          externalCost: 115,
          income: 0,
          charge: 0,
          inventoryCredit: 0,
          supportCredit: 0,
          revenue: 500,
          totalCost: 115,
          profit: 385,
          ownSiteMemo: 0,
          netMarginPct: 77,
        },
        realizedRevenueAnchor: 500,
        profitAnchor: 385,
        inputsAnchor: 150,
        labourAnchor: 30,
        growthCostAnchor: 0,
        fundedComplianceAnchor: 5,
        groupSupplyRebateReceivedAnchor: 80,
        fundedParts: {
          idleUpkeepAnchor: 4,
          siteRunningAnchor: 6,
          minorInputPremiumAnchor: 0,
          inventoryWriteOffAnchor: 0,
          managementOverheadAnchor: 0,
          dominanceCostAnchor: 0,
          growthAnchor: 0,
        },
      },
    });
    expect(s.pnl.groupSupplyRebateReceivedAnchor).toBe(80);
    expect(s.pnl.otherBreakdown?.remainderAnchor).toBeCloseTo(0, 8);
    // Visible lines: inputs (150) - group rebate (80) + labour (30) + upkeep (4) + compliance (5) + siteRunning (6) = 115
    const sum =
      s.pnl.inputsAnchor -
      (s.pnl.groupSupplyRebateReceivedAnchor ?? 0) +
      s.pnl.labourAnchor +
      s.pnl.upkeepAnchor +
      s.pnl.complianceAnchor +
      (s.pnl.otherBreakdown?.siteRunningAnchor ?? 0) +
      (s.pnl.otherBreakdown?.remainderAnchor ?? 0);
    expect(sum).toBeCloseTo(115, 8);
  });

  describe("sales record", () => {
    const settlement = (turn: number, soldUnits: number, revenue = soldUnits * 100) =>
      ({
        turn,
        offeredUnits: 20,
        producedUnits: 20,
        soldUnits,
        products: [
          {
            commodity: "healthcare_services",
            book: "state:CA",
            producedUnits: 20,
            offeredUnits: 20,
            soldUnits,
            internalDeliveredUnits: 0,
            revenue,
          },
        ],
      }) as unknown as CorporateSector["producerSettlement"];
    // The legacy pass says this plant has sold under half for 101 turns, is
    // idle on demand and freight limited; the settlement says it sold out.
    const legacy = {
      lowFillTurns: 101,
      soldFraction: 0,
      soldByCommodity: { healthcare_services: 0 },
      soldByCommodityTurn: 108,
      demandIdleTurns: 7,
      deliveryLimitedFraction: 0.3,
      deliveryLimitedFreightClass: "bulk" as const,
    };
    const build = (patch: Partial<CorporateSector>, currentTurn = 111) =>
      buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        currentTurn,
        sector: sectorFixture({ ...legacy, ...patch }),
      });

    it("shows a settled plant selling everything no legacy streak, idle line or freight limit", () => {
      const s = build({
        producerSettlement: settlement(108, 20),
        producedUnits: 20,
        soldUnits: 20,
      });
      expect(s.truth.salesBasis).toBe("settlement");
      expect(s.truth.strandedWarning).toBeNull();
      expect(s.truth.lowFillTurns).toBeNull();
      expect(s.truth.deliveryLimitedFraction).toBeNull();
      expect(s.truth.deliveryLimitedFreightClass).toBeNull();
      expect(s.idleRetirement).toBeUndefined();
      expect(s.truth.soldByCommodity).toEqual([{ commodity: "healthcare_services", fraction: 1 }]);
    });

    it("warns a settled plant under half on its latest turn without stating a streak", () => {
      const s = build({ producerSettlement: settlement(108, 6), producedUnits: 20, soldUnits: 6 });
      expect(s.truth.strandedWarning).toEqual({
        basis: "settlement",
        takenShare: 0.3,
        turnsInRow: null,
      });
      expect(s.truth.lowFillTurns).toBeNull();
    });

    it("reads the settlement, not the legacy figures, when a settlement exists", () => {
      const s = build({
        producerSettlement: settlement(108, 20),
        producedUnits: undefined,
        soldUnits: undefined,
        soldFraction: 0.4,
      });
      expect(s.truth.soldFraction).toBe(1);
    });

    it("keeps the legacy figures, as an estimate, where there is no funded record", () => {
      const s = build({ producerSettlement: undefined });
      expect(s.truth.salesBasis).toBe("estimate");
      expect(s.truth.lowFillTurns).toBe(101);
      expect(s.truth.strandedWarning).toMatchObject({ basis: "estimate", turnsInRow: 101 });
      expect(s.truth.deliveryLimitedFraction).toBe(0.3);
      expect(s.idleRetirement?.turns).toBe(7);
      expect(s.truth.soldByCommodity).toEqual([{ commodity: "healthcare_services", fraction: 0 }]);
    });

    it("reads the legacy figures when the settlement is older than them", () => {
      const s = build({ producerSettlement: settlement(107, 20) });
      expect(s.truth.salesBasis).toBe("estimate");
      expect(s.truth.lowFillTurns).toBe(101);
      expect(s.truth.strandedWarning?.basis).toBe("estimate");
    });
  });

  it("says a sold-out run cut by an input is held by it, not ramping (ticket 1765)", () => {
    const settled = (over: Record<string, unknown>) =>
      buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          capitalStock: 1_000,
          producedUnits: 300,
          soldUnits: 300,
          labourStaffingFactor: 1,
          producerSettlement: {
            turn: 100,
            activeUnits: 100,
            offeredUnits: 30,
            producedUnits: 30,
            soldUnits: 30,
            plannedRunShare: 0.4,
            ...over,
          } as unknown as CorporateSector["producerSettlement"],
        }),
      }).idleCauses;
    // No recorded cut and no arrears: the stop is unexplained, so it is not blamed on inputs.
    expect(settled({}).map((c) => c.cause)).toEqual(["ramping", "other"]);
    const byInput = settled({ runCutBy: ["inputs"], bindingInput: "iron" });
    expect(byInput.map((c) => c.cause)).toEqual(["held", "inputs"]);
    expect(byInput[0]?.heldInput).toBe("Iron Ore");
    const byCash = settled({ runCutBy: ["cash"] });
    expect(byCash.map((c) => c.cause)).toEqual(["held", "cash"]);
    expect(byCash[0]?.heldInput).toBeUndefined();
  });

  it("charges an input cut only for the units it removed from the plant's own target", () => {
    // Capacity 100 with a target of 28.2 (staffing and productivity hold the
    // rest down), planned share 1, and an input limit of 0.9: made 25.4.
    const causes = (over: Record<string, unknown>) =>
      buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          capitalStock: 1_000,
          producedUnits: 254,
          soldUnits: 254,
          labourStaffingFactor: 0.34,
          producerSettlement: {
            turn: 100,
            activeUnits: 100,
            plannedUnits: 28.2,
            plannedRunShare: 1,
            offeredUnits: 25.4,
            producedUnits: 25.4,
            soldUnits: 25.4,
            runCutBy: ["inputs"],
            bindingInput: "coal",
            billedRunShare: 0.9,
            ...over,
          } as unknown as CorporateSector["producerSettlement"],
        }),
      }).idleCauses;
    const inputs = causes({}).find((c) => c.cause === "inputs");
    // 25.4 / 0.9 - 25.4 = 2.82 of 100 capacity, not the 74.6 gap to capacity.
    const capacity = 1_000;
    expect((inputs?.units ?? 0) / capacity).toBeCloseTo(0.0282, 3);
    expect((causes({}).find((c) => c.cause === "staffing")?.units ?? 0) / capacity).toBeGreaterThan(
      0.5
    );
    // A cut run that also ran short of cash keeps the remainder under cash.
    const both = causes({ runCutBy: ["cash", "inputs"] }).map((c) => c.cause);
    expect(both).toContain("inputs");
    expect(both).toContain("cash");
  });

  it("falls back to the pre-migration visible facility count", () => {
    const s = buildSectorPlantsSection({ eraUnitScale: 1, ...BASE_ARGS, sector: sectorFixture() });
    expect(s.plantCount).toBe(1);
  });

  it("surfaces actual staffing beside desired staffing", () => {
    const s = buildSectorPlantsSection({ eraUnitScale: 1, ...BASE_ARGS, sector: sectorFixture() });
    expect(s.workers).toBe(100);
    expect(s.workersDesired).toBe(400);
    expect(s.labourStaffingFactor).toBe(0.25);
  });

  it("names short staffing as an idle cause instead of other limits", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        operatingCapacityUnits: 200,
        producedUnits: 50,
        soldUnits: 48,
        throughputFactor: 1,
        labourStaffingFactor: 0.25,
      }),
    });
    expect(s.idleCauses.map((cause) => cause.cause)).toEqual(["staffing"]);
    expect(s.idleCauses[0]?.units).toBeCloseTo(s.idleUnits!, 8);
  });

  it("keeps other limits only for idle the engine still cannot name", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        operatingCapacityUnits: 200,
        producedUnits: 150,
        soldUnits: 150,
        throughputFactor: 1,
        labourStaffingFactor: 1,
      }),
    });
    expect(s.idleCauses).toEqual([{ cause: "other", units: 50 }]);
  });

  it("includes national dominance in the player-facing build quote", () => {
    const ordinary = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture(),
    });
    const nationallyDominant = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      nationalMarketSharePercent: 60,
      sector: sectorFixture(),
    });

    expect(ordinary.buildQuote.dominanceMultiplier).toBe(1);
    expect(nationallyDominant.buildQuote.dominanceMultiplier).toBeGreaterThan(1);
    expect(nationallyDominant.buildQuote.perUnitAnchor).toBeGreaterThan(
      ordinary.buildQuote.perUnitAnchor
    );
  });

  it("attributes idle capacity exactly — named causes plus other sum to idleUnits", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ throughputFactor: 0.9, strikeStartedAtTurn: 99 }),
      crisisMarginPenaltyPp: -8,
    });
    const total = s.idleCauses.reduce((sum, c) => sum + c.units, 0);
    expect(total).toBeCloseTo(s.idleUnits as number, 6);
    expect(s.idleCauses.map((c) => c.cause)).toContain("inputs");
    expect(s.idleCauses.map((c) => c.cause)).toContain("strike");
  });

  it("names demand-throttled capacity instead of hiding it in other", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: {
        ...sectorFixture({
          capitalStock: 1_000,
          producedUnits: 100,
          soldUnits: 80,
          labourStaffingFactor: 1,
        }),
        demandThrottleFactor: 0.1,
      } as CorporateSector,
    });

    expect(s.idleCauses).toEqual([{ cause: "demand", units: 900 }]);
  });

  it("calls a sold-out throttled plant ramping, not demand limited (ticket 1393)", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: {
        ...sectorFixture({
          capitalStock: 1_000,
          producedUnits: 336,
          soldUnits: 336,
          labourStaffingFactor: 1,
        }),
        demandThrottleFactor: 0.336,
      } as CorporateSector,
    });

    expect(s.fillRate).toBe(1);
    expect(s.idleCauses.map((c) => c.cause)).toEqual(["ramping"]);
  });

  it("reports a mothballed sector's whole capacity as idle under one cause", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ mothballed: true, producedUnits: 0, soldUnits: 0 }),
    });
    expect(s.mothballed).toBe(true);
    expect(s.idleCauses).toEqual([{ cause: "mothballed", units: 200 }]);
  });

  it("keeps the P&L identity: revenue minus every cost line equals the booked profit", () => {
    const s = buildSectorPlantsSection({ eraUnitScale: 1, ...BASE_ARGS, sector: sectorFixture() });
    const costs =
      s.pnl.inputsAnchor +
      s.pnl.labourAnchor +
      s.pnl.upkeepAnchor +
      s.pnl.complianceAnchor +
      s.pnl.otherOperatingAnchor +
      s.pnl.growthAndBuildAnchor;
    expect(s.pnl.revenueAnchor - costs).toBeCloseTo(s.pnl.profitAnchor, 6);
  });

  it("holds the P&L identity when regulation and crises are both live", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ throughputFactor: 0.7 }),
      regulatoryBurdenPp: 5,
      crisisMarginPenaltyPp: -12,
    });
    const costs =
      s.pnl.inputsAnchor +
      s.pnl.labourAnchor +
      s.pnl.upkeepAnchor +
      s.pnl.complianceAnchor +
      s.pnl.otherOperatingAnchor +
      s.pnl.growthAndBuildAnchor;
    expect(s.pnl.revenueAnchor - costs).toBeCloseTo(s.pnl.profitAnchor, 6);
    expect(s.pnl.otherOperatingAnchor).toBeGreaterThanOrEqual(0);
  });

  // Reproduced from prod sector 6a83e59f97baa9dbe6bb7980 (a
  // California newsroom): realized revenue 321,760.57, engine margin 88.63%,
  // wage bill 70,561.75, no growth spend. The engine's operating bill is
  // therefore 36,584.10, which is LESS than the wage bill alone, because the
  // sector's solved other-opex anchor is negative (-0.0754/unit). The panel
  // used to clamp both the inputs line and the residual at zero, so it printed
  // $322K revenue, $70.6K of wages, $0 on every other line, and $285K of profit
  // underneath: 322 - 70.6 = 251.4, not 285.
  describe("signed operating residual (ticket 1122)", () => {
    const REALIZED = 321_760.57;
    const MARGIN_PCT = 88.63;
    const MAINTENANCE = REALIZED * (1 - MARGIN_PCT / 100);
    const LABOUR = 70_561.75;
    const PROFIT = REALIZED - MAINTENANCE;
    const newsroom = {
      eraUnitScale: 1,
      ...BASE_ARGS,
      sectorType: "media" as const,
      sector: sectorFixture({
        sectorType: "media",
        revenue: 243_873.89,
        realizedRevenue: REALIZED,
        laborCost: LABOUR,
        effectiveProfitMargin: MARGIN_PCT,
        currentGrowthCost: 0,
      }),
      money: {
        realizedRevenueAnchor: REALIZED,
        // What sectorDetail passes: gross maintenance NET of the wage carve-out.
        // Negative here, and that is the sector's real state, not an error.
        maintenanceNetAnchor: MAINTENANCE - LABOUR,
        labourAnchor: LABOUR,
        growthCostAnchor: 0,
        profitAnchor: PROFIT,
        inputsAnchor: 12_400,
      },
    };

    it("reproduces the owner's 322 / 70.6 / 285 panel and makes it add up", () => {
      const s = buildSectorPlantsSection(newsroom);
      expect(s.pnl.revenueAnchor).toBeCloseTo(321_760.57, 2);
      expect(s.pnl.labourAnchor).toBeCloseTo(70_561.75, 2);
      expect(s.pnl.profitAnchor).toBeCloseTo(285_176.39, 2);

      const costs =
        s.pnl.inputsAnchor +
        s.pnl.labourAnchor +
        s.pnl.upkeepAnchor +
        s.pnl.complianceAnchor +
        s.pnl.otherOperatingAnchor +
        s.pnl.growthAndBuildAnchor;
      expect(s.pnl.revenueAnchor - costs).toBeCloseTo(s.pnl.profitAnchor, 6);
      // The lines the player reads must total the engine's operating bill, not
      // the wage bill on its own.
      expect(costs).toBeCloseTo(MAINTENANCE, 6);
    });

    it("shows the input bill at its real size instead of clamping it to zero", () => {
      const s = buildSectorPlantsSection(newsroom);
      expect(s.pnl.inputsAnchor).toBeCloseTo(12_400, 6);
    });

    it("carries the offsetting credit as a negative residual, not a hidden zero", () => {
      const s = buildSectorPlantsSection(newsroom);
      expect(s.pnl.otherOperatingAnchor).toBeLessThan(0);
    });

    it("does not double count wages in cost per unit when the residual is a credit", () => {
      const s = buildSectorPlantsSection(newsroom);
      const produced = s.producedUnits as number;
      // Operating cost per produced unit is the engine's bill spread over
      // output. Flooring maintenanceNet on its own would have charged the full
      // wage bill with no credit against it, i.e. roughly twice the truth.
      expect(s.truth.costPerUnitAnchor).toBeCloseTo(MAINTENANCE / produced, 6);
      expect(s.truth.costPerUnitAnchor).toBeLessThan(LABOUR / produced);
    });
  });

  it("quotes a per-unit build price the dialog can multiply, with an affordable cap", () => {
    const s = buildSectorPlantsSection({ eraUnitScale: 1, ...BASE_ARGS, sector: sectorFixture() });
    expect(s.buildQuote.perUnitAnchor).toBeGreaterThan(0);
    expect(s.buildQuote.maxAffordableUnits).toBe(
      Math.floor(BASE_ARGS.corpCapitalAnchor / s.buildQuote.perUnitAnchor)
    );
    expect(s.buildTurns).toBe(36); // manufacturing
  });

  it("credits delivery only up to the settled turn, not the schedule", () => {
    const order = { unitsOrdered: 1000, costPaidAnchor: 4000, startTurn: 110, onlineTurn: 143 };
    const at = (settled: number | undefined, world?: number) =>
      buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        currentTurn: 130,
        worldBuildSettledTurn: world,
        sector: sectorFixture({
          buildQueue: [{ ...order, smooth: true, deliveryBaseFraction: 0 }],
          buildDeliverySettledTurn: settled,
        }),
      }).buildQueue[0];
    const caught = at(130);
    expect(caught.unitsDelivered).toBeGreaterThan(0);
    const lagging = at(110);
    expect(lagging.unitsDelivered).toBe(0);
    expect(lagging.progress).toBe(0);
    // Sector stamp absent: the world stamp applies.
    expect(at(undefined, 110).unitsDelivered).toBe(0);
    // Forward ramp still describes the schedule.
    expect(lagging.unitsPerTurn).toBe(caught.unitsPerTurn);
  });

  it("turns the build queue into countdowns the panel can render", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        buildQueue: [
          { unitsOrdered: 40, costPaidAnchor: 4000, startTurn: 90, onlineTurn: 162 },
          { unitsOrdered: 10, costPaidAnchor: 1000, startTurn: 40, onlineTurn: 100 },
        ],
        buildDeliverySettledTurn: BASE_ARGS.currentTurn,
      }),
    });
    expect(s.buildQueue[0]).toMatchObject({ orderIndex: 0, turnsRemaining: 62 });
    expect(s.buildQueue[1]).toMatchObject({ orderIndex: 1, turnsRemaining: 0, progress: 1 });
  });

  it("keeps the completion turn a shortage-accelerated order was quoted", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        buildQueue: [
          {
            unitsOrdered: 40,
            costPaidAnchor: 4000,
            startTurn: 90,
            onlineTurn: 105,
            accelerated: true,
            acceleratedFromTurn: 112,
          },
          { unitsOrdered: 40, costPaidAnchor: 4000, startTurn: 90, onlineTurn: 105 },
        ],
        buildDeliverySettledTurn: BASE_ARGS.currentTurn,
      }),
    });
    expect(s.buildQueue[0]).toMatchObject({
      onlineTurn: 105,
      accelerated: true,
      acceleratedFromTurn: 112,
    });
    expect(s.buildQueue[1]).toMatchObject({ accelerated: false, acceleratedFromTurn: null });
  });

  it("passes stamped plantUnits through buildQueue orders and omits missing or invalid values", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({
        buildQueue: [
          {
            unitsOrdered: 100,
            costPaidAnchor: 4000,
            startTurn: 90,
            onlineTurn: 105,
            plantUnits: 25,
          },
          { unitsOrdered: 100, costPaidAnchor: 4000, startTurn: 90, onlineTurn: 105 },
          {
            unitsOrdered: 100,
            costPaidAnchor: 4000,
            startTurn: 90,
            onlineTurn: 105,
            plantUnits: 0,
          },
        ],
        buildDeliverySettledTurn: BASE_ARGS.currentTurn,
      }),
    });
    expect(s.buildQueue[0].plantUnits).toBe(25);
    expect(s.buildQueue[1]).not.toHaveProperty("plantUnits");
    expect(s.buildQueue[2]).not.toHaveProperty("plantUnits");
  });

  it("counts the governor down from the sector's first plants turn", () => {
    const active = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ plantsStartTurn: 80 }),
    });
    expect(active.governor).toMatchObject({ active: true, turnsRemaining: 28 });
    const done = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ plantsStartTurn: 10 }),
    });
    expect(done.governor).toMatchObject({ active: false, turnsRemaining: 0 });
  });

  it("returns null unit fields before the sector's first plants turn has run", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture({ producedUnits: undefined, soldUnits: undefined }),
    });
    expect(s.producedUnits).toBeNull();
    expect(s.fillRate).toBeNull();
    expect(s.idleCauses).toEqual([]);
  });

  // ─── Truth headline ────────────────────────────────────────────────────────
  describe("truth headline", () => {
    it("computes sold fraction, per-unit received vs cost, and the fill-adjusted margin", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          soldFraction: 0.147,
          soldByCommodity: { steel: 0.2, coal: 0.1 },
        }),
      });
      // The units ratio (120 sold of 150 made) wins over the stored engine value,
      // so the tile cannot disagree with the Offered / Sold / Unsold rows.
      expect(s.truth.soldFraction).toBeCloseTo(120 / 150, 6);
      expect(s.truth.soldByCommodity).toEqual([
        { commodity: "steel", fraction: 0.2 },
        { commodity: "coal", fraction: 0.1 },
      ]);
      // Received per PRODUCED unit: 1000 / 150. Cost per produced unit spreads
      // the full operating bill (maintenanceNet 600 + labour 200) over 150.
      expect(s.truth.receivedPerUnitAnchor).toBeCloseTo(1000 / 150, 6);
      expect(s.truth.costPerUnitAnchor).toBeCloseTo(800 / 150, 6);
      // Net margin: profit 150 over realized revenue 1000.
      expect(s.truth.fillAdjustedMarginPct).toBeCloseTo((150 / 1000) * 100, 6);
    });

    it("one receipt gives one sold share on the list row, sector headline and money panel", () => {
      const receipt = {
        turn: 99,
        offeredUnits: 1852,
        soldUnits: 1385,
        revenue: 1000,
        products: [
          { commodity: "software", offeredUnits: 1000, soldUnits: 750, askingUnitPrice: 1 },
          { commodity: "electronics", offeredUnits: 852, soldUnits: 635, askingUnitPrice: 1 },
        ],
      };
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          producedUnits: 1750,
          soldUnits: 1385,
          producerSettlement: receipt as unknown as CorporateSector["producerSettlement"],
        }),
      });
      const expected = 1385 / 1852;
      const list = soldShareForList(receipt, 100, 0.5);
      const money = unitsSoldShare(s.settledOffer?.offered, s.settledOffer?.sold);
      expect(list).toBeCloseTo(expected, 6);
      expect(s.truth.soldFraction).toBeCloseTo(expected, 6);
      expect(s.fillRate).toBeCloseTo(expected, 6);
      expect(money).toBeCloseTo(expected, 6);
    });

    it("ticket 1773: stored 100% beside 139 sold of 195 made reads 71%, not 100%", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({ producedUnits: 195, soldUnits: 139, soldFraction: 1 }),
      });
      expect(s.truth.soldFraction).toBeCloseTo(139 / 195, 6);
      expect(s.fillRate).toBeCloseTo(139 / 195, 6);
      expect(s.unsoldUnits).toBeCloseTo(56, 6);
    });

    it("falls back to the stored engine value only when unit counts are missing", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          producedUnits: undefined,
          soldUnits: undefined,
          soldFraction: 0.4,
        }),
      });
      expect(s.truth.soldFraction).toBeCloseTo(0.4, 6);
    });

    it("falls back to the units ratio when the engine wrote no soldFraction", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture(),
      });
      expect(s.truth.soldFraction).toBeCloseTo(120 / 150, 6);
      expect(s.truth.soldByCommodity).toEqual([]);
    });

    it("returns null per-unit figures at zero produced without dividing by zero", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({ producedUnits: 0, soldUnits: 0 }),
        money: { ...BASE_ARGS.money, realizedRevenueAnchor: 0, profitAnchor: -850 },
      });
      expect(s.truth.receivedPerUnitAnchor).toBeNull();
      expect(s.truth.costPerUnitAnchor).toBeNull();
      // Nothing sold but costs still exist: the net margin reads as the floor
      // rather than null, and there is no path to profit at this fill.
      expect(s.truth.fillAdjustedMarginPct).toBeNull();
      expect(s.truth.breakEven).toEqual({ status: "not_at_current_fills", turns: null });
    });

    it("handles zero sold with positive production: everything made, nothing bought", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({ soldUnits: 0 }),
        money: { ...BASE_ARGS.money, realizedRevenueAnchor: 0, profitAnchor: -850 },
      });
      expect(s.truth.soldFraction).toBe(0);
      expect(s.truth.receivedPerUnitAnchor).toBe(0);
      expect(s.truth.costPerUnitAnchor).toBeCloseTo(800 / 150, 6);
      expect(s.truth.breakEven.status).toBe("not_at_current_fills");
    });

    it("treats sold == produced as a full fill with received above cost", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({ soldUnits: 150 }),
      });
      expect(s.truth.soldFraction).toBe(1);
      expect(s.truth.receivedPerUnitAnchor! > s.truth.costPerUnitAnchor!).toBe(true);
    });

    it("reports profitable now at zero CIP with positive profit", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture(),
      });
      expect(s.truth.breakEven).toEqual({ status: "profitable_now", turns: null });
    });

    it("counts break-even turns against outstanding CIP on the per-turn clock", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          constructionInProgressAnchor: 9_000,
          buildQueue: [{ unitsOrdered: 10, costPaidAnchor: 100, startTurn: 100, onlineTurn: 101 }],
        }),
      });
      // Profit is 150 ₳ per financial DAY, i.e. 150 / 24 per turn.
      expect(s.truth.breakEven).toEqual({ status: "turns", turns: Math.ceil(100 / (150 / 24)) });
    });

    it("says not at current fills when CIP is outstanding and profit is not positive", () => {
      const s = buildSectorPlantsSection({
        eraUnitScale: 1,
        ...BASE_ARGS,
        sector: sectorFixture({
          constructionInProgressAnchor: 9_000,
          buildQueue: [{ unitsOrdered: 10, costPaidAnchor: 100, startTurn: 100, onlineTurn: 101 }],
        }),
        money: { ...BASE_ARGS.money, profitAnchor: -10 },
      });
      expect(s.truth.breakEven).toEqual({ status: "not_at_current_fills", turns: null });
    });
  });
});

describe("sector investment quote context", () => {
  it("keeps the measured sizing limit distinct from the weighted expansion signal", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture(),
      demandGapUnits: 10000,
      measuredDemandGapUnits: 120,
    });
    expect(result.demandGapUnits).toBe(10000);
    expect(result.measuredDemandGapUnits).toBe(120);
    const idle = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({ demandThrottleFactor: 0.5 }),
      demandGapUnits: 10000,
      measuredDemandGapUnits: 120,
    });
    expect(idle.measuredDemandGapUnits).toBe(0);
  });

  it("quotes cold upkeep using the same capped maintenance basis as the turn", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({
        plantsUpkeepMarginBasisAnchor: 100,
        plantsStartTurn: 1,
        clearingStartTurn: 1,
        activeCapacityPercent: 25,
        plantsPnl: { turn: BASE_ARGS.currentTurn } as NonNullable<CorporateSector["plantsPnl"]>,
      }),
      money: { ...BASE_ARGS.money, nameplateRevenueAnchor: 1000 },
      investment: { overheadDailyAnchor: 10, taxRatePercent: 25, freightNetCostDailyAnchor: 4 },
    });
    expect(result.activeCapacityPercent).toBe(25);
    // The maintenance anchor is capped at the default 65% cost share.
    expect(result.capacityRecovery?.coldUpkeepDailyAnchor).toBeCloseTo(1000 * 0.65 * 0.05, 8);
    expect(result.investment).toMatchObject({
      overheadDailyAnchor: 10,
      taxRatePercent: 25,
      freightNetCostDailyAnchor: 4,
    });
    expect(result.buildQuote.expansionMultiplier).toBe(0.8);
  });
  it.each([
    { plantsStartTurn: 80, clearingStartTurn: 1 },
    { plantsStartTurn: 1, clearingStartTurn: 80 },
    { plantsStartTurn: undefined, clearingStartTurn: 1 },
  ])("withholds recurring returns while market support is unsettled: %j", (starts) => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      money: { ...BASE_ARGS.money, nameplateRevenueAnchor: 1000 },
      sector: sectorFixture({
        ...starts,
        plantsUpkeepMarginBasisAnchor: 0.5,
        plantsPnl: { turn: BASE_ARGS.currentTurn } as NonNullable<CorporateSector["plantsPnl"]>,
      }),
      investment: { overheadDailyAnchor: 10, taxRatePercent: 25 },
    });
    expect(result.investment).toBeUndefined();
  });
  it("builds the forecast inputs for a small sector founded after the world ramp ended", () => {
    // A funded sector carries a booked P&L with no cost breakdown and was
    // founded recently; the world's market support ramp ended long before.
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      currentTurn: 166,
      eraUnitScale: 1,
      worldGovernorAnchorTurn: 1,
      money: { ...BASE_ARGS.money, nameplateRevenueAnchor: 1000 },
      sector: sectorFixture({
        capitalStock: 1.3258,
        operatingCapacityUnits: 1.3258,
        producedUnits: 1.3902,
        soldUnits: 1.4452,
        effectiveProfitMargin: 50,
        plantsStartTurn: 160,
        clearingStartTurn: undefined,
        plantsPnl: {
          turn: 166,
          source: "funded",
          revenue: 85861.4,
          profit: 43148.1,
          totalCost: 42713.3,
          compliance: 0,
          stockAddedAtCost: 0,
          transitionSupport: 0,
        } as unknown as NonNullable<CorporateSector["plantsPnl"]>,
      }),
      investment: { overheadDailyAnchor: 10, taxRatePercent: 25 },
    });
    expect(result.investment).toBeDefined();
    expect(result.investmentWithheld).toBeUndefined();
  });

  it("names the missing input when the forecast is withheld", () => {
    const base = {
      ...BASE_ARGS,
      eraUnitScale: 1,
      money: { ...BASE_ARGS.money, nameplateRevenueAnchor: 1000 },
      investment: { overheadDailyAnchor: 10, taxRatePercent: 25 },
    };
    const pnl = { turn: BASE_ARGS.currentTurn } as NonNullable<CorporateSector["plantsPnl"]>;
    const common = { plantsStartTurn: 1, clearingStartTurn: 1, effectiveProfitMargin: 35 };
    expect(
      buildSectorPlantsSection({
        ...base,
        sector: sectorFixture({ ...common, plantsPnl: { turn: 1 } as typeof pnl }),
      }).investmentWithheld
    ).toBe("stale");
    expect(
      buildSectorPlantsSection({
        ...base,
        sector: sectorFixture({ ...common, plantsPnl: pnl, transitionFromStrategyId: "x" }),
      }).investmentWithheld
    ).toBe("transition");
    expect(
      buildSectorPlantsSection({
        ...base,
        sector: sectorFixture({
          ...common,
          effectiveProfitMargin: undefined,
          plantsPnl: pnl,
        }),
      }).investmentWithheld
    ).toBe("upkeepBasis");
    expect(
      buildSectorPlantsSection({
        ...base,
        sector: sectorFixture({ ...common, plantsStartTurn: 90, plantsPnl: pnl }),
      }).investmentWithheld
    ).toBe("ramp");
  });

  it("withholds investment estimates when the operating figures are stale", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({
        plantsUpkeepMarginBasisAnchor: 0.5,
        plantsPnl: { turn: BASE_ARGS.currentTurn - 1 } as NonNullable<CorporateSector["plantsPnl"]>,
      }),
      money: { ...BASE_ARGS.money, nameplateRevenueAnchor: 1000 },
      investment: { overheadDailyAnchor: 10, taxRatePercent: 25 },
    });
    expect(result.capacityRecovery).toBeDefined();
    expect(result.investment).toBeUndefined();
  });
});

describe("partial mothball attribution", () => {
  it("names parked capacity separately and never exceeds total idle units", () => {
    const result = buildSectorPlantsSection({
      ...BASE_ARGS,
      eraUnitScale: 1,
      sector: sectorFixture({
        activeCapacityPercent: 25,
        producedUnits: 40,
        soldUnits: 40,
        throughputFactor: 0.8,
      }),
    });
    expect(result.idleCauses.find((cause) => cause.cause === "mothballed")?.units).toBe(150);
    expect(result.idleCauses.reduce((sum, cause) => sum + cause.units, 0)).toBeCloseTo(160, 8);
  });
});

describe("buildSectorPlantsSection: room to build agrees with the engine (ticket 1370)", () => {
  it("reports no room while the sector's own demand throttle holds it back", () => {
    const held = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      demandGapUnits: 3_000,
      sector: sectorFixture({ demandThrottleFactor: 0.1 }),
    });
    expect(held.roomHeldByOwnIdle).toBe(true);
    expect(held.demandGapUnits).toBe(0);
    const running = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      demandGapUnits: 3_000,
      sector: sectorFixture({ demandThrottleFactor: 1 }),
    });
    expect(running.roomHeldByOwnIdle).toBe(false);
    expect(running.demandGapUnits).toBe(3_000);
  });

  it("does not hold room for a mothballed sector, whose idle capacity is the owner's choice", () => {
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      demandGapUnits: 3_000,
      sector: sectorFixture({ demandThrottleFactor: 0.1, mothballed: true }),
    });
    expect(s.roomHeldByOwnIdle).toBe(false);
  });
});

describe("buildSectorPlantsSection: materialCapex quote reconciliation", () => {
  it("reconciles bomLines to live material cost and keeps financedPerUnitAnchor on the active ramp", () => {
    const livePrices = {
      steel: 1800,
      building_materials: 600,
      electronics: 450,
      vehicles: 30000,
      freight: 120,
      construction_services: 35000,
    };
    const s = buildSectorPlantsSection({
      eraUnitScale: 1,
      ...BASE_ARGS,
      sector: sectorFixture(),
      materialCapexEnabled: true,
      liveBomShare: 1 / 24,
      livePrices,
    });
    expect(s.buildQuote.materialCapexEnabled).toBe(true);
    expect(s.buildQuote.liveBomShare).toBeCloseTo(1 / 24, 6);
    expect(s.buildQuote.financedPerUnitAnchor).toBeDefined();
    expect(s.buildQuote.perUnitAnchor).toBeGreaterThan(s.buildQuote.financedPerUnitAnchor!);
    const bomSum = (s.buildQuote.bomLines ?? []).reduce((acc, row) => acc + row.spendAnchor, 0);
    const plantUnits = plantSizeForSector({ sectorType: BASE_ARGS.sectorType });
    expect(bomSum).toBeCloseTo((s.buildQuote.materialPerUnitAnchor ?? 0) * plantUnits, 4);
  });
});
