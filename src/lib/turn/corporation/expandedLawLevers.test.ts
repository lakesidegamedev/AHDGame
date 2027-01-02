import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMMODITY_TYPES,
  type CommodityType,
  type ExtractableResource,
} from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityPrice, CorporateSector, Corporation } from "@/lib/db/types";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { NEUTRAL_LAW_LEVERS, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { computeRevenueEffects } from "@/lib/corporations/rules/revenueEffects";
import {
  NO_TRANSITION_POLICY,
  rareEarthRecoveryShare,
  sectorTransitionAdjustment,
} from "@/lib/energyTransition/rules";
import {
  agricultureYieldLoss,
  climateEffectEntries,
  climateExposureFromTags,
} from "@/lib/crises/rules/climateEffects";
import {
  MAX_CREW_RETENTION,
  NO_AUTOMATION_POLICY,
  automationCrewRetention,
} from "@/lib/automationPolicy/rules";
import {
  absorptionHalfLifeYears,
  advanceAutomationAbsorption,
} from "@/lib/societyPressures/rules/automation";
import { NO_SOCIETY_LAWS } from "@/lib/societyPressures/rules/laws";
import { advanceRegionSocietyPressures } from "@/lib/societyPressures/rules/region";
import { fertilityPolicyIndex } from "@/lib/resetMetrics/rules/fertilityPolicy";
import { settleFreightNetwork } from "@/lib/logistics/settlement";
import {
  applyScarcitySpikeBuffer,
  priceCommodity,
  type CommodityPricingContext,
} from "@/lib/turn/commodity/pricing";
import {
  crossBorderCommodityFreightCost,
  runFreightSettlementPhase,
} from "@/lib/turn/commodity/sourcingSettlement";
import type { CountryLedger, GlobalLedger, StateLedger } from "@/lib/turn/commodity/ledgerTypes";
import {
  royaltyDueAnchor,
  settleExtractionContracts,
} from "@/lib/turn/extraction/contractSettlement";
import { pickNppProspect } from "@/lib/turn/npp/nppProspecting";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { launchCorpProspect } from "@/lib/extraction/commands/launchCorpProspect";
import { launchGovernmentProspect } from "@/lib/extraction/commands/launchGovernmentProspect";
import {
  resolveAutomationAbsorptionMult,
  resolveAutomationRetentionPp,
  resolveCriticalMineralRecoveryPp,
  resolveExtractionRoyaltyMult,
  resolveFamilyLeaveFertilityBoost,
  resolveGigPayrollMult,
  resolvePayrollLeaveCostMult,
  resolveProspectCostMult,
  resolveScarcitySpikeBuffer,
  resolveSectorLawMarginPp,
  resolveSoeLawEfficiencyPp,
  resolveWorkweekLevers,
} from "./lawLeverLookups";
import {
  accumulateMarginModifiers,
  fundedInlineMargins,
  type MarginStackInput,
} from "./sectorTurn/marginStack";
import { createSectorTechEffectsResolver } from "./sectorTurn/sectorTechEffects";
import { createSectorAutomationResolver } from "./sectorTurn/turnCache";
import { producerAutomationLabourFactor } from "./producerPhysicalHelpers";
import { resolveSectorLabourProductionEffects, resolveSectorPayroll } from "./sectorLabour";
import type { CorporationLookups } from "./types";

vi.mock("@/lib/era/context", () => ({
  getEraContext: async () => ({ year: 2027 }),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn().mockResolvedValue(undefined),
  emitTxBulk: vi.fn().mockResolvedValue(undefined),
  loadTxThresholds: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/demographics/worldEpoch", () => ({
  ensureDemographicWorldEpoch: vi.fn(async () => "expanded-law-levers-epoch"),
}));
vi.mock("@/lib/demographics/flowJournal", () => ({
  resumeDemographicFlowReceipt: vi.fn(async () => null),
  freezeAndApplyDemographicFlowPlan: vi.fn(
    async (_db: Db, plan: { stats: { regionsProcessed: number; circuitBreakerTrips: number } }) =>
      plan.stats
  ),
}));

const levers = (overrides: Partial<LawLevers>): LawLevers => ({
  ...NEUTRAL_LAW_LEVERS,
  ...overrides,
});

const BASE_PRICES = Object.fromEntries(COMMODITY_TYPES.map((c) => [c, 100])) as Record<
  CommodityType,
  number
>;

function makeMarginInput(overrides?: {
  sectorType?: MarginStackInput["sector"]["sectorType"];
  strategyId?: string;
  stateOwned?: boolean;
  isFunded?: boolean;
  lawLeversByCountry?: CorporationLookups["lawLeversByCountry"];
  lawLeversByState?: CorporationLookups["lawLeversByState"];
}): MarginStackInput {
  const corpId = new ObjectId();
  const sectorId = new ObjectId();
  const lookups = {
    revenueEffects: { enabled: true, monopolyCharge: false, dominanceCost: false },
    activeSubsidies: [],
    activeFtaPairs: new Set<string>(),
    activeDisasterEffectsByState: new Map(),
    exportIntensityByCountry: new Map(),
    stateSectorSpecializationByState: new Map(),
    stateResourceCapacityByState: new Map(),
    macroInflationByCountry: new Map(),
    macroDebtToGdpByCountry: new Map(),
    macroDeficitByCountry: new Map(),
    sovereignDefaultMarginByCorpId: new Map(),
    investorConfidenceByCountry: new Map(),
    economicModelByCountry: new Map(),
    regionalConditionMarginByState: new Map(),
    nationalCommodityBalancesByCountry: new Map(),
    rawStateBalances: new Map(),
    stateMetricsByState: new Map(),
    politicalBaseModifiersByState: new Map(),
    lawLeversByCountry: overrides?.lawLeversByCountry,
    lawLeversByState: overrides?.lawLeversByState,
  } as unknown as CorporationLookups;

  return {
    corp: {
      _id: corpId,
      countryId: "US",
      headquartersState: "TX",
      type: overrides?.sectorType ?? "agriculture",
      secondaryType: undefined,
      typeSwitchTurn: undefined,
      groupRestructuringPenalty: undefined,
      countryOwnerId: overrides?.stateOwned ? "US" : undefined,
      logisticsStrength: 0,
      soeMandate: undefined,
    },
    sector: {
      _id: sectorId,
      stateId: "TX",
      sectorType: overrides?.sectorType ?? "agriculture",
      strategyId: overrides?.strategyId ?? "standard",
      transitionFromStrategyId: undefined,
      transitionStartTurn: undefined,
      countryId: "US",
      profitMargin: 15,
      soeMandate: undefined,
    },
    lookups,
    sectorId: sectorId.toHexString(),
    corpId: corpId.toHexString(),
    tariffMarket: {
      tariffs: [],
      weights: { globalWeight: 1, nationalWeight: 0, localWeight: 0 },
      domesticMalus: 0,
    },
    strategySupply: {},
    strategyDemand: {},
    strategyIsTransitioning: false,
    techEffects: {
      marginBonus: 0,
      tariffShield: 0,
      dominanceShield: 0,
      outputRateMult: {},
      inputRateMult: {},
      laborCostMultiplier: 1,
      growthCostMultiplier: 1,
      expansionDiscount: 0,
    } as unknown as MarginStackInput["techEffects"],
    sectorMarketSharePct: 10,
    nationalDominanceSharePct: 5,
    sectorCountryId: "US",
    corpCountry: "US",
    turn: 50,
    currentTurn: 50,
    plantsEnabled: true,
    isFunded: overrides?.isFunded ?? true,
    skipLegacyMargin: false,
    plantsRampLambda: 1,
    newNegativeProductionTurns: 0,
    newPolicyLevel: 0,
    embargoTradeExposureActive: false,
    soeConcentrationMultiplier: 1,
    corpSectorCount: 1,
    strikeMarginModifier: 0,
    wideCommodityBalances: new Map(),
    politicalBoard: undefined,
    marginLevelTrimPp: 0,
  };
}

function makePricingContext(
  commodity: CommodityType,
  balance: { supply: number; demand: number },
  overrides?: Partial<CommodityPricingContext>
): CommodityPricingContext {
  const zero = () => ({ supply: 0, demand: 0 });
  const global: GlobalLedger = new Map(
    COMMODITY_TYPES.map((c) => [c, c === commodity ? { ...balance } : zero()])
  );
  const byState: StateLedger = new Map([
    ["TX", new Map(COMMODITY_TYPES.map((c) => [c, c === commodity ? { ...balance } : zero()]))],
  ]);
  const byCountry: CountryLedger = new Map([
    ["US", new Map(COMMODITY_TYPES.map((c) => [c, c === commodity ? { ...balance } : zero()]))],
  ]);
  return {
    ledgerBasePrices: BASE_PRICES,
    commodityNominalPriceIndex: 1,
    scarcityDriftEnabled: true,
    commandEconomyEnabled: false,
    priceCurrentYear: null,
    freightRampFraction: 1,
    freightSettlement: null,
    existingPriceMap: new Map(),
    nudgeMap: new Map(),
    laggedRatios: new Map(),
    reachableBooks: new Map([
      [
        "US" as CountryId,
        new Map([
          [
            commodity,
            {
              supply: balance.supply,
              demand: balance.demand,
              domesticDemand: balance.demand,
              imports: 0,
              exports: 0,
              blockedSupply: 0,
              untradedSupply: 0,
            },
          ],
        ]),
      ],
    ]),
    global,
    byCountry,
    byState,
    allStates: [{ _id: "TX" }],
    stateToCountry: new Map([["TX", "US"]]),
    demandTruncated: new Map(),
    scarcityMultByCommodity: new Map(),
    appliedGlobalPrices: new Map(),
    appliedStatePrices: new Map(),
    appliedNationalPrices: new Map(),
    turn: 10,
    now: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("L75 extractionRoyaltyMult and prospectCostMult", () => {
  it("scales royaltyDueAnchor on both stances, clamps to [0.5, 1.8], and stays identical at neutral", () => {
    const base = royaltyDueAnchor(0.01, 0.5, 10_000, 100);
    expect(royaltyDueAnchor(0.01, 0.5, 10_000, 100, 1)).toBe(base);
    expect(royaltyDueAnchor(0.01, 0.5, 10_000, 100, 1.45)).toBeCloseTo(base * 1.45, 9);
    expect(royaltyDueAnchor(0.01, 0.5, 10_000, 100, 0.65)).toBeCloseTo(base * 0.65, 9);
    expect(royaltyDueAnchor(0.01, 0.5, 10_000, 100, 3.0)).toBeCloseTo(base * 1.8, 9);
    expect(royaltyDueAnchor(0.01, 0.5, 10_000, 100, 0.1)).toBeCloseTo(base * 0.5, 9);

    expect(resolveExtractionRoyaltyMult(undefined, undefined)).toBe(1);
    expect(
      resolveExtractionRoyaltyMult({ extractionRoyaltyMult: 1.45 }, { extractionRoyaltyMult: 1.2 })
    ).toBeCloseTo(1.74, 9);
    expect(
      resolveExtractionRoyaltyMult({ extractionRoyaltyMult: 1.6 }, { extractionRoyaltyMult: 1.5 })
    ).toBe(1.8);
    expect(
      resolveExtractionRoyaltyMult({ extractionRoyaltyMult: 0.6 }, { extractionRoyaltyMult: 0.6 })
    ).toBe(0.5);
  });

  it("threads lawLeversByCountry and lawLeversByState into settleExtractionContracts", async () => {
    const runWithLevers = async (
      countryLevers?: Partial<LawLevers>,
      stateLevers?: Partial<LawLevers>
    ) => {
      const f = createTransactionalMemoryDb();
      const corpId = new ObjectId();
      const now = new Date("2027-01-01T00:00:00Z");
      const contract: ExtractionContract = {
        _id: new ObjectId(),
        stateId: "TX",
        countryId: "US",
        corporationId: corpId,
        resource: "oil",
        share: 0.5,
        grantedTurn: 1,
        grantedBy: "us-congress",
        grantedByLevel: "national",
        status: "active",
        royaltyRatePerTurn: 0.01,
        missedPayments: 0,
        updatedAt: now,
      };
      f.memory.seed("extractionContracts", [{ ...contract }]);
      f.memory.seed("stateResourceCapacity", [
        {
          _id: "US:TX",
          stateId: "TX",
          countryId: "US",
          resources: { oil: 10_000 },
          updatedAt: now,
        },
      ]);
      f.memory.seed("commodityPrices", [
        {
          _id: "oil",
          commodity: "oil",
          basePrice: 100,
          globalPrice: 100,
          statePrices: { TX: 100 },
          turn: 5,
          updatedAt: now,
        },
      ]);
      f.memory.seed("corporations", [
        {
          _id: corpId,
          name: "Pioneer Oil",
          countryId: "US",
          liquidCurrencyCode: "USD",
          liquidCapital: 1_000_000,
        },
      ]);
      f.memory.seed("federalBudget", [{ _id: "US", countryId: "US", treasuryBalance: 0 }]);
      f.memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);

      return settleExtractionContracts(
        f.db,
        6,
        now,
        false,
        countryLevers || stateLevers
          ? {
              lawLeversByCountry: countryLevers ? new Map([["US", countryLevers]]) : undefined,
              lawLeversByState: stateLevers ? new Map([["TX", stateLevers]]) : undefined,
            }
          : undefined
      );
    };

    const baseline = await runWithLevers();
    const neutral = await runWithLevers(NEUTRAL_LAW_LEVERS, NEUTRAL_LAW_LEVERS);
    const higher = await runWithLevers(
      { extractionRoyaltyMult: 1.45 },
      { extractionRoyaltyMult: 1.1 }
    );
    const lower = await runWithLevers({ extractionRoyaltyMult: 0.65 });

    expect(neutral.totalRoyaltyAnchor).toBe(baseline.totalRoyaltyAnchor);
    expect(higher.totalRoyaltyAnchor).toBeCloseTo(baseline.totalRoyaltyAnchor * 1.45 * 1.1, 6);
    expect(lower.totalRoyaltyAnchor).toBeCloseTo(baseline.totalRoyaltyAnchor * 0.65, 6);
  });

  it("applies prospectCostMult in launchCorpProspect, launchGovernmentProspect, and pickNppProspect", async () => {
    expect(resolveProspectCostMult(undefined, undefined)).toBe(1);
    expect(
      resolveProspectCostMult({ prospectCostMult: 1.25 }, { prospectCostMult: 1.1 })
    ).toBeCloseTo(1.375, 9);
    expect(resolveProspectCostMult({ prospectCostMult: 0.7 }, { prospectCostMult: 0.7 })).toBe(0.6);

    const runCorpProspect = async (fedMult?: number, stateMult?: number) => {
      const f = createTransactionalMemoryDb();
      const corp = {
        _id: new ObjectId(),
        type: "extraction",
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 10_000_000,
      } as Corporation;
      f.memory.seed("corporations", [{ ...corp }]);
      f.memory.seed("corporateSectors", [
        {
          _id: new ObjectId(),
          corporationId: corp._id,
          stateId: "TX",
          countryId: "US",
          sectorType: "extraction",
        },
      ]);
      f.memory.seed("stateResourceCapacity", [
        { _id: "US:TX", countryId: "US", stateId: "TX", resources: { oil: 1000 } },
      ]);
      f.memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
      if (fedMult !== undefined) {
        f.memory.seed("federalBudget", [
          { _id: "US", countryId: "US", lawLevers: { prospectCostMult: fedMult } },
        ]);
      }
      if (stateMult !== undefined) {
        f.memory.seed("stateBudgets", [
          { _id: "TX", countryId: "US", lawLevers: { prospectCostMult: stateMult } },
        ]);
      }
      return launchCorpProspect(
        f.db,
        corp,
        { stateId: "TX", resource: "oil" },
        100,
        new Date("2027-01-01T00:00:00Z")
      );
    };

    const corpBase = await runCorpProspect();
    const corpNeutral = await runCorpProspect(1, 1);
    const corpCostly = await runCorpProspect(1.25, 1);
    const corpCheap = await runCorpProspect(0.75, 1);
    expect(corpBase.ok && corpNeutral.ok && corpCostly.ok && corpCheap.ok).toBe(true);
    if (corpBase.ok && corpNeutral.ok && corpCostly.ok && corpCheap.ok) {
      expect(corpNeutral.costs.costAnchor).toBe(corpBase.costs.costAnchor);
      expect(corpCostly.costs.costAnchor).toBeCloseTo(corpBase.costs.costAnchor * 1.25, 6);
      expect(corpCheap.costs.costAnchor).toBeCloseTo(corpBase.costs.costAnchor * 0.75, 6);
    }

    // Explicit prospectCostMult (used by nppProspecting on turn path) skips federalBudget/stateBudgets reads.
    const overrideDb = createTransactionalMemoryDb();
    const overrideCorp = {
      _id: new ObjectId(),
      type: "extraction",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 10_000_000,
    } as Corporation;
    overrideDb.memory.seed("corporations", [{ ...overrideCorp }]);
    overrideDb.memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: overrideCorp._id,
        stateId: "TX",
        countryId: "US",
        sectorType: "extraction",
      },
    ]);
    overrideDb.memory.seed("stateResourceCapacity", [
      { _id: "US:TX", countryId: "US", stateId: "TX", resources: { oil: 1000 } },
    ]);
    overrideDb.memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
    overrideDb.memory.seed("federalBudget", [
      { _id: "US", countryId: "US", lawLevers: { prospectCostMult: 1.5 } },
    ]);
    const overrideRes = await launchCorpProspect(
      overrideDb.db,
      overrideCorp,
      { stateId: "TX", resource: "oil", prospectCostMult: 0.8 },
      100,
      new Date("2027-01-01T00:00:00Z")
    );
    expect(overrideRes.ok).toBe(true);
    if (overrideRes.ok && corpBase.ok) {
      expect(overrideRes.costs.costAnchor).toBeCloseTo(corpBase.costs.costAnchor * 0.8, 6);
    }

    const runGovProspect = async (fedMult?: number) => {
      const f = createTransactionalMemoryDb();
      const actor = { characterId: new ObjectId(), userId: "admin", isAdmin: true };
      f.memory.seed("gameState", [
        { _id: "current", currentTurn: 100, currentYear: 2027, isProcessing: false },
      ]);
      f.memory.seed("stateResourceCapacity", [
        { _id: "US:TX", countryId: "US", stateId: "TX", resources: { oil: 1000 } },
      ]);
      f.memory.seed("federalBudget", [
        {
          _id: "US",
          countryId: "US",
          treasuryBalance: 5_000_000,
          ...(fedMult !== undefined ? { lawLevers: { prospectCostMult: fedMult } } : {}),
        },
      ]);
      f.memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
      return launchGovernmentProspect(
        f.db,
        { countryId: "US", stateId: "TX", resource: "oil", level: "national" },
        actor,
        100,
        new Date("2027-01-01T00:00:00Z")
      );
    };

    const govBase = await runGovProspect();
    const govNeutral = await runGovProspect(1);
    const govCostly = await runGovProspect(1.25);
    const govCheap = await runGovProspect(0.75);
    expect(govBase.ok && govNeutral.ok && govCostly.ok && govCheap.ok).toBe(true);
    if (govBase.ok && govNeutral.ok && govCostly.ok && govCheap.ok) {
      expect(govNeutral.costs.costAnchor).toBe(govBase.costs.costAnchor);
      expect(govCostly.costs.costAnchor).toBeCloseTo(govBase.costs.costAnchor * 1.25, 6);
      expect(govCheap.costs.costAnchor).toBeCloseTo(govBase.costs.costAnchor * 0.75, 6);
    }

    // Borderline cash: 25% of 2,000,000 is 500,000 (exact base survey cost).
    const baseNppArgs = {
      corpId: "c1",
      cashLocal: 2_000_000,
      fxRate: 1,
      currencyCode: "USD",
      sectors: [
        { sectorType: "extraction", stateId: "TX", countryId: "US", strategyId: "iron_mining" },
      ],
      priceRatioOf: (r: ExtractableResource) => (r === "iron" ? 2.0 : 1),
      priorSuccessCountOf: () => 0,
      hasDeposit: () => true,
    };
    expect(pickNppProspect(baseNppArgs)).not.toBeNull();
    expect(pickNppProspect({ ...baseNppArgs, prospectCostMultOf: () => 1 })).toEqual(
      pickNppProspect(baseNppArgs)
    );
    expect(pickNppProspect({ ...baseNppArgs, prospectCostMultOf: () => 1.25 })).toBeNull();
    expect(
      pickNppProspect({ ...baseNppArgs, cashLocal: 1_700_000, prospectCostMultOf: () => 1 })
    ).toBeNull();
    expect(
      pickNppProspect({ ...baseNppArgs, cashLocal: 1_700_000, prospectCostMultOf: () => 0.75 })
    ).not.toBeNull();
  });
});

describe("L76 criticalMineralRecoveryPp and scarcitySpikeBuffer", () => {
  it("increases rare earth recycling recovery and threads through sectorTechEffects", () => {
    expect(rareEarthRecoveryShare(0)).toBe(0);
    expect(rareEarthRecoveryShare(0, 0)).toBe(0);
    expect(rareEarthRecoveryShare(3, 0)).toBe(0.1);
    expect(rareEarthRecoveryShare(0, 16)).toBeCloseTo(0.16, 9);
    expect(rareEarthRecoveryShare(4, 16)).toBeCloseTo(0.36, 9);
    expect(rareEarthRecoveryShare(4, 30)).toBe(0.45);
    expect(
      resolveCriticalMineralRecoveryPp(
        { criticalMineralRecoveryPp: 16 },
        { criticalMineralRecoveryPp: 10 }
      )
    ).toBeCloseTo(22, 9);

    const adj = sectorTransitionAdjustment({
      operatingType: "technology",
      strategyId: "standard",
      currentYear: 2027,
      policy: NO_TRANSITION_POLICY,
      cleanShare: 1,
      vintageYear: 2025,
      lawRecoveryPp: 16,
    });
    expect(adj.rareEarthMult).toBeCloseTo(0.84, 9);

    const corp = { _id: new ObjectId(), type: "technology" } as Corporation;
    const sector = {
      _id: new ObjectId(),
      sectorType: "technology",
      strategyId: "standard",
      countryId: "US",
      stateId: "CA",
    } as CorporateSector;

    const neutralResolver = createSectorTechEffectsResolver({
      techTreesEnabled: false,
      currentYear: 2027,
      lookups: { lawLeversByCountry: new Map([["US", NEUTRAL_LAW_LEVERS]]) },
    });
    const activeResolver = createSectorTechEffectsResolver({
      techTreesEnabled: false,
      currentYear: 2027,
      lookups: {
        lawLeversByCountry: new Map([["US", levers({ criticalMineralRecoveryPp: 16 })]]),
      },
    });
    expect(neutralResolver(corp, sector).inputRateMult.rare_earth).toBeUndefined();
    expect(activeResolver(corp, sector).inputRateMult.rare_earth).toBeCloseTo(0.84, 9);
  });

  it("dampens upward scarcity spikes on strategic commodities only and stays identical at buffer 0", () => {
    expect(resolveScarcitySpikeBuffer(undefined)).toBe(0);
    expect(resolveScarcitySpikeBuffer({ scarcitySpikeBuffer: 0.2 })).toBeCloseTo(0.2, 9);
    expect(applyScarcitySpikeBuffer("oil", 2.0, 0)).toBe(2.0);
    expect(applyScarcitySpikeBuffer("oil", 2.0, 0.2)).toBeCloseTo(1.8, 9);
    expect(applyScarcitySpikeBuffer("rare_earth", 1.5, 0.2)).toBeCloseTo(1.4, 9);
    expect(applyScarcitySpikeBuffer("oil", 0.8, 0.2)).toBe(0.8);
    expect(applyScarcitySpikeBuffer("food", 2.0, 0.2)).toBe(2.0);

    const priorScarcity = (commodity: CommodityType): CommodityPrice => ({
      commodity,
      basePrice: 100,
      globalPrice: 150,
      globalSupply: 100,
      globalDemand: 300,
      scarcityMult: 2.0,
      scarcityMultByCountry: { US: 2.0 },
      statePrices: { TX: 150 },
      nationalPrices: { US: 150 },
      reachablePrices: { US: 150 },
      stateSupply: {},
      stateDemand: {},
      turn: 9,
      updatedAt: new Date("2027-01-01T00:00:00Z"),
    });

    const oilBase = priceCommodity(
      makePricingContext(
        "oil",
        { supply: 100, demand: 300 },
        {
          existingPriceMap: new Map([["oil", priorScarcity("oil")]]),
        }
      ),
      "oil",
      new Set()
    ).priceOp.updateOne.update.$set;
    const oilNeutral = priceCommodity(
      makePricingContext(
        "oil",
        { supply: 100, demand: 300 },
        {
          existingPriceMap: new Map([["oil", priorScarcity("oil")]]),
          lawLeversByCountry: new Map([["US", NEUTRAL_LAW_LEVERS]]),
        }
      ),
      "oil",
      new Set()
    ).priceOp.updateOne.update.$set;
    const oilBuffered = priceCommodity(
      makePricingContext(
        "oil",
        { supply: 100, demand: 300 },
        {
          existingPriceMap: new Map([["oil", priorScarcity("oil")]]),
          lawLeversByCountry: new Map([["US", levers({ scarcitySpikeBuffer: 0.2 })]]),
        }
      ),
      "oil",
      new Set()
    ).priceOp.updateOne.update.$set;

    expect(oilNeutral.globalPrice).toBe(oilBase.globalPrice);
    expect(oilNeutral.nationalPrices?.US).toBe(oilBase.nationalPrices?.US);
    expect(oilBuffered.globalPrice).toBeLessThan(oilBase.globalPrice);
    expect(oilBuffered.nationalPrices?.US).toBeLessThan(oilBase.nationalPrices!.US!);
    expect(oilBuffered.reachablePrices?.US).toBeLessThan(oilBase.reachablePrices!.US!);

    // Non-strategic commodity (food) is unaffected by scarcitySpikeBuffer.
    const foodBase = priceCommodity(
      makePricingContext(
        "food",
        { supply: 100, demand: 300 },
        {
          existingPriceMap: new Map([["food", priorScarcity("food")]]),
        }
      ),
      "food",
      new Set()
    ).priceOp.updateOne.update.$set;
    const foodWithBuffer = priceCommodity(
      makePricingContext(
        "food",
        { supply: 100, demand: 300 },
        {
          existingPriceMap: new Map([["food", priorScarcity("food")]]),
          lawLeversByCountry: new Map([["US", levers({ scarcitySpikeBuffer: 0.2 })]]),
        }
      ),
      "food",
      new Set()
    ).priceOp.updateOne.update.$set;
    expect(foodWithBuffer.globalPrice).toBe(foodBase.globalPrice);
    expect(foodWithBuffer.nationalPrices?.US).toBe(foodBase.nationalPrices?.US);
  });
});

describe("L78 rawExportFrictionMult", () => {
  it("scales cross-border raw extractive origin freight on both stances and leaves neutral and finished goods unchanged", async () => {
    const highLevers = new Map([["CA", levers({ rawExportFrictionMult: 1.3 })]]);
    const lowLevers = new Map([["CA", levers({ rawExportFrictionMult: 0.82 })]]);
    const neutralLevers = new Map([["CA", NEUTRAL_LAW_LEVERS]]);

    expect(crossBorderCommodityFreightCost(neutralLevers, "iron", "CA", "US")).toBe(1);
    expect(crossBorderCommodityFreightCost(highLevers, "iron", "CA", "US")).toBeCloseTo(1.3, 9);
    expect(crossBorderCommodityFreightCost(lowLevers, "iron", "CA", "US")).toBeCloseTo(0.82, 9);
    expect(crossBorderCommodityFreightCost(highLevers, "iron", "CA", "CA")).toBe(1);
    expect(crossBorderCommodityFreightCost(highLevers, "steel", "CA", "US")).toBe(1);

    const runSourcing = async (
      commodity: CommodityType,
      lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>
    ) => {
      const db = createMockDb();
      const zero = () => ({ supply: 0, demand: 0 });
      const byCountry: CountryLedger = new Map([
        [
          "CA",
          new Map(
            COMMODITY_TYPES.map((c) => [c, c === commodity ? { supply: 500, demand: 100 } : zero()])
          ),
        ],
        [
          "US",
          new Map(
            COMMODITY_TYPES.map((c) => [c, c === commodity ? { supply: 0, demand: 200 } : zero()])
          ),
        ],
      ]);
      const byState: StateLedger = new Map([
        [
          "ON",
          new Map(
            COMMODITY_TYPES.map((c) => [c, c === commodity ? { supply: 500, demand: 100 } : zero()])
          ),
        ],
        [
          "NY",
          new Map(
            COMMODITY_TYPES.map((c) => [c, c === commodity ? { supply: 0, demand: 200 } : zero()])
          ),
        ],
      ]);
      const global: GlobalLedger = new Map(
        COMMODITY_TYPES.map((c) => [c, c === commodity ? { supply: 500, demand: 300 } : zero()])
      );
      const out = await runFreightSettlementPhase(
        db as unknown as Db,
        {
          electricityNetworkRead: Promise.resolve({ status: "fulfilled", value: undefined }),
          lawLeversByCountry,
          config: null,
          marketSystemMode: "ledger",
          allStates: [
            { _id: "ON", countryId: "CA" },
            { _id: "NY", countryId: "US" },
          ],
          stateToCountry: new Map([
            ["ON", "CA"],
            ["NY", "US"],
          ]),
          roadConditionByState: new Map([
            ["ON", 60],
            ["NY", 60],
          ]),
          existingPriceMap: new Map(),
          ledgerBasePrices: BASE_PRICES,
          ledgerEraUnitScale: 1,
          tariffDocs: [],
          ftaPairs: new Set(),
          affinityFor: () => 1,
        },
        10,
        new Date("2027-01-01T00:00:00Z"),
        global,
        byState,
        byCountry
      );
      return out.freightSettlement!.sourcing.flows.find(
        (f) => f.commodity === commodity && f.originType === "country"
      );
    };

    const ironBase = await runSourcing("iron");
    const ironNeutral = await runSourcing("iron", neutralLevers);
    const ironHigh = await runSourcing("iron", highLevers);
    const ironLow = await runSourcing("iron", lowLevers);
    expect(ironBase).toBeDefined();
    expect(ironNeutral!.shippingPerUnit).toBe(ironBase!.shippingPerUnit);
    expect(ironHigh!.shippingPerUnit).toBeGreaterThan(ironBase!.shippingPerUnit);
    expect(ironLow!.shippingPerUnit).toBeLessThan(ironBase!.shippingPerUnit);

    // Non-extractive good (steel) is unaffected by rawExportFrictionMult.
    const steelBase = await runSourcing("steel");
    const steelHigh = await runSourcing("steel", highLevers);
    expect(steelHigh!.shippingPerUnit).toBe(steelBase!.shippingPerUnit);

    // Direct settleFreightNetwork neutral parity check.
    const emptySettlement = settleFreightNetwork({
      states: [{ stateId: "NY", countryId: "US" }],
      byState: new Map([["NY", new Map()]]),
      byCountry: new Map([["US", new Map()]]),
      statePricesFor: () => undefined,
      nationalPricesFor: () => undefined,
      basePriceFor: () => 100,
      freightPrice: 100,
      hops: () => null,
      tariffRatePct: () => 0,
      isBlocked: () => false,
    });
    expect(emptySettlement.sourcing.flows).toHaveLength(0);
  });
});

describe("Sector-specific margin levers (L74, L77, L86, L88, L90) and climate yield buffer", () => {
  it("resolves sector margins with federal + 0.6x state blending and exact strategy targeting", () => {
    expect(resolveSectorLawMarginPp("agriculture", "standard", NEUTRAL_LAW_LEVERS).totalPp).toBe(0);
    expect(
      resolveSectorLawMarginPp(
        "agriculture",
        "standard",
        { agricultureMarginPp: 3 },
        { agricultureMarginPp: 1 }
      )
    ).toEqual({ agriculturePp: 3.6, mediaPp: 0, defensePp: 0, pharmaPp: 0, totalPp: 3.6 });
    expect(
      resolveSectorLawMarginPp("media", "standard", { mediaMarginPp: -1.5 }).mediaPp
    ).toBeCloseTo(-1.5, 9);
    expect(
      resolveSectorLawMarginPp("defense", "standard", { defenseExportMarginPp: 2.0 }).defensePp
    ).toBeCloseTo(2.0, 9);
    expect(
      resolveSectorLawMarginPp("chemical_industries", "pharmaceuticals", {
        pharmaMarginPp: -3.5,
      }).pharmaPp
    ).toBeCloseTo(-3.5, 9);
    expect(
      resolveSectorLawMarginPp("chemical_industries", "plastics", { pharmaMarginPp: -3.5 }).pharmaPp
    ).toBe(0);
    expect(
      resolveSectorLawMarginPp("healthcare", "biotech", { pharmaMarginPp: 3.0 }).pharmaPp
    ).toBeCloseTo(3.0, 9);
    expect(
      resolveSectorLawMarginPp("healthcare", "standard", { pharmaMarginPp: 3.0 }).pharmaPp
    ).toBeCloseTo(1.5, 9);
    expect(resolveSoeLawEfficiencyPp({ soeEfficiencyPp: 4 }, { soeEfficiencyPp: -1 })).toBeCloseTo(
      3.4,
      9
    );
  });

  it("wires sector margins and SOE efficiency into marginStack with full revenue-effect reconciliation", () => {
    const neutralAg = accumulateMarginModifiers(makeMarginInput({ sectorType: "agriculture" }));
    const supportedAg = accumulateMarginModifiers(
      makeMarginInput({
        sectorType: "agriculture",
        lawLeversByCountry: new Map([["US", levers({ agricultureMarginPp: 3.0 })]]),
      })
    );
    const deregAg = accumulateMarginModifiers(
      makeMarginInput({
        sectorType: "agriculture",
        lawLeversByCountry: new Map([["US", levers({ agricultureMarginPp: -1.6 })]]),
      })
    );
    expect(neutralAg.sectorPolicyMarginMod).toBe(0);
    expect(neutralAg.revenueEffectLegs.agriculturePolicy).toBeUndefined();
    expect(supportedAg.totalMarginMod - neutralAg.totalMarginMod).toBeCloseTo(3.0, 6);
    expect(deregAg.totalMarginMod - neutralAg.totalMarginMod).toBeCloseTo(-1.6, 6);
    expect(supportedAg.revenueEffectLegs.agriculturePolicy).toBeCloseTo(3.0, 6);

    const media = fundedInlineMargins(
      makeMarginInput({
        sectorType: "media",
        lawLeversByCountry: new Map([["US", levers({ mediaMarginPp: 2.0 })]]),
      })
    );
    expect(media.revenueEffectLegs.mediaPolicy).toBeCloseTo(2.0, 6);

    const defense = fundedInlineMargins(
      makeMarginInput({
        sectorType: "defense",
        lawLeversByCountry: new Map([["US", levers({ defenseExportMarginPp: -1.5 })]]),
      })
    );
    expect(defense.revenueEffectLegs.defenseExportPolicy).toBeCloseTo(-1.5, 6);

    const pharma = fundedInlineMargins(
      makeMarginInput({
        sectorType: "chemical_industries",
        strategyId: "pharmaceuticals",
        lawLeversByCountry: new Map([["US", levers({ pharmaMarginPp: 3.0 })]]),
      })
    );
    expect(pharma.revenueEffectLegs.pharmaPolicy).toBeCloseTo(3.0, 6);

    // SOE governance efficiency (L74) applies to SOEs only, never private companies.
    const privateWithSoeLever = accumulateMarginModifiers(
      makeMarginInput({
        sectorType: "energy",
        stateOwned: false,
        isFunded: false,
        lawLeversByCountry: new Map([["US", levers({ soeEfficiencyPp: 4.0 })]]),
      })
    );
    expect(privateWithSoeLever.soeLawEfficiencyMod).toBe(0);
    expect(privateWithSoeLever.revenueEffectLegs.soeGovernancePolicy).toBeUndefined();

    const soeNeutral = accumulateMarginModifiers(
      makeMarginInput({ sectorType: "energy", stateOwned: true, isFunded: false })
    );
    const soeCommercial = accumulateMarginModifiers(
      makeMarginInput({
        sectorType: "energy",
        stateOwned: true,
        isFunded: false,
        lawLeversByCountry: new Map([["US", levers({ soeEfficiencyPp: 4.0 })]]),
      })
    );
    const soePatronage = accumulateMarginModifiers(
      makeMarginInput({
        sectorType: "energy",
        stateOwned: true,
        isFunded: false,
        lawLeversByCountry: new Map([["US", levers({ soeEfficiencyPp: -3.0 })]]),
      })
    );
    expect(
      soeCommercial.nationalizedMarginPenalty - soeNeutral.nationalizedMarginPenalty
    ).toBeCloseTo(4.0, 6);
    expect(
      soePatronage.nationalizedMarginPenalty - soeNeutral.nationalizedMarginPenalty
    ).toBeCloseTo(-3.0, 6);
    expect(soeCommercial.revenueEffectLegs.soeGovernancePolicy).toBeCloseTo(4.0, 6);

    // Reconciliation check: visible revenue-effect lines sum to totalPp and totalAmount.
    const reconciled = computeRevenueEffects({
      soldRevenue: 200_000,
      legs: soeCommercial.revenueEffectLegs,
    });
    expect(reconciled.lines.some((l) => l.key === "soeGovernancePolicy")).toBe(true);
    expect(reconciled.lines.reduce((sum, l) => sum + l.pp, 0)).toBeCloseTo(reconciled.totalPp, 6);
    expect(reconciled.lines.reduce((sum, l) => sum + l.amount, 0)).toBeCloseTo(
      reconciled.totalAmount,
      6
    );
  });

  it("buffers up to 25% of climate farm yield loss when farmSupportMarginPp is positive", () => {
    const dry = climateExposureFromTags(["arid"]);
    const baseLoss = agricultureYieldLoss(0.6, dry);
    expect(agricultureYieldLoss(0.6, dry, null, 0)).toBe(baseLoss);
    expect(agricultureYieldLoss(0.6, dry, null, -1.6)).toBe(baseLoss);
    expect(agricultureYieldLoss(0.6, dry, null, 1.5)).toBeCloseTo(baseLoss * (1 - 0.125), 9);
    expect(agricultureYieldLoss(0.6, dry, null, 3.0)).toBeCloseTo(baseLoss * 0.75, 9);
    expect(agricultureYieldLoss(0.6, dry, null, 4.0)).toBeCloseTo(baseLoss * 0.75, 9);

    const baseEntries = climateEffectEntries(0.6, dry, 0);
    const bufferedEntries = climateEffectEntries(0.6, dry, 3.0);
    const baseAg = baseEntries.find(
      (e) => e.sectorType === "agriculture" && e.strategyId === null
    )!;
    const bufAg = bufferedEntries.find(
      (e) => e.sectorType === "agriculture" && e.strategyId === null
    )!;
    expect(bufAg.value).toBeCloseTo(baseAg.value * 0.75, 9);
  });
});

describe("L79-L81 Workplaces: payroll, productivity, and fertility", () => {
  it("resolves workweek, family-leave payroll, and sector-weighted gig payroll multipliers", () => {
    expect(resolveWorkweekLevers(NEUTRAL_LAW_LEVERS)).toEqual({
      laborCostMult: 1,
      productivityMult: 1,
    });
    expect(
      resolveWorkweekLevers(
        { workweekLaborCostMult: 1.08, workweekProductivityMult: 1.04 },
        { workweekLaborCostMult: 1.04, workweekProductivityMult: 1.02 }
      )
    ).toEqual({
      laborCostMult: expect.closeTo(1.08 * (1 + 0.04 * 0.6), 9),
      productivityMult: expect.closeTo(1.04 * (1 + 0.02 * 0.6), 9),
    });

    expect(resolvePayrollLeaveCostMult(NEUTRAL_LAW_LEVERS)).toBe(1);
    expect(resolvePayrollLeaveCostMult({ payrollLeaveCostPp: 2.2 })).toBeCloseTo(1.022, 9);
    expect(resolvePayrollLeaveCostMult({ payrollLeaveCostPp: -0.8 })).toBeCloseTo(0.992, 9);

    expect(resolveGigPayrollMult("logistics", { gigPayrollCostMult: 1.06 })).toBeCloseTo(1.06, 9);
    expect(resolveGigPayrollMult("retail", { gigPayrollCostMult: 0.94 })).toBeCloseTo(0.94, 9);
    expect(resolveGigPayrollMult("construction", { gigPayrollCostMult: 1.06 })).toBeCloseTo(
      1.06,
      9
    );
    expect(resolveGigPayrollMult("extraction", { gigPayrollCostMult: 1.06 })).toBeCloseTo(
      1 + 0.06 * 0.7,
      9
    );
    expect(resolveGigPayrollMult("manufacturing", { gigPayrollCostMult: 0.94 })).toBeCloseTo(
      1 - 0.06 * 0.7,
      9
    );
    expect(resolveGigPayrollMult("technology", { gigPayrollCostMult: 1.06 })).toBe(1);
  });

  it("shifts resolveSectorPayroll and resolveSectorLabourProductionEffects on both stances and stays byte-identical at neutral", () => {
    const logisticsSector = {
      _id: new ObjectId(),
      sectorType: "logistics",
      stateId: "TX",
      wageLevel: 1,
      strikeStartedAtTurn: null,
    } as unknown as CorporateSector;

    const runPayroll = (countryLevers?: Partial<LawLevers>, stateLevers?: Partial<LawLevers>) =>
      resolveSectorPayroll({
        labour: {
          wagesEnabled: true,
          unionsEnabled: false,
          lawLeversByCountry: countryLevers ? new Map([["US", countryLevers]]) : undefined,
          lawLeversByState: stateLevers ? new Map([["TX", stateLevers]]) : undefined,
        },
        sector: logisticsSector,
        sectorCountryId: "US",
        currentTurn: 10,
        hourlyRevenue: 100_000,
        grossMaintenance: 80_000,
        computedWorkers: 100,
        techLaborCostMultiplier: 1,
        wageIndexByState: new Map(),
        automationIndexByState: new Map(),
      });

    const basePay = runPayroll();
    const neutralPay = runPayroll(NEUTRAL_LAW_LEVERS, NEUTRAL_LAW_LEVERS);
    const higherPay = runPayroll({
      workweekLaborCostMult: 1.08,
      payrollLeaveCostPp: 2.2,
      gigPayrollCostMult: 1.06,
    });
    const lowerPay = runPayroll({
      workweekLaborCostMult: 0.94,
      payrollLeaveCostPp: -0.8,
      gigPayrollCostMult: 0.94,
    });

    expect(neutralPay.sectorLaborCost).toBe(basePay.sectorLaborCost);
    expect(neutralPay.maintenance).toBe(basePay.maintenance);
    expect(higherPay.sectorLaborCost).toBeCloseTo(basePay.sectorLaborCost * 1.08 * 1.022 * 1.06, 6);
    expect(lowerPay.sectorLaborCost).toBeCloseTo(basePay.sectorLaborCost * 0.94 * 0.992 * 0.94, 6);

    const baseProd = resolveSectorLabourProductionEffects(
      { wagesEnabled: true, unionsEnabled: true },
      logisticsSector,
      undefined,
      undefined,
      "US"
    );
    const neutralProd = resolveSectorLabourProductionEffects(
      {
        wagesEnabled: true,
        unionsEnabled: true,
        lawLeversByCountry: new Map([["US", NEUTRAL_LAW_LEVERS]]),
      },
      logisticsSector,
      undefined,
      undefined,
      "US"
    );
    const highProd = resolveSectorLabourProductionEffects(
      {
        wagesEnabled: true,
        unionsEnabled: true,
        lawLeversByCountry: new Map([["US", levers({ workweekProductivityMult: 1.04 })]]),
      },
      logisticsSector,
      undefined,
      undefined,
      "US"
    );
    const lowProd = resolveSectorLabourProductionEffects(
      {
        wagesEnabled: true,
        unionsEnabled: true,
        lawLeversByCountry: new Map([["US", levers({ workweekProductivityMult: 0.97 })]]),
      },
      logisticsSector,
      undefined,
      undefined,
      "US"
    );

    expect(neutralProd).toEqual(baseProd);
    expect(highProd.outputFactor).toBeCloseTo(1.04, 9);
    expect(lowProd.outputFactor).toBeCloseTo(0.97, 9);
  });

  describe("familyLeaveFertilityBoost in runDemographicFlows and fertilityPolicyIndex", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("shifts fertilityPolicyIndex and real cohort births on both stances while staying byte-identical at neutral", async () => {
      expect(resolveFamilyLeaveFertilityBoost(NEUTRAL_LAW_LEVERS)).toBe(0);
      expect(
        resolveFamilyLeaveFertilityBoost(
          { familyLeaveFertilityBoost: 0.16 },
          { familyLeaveFertilityBoost: 0.1 }
        )
      ).toBeCloseTo(0.22, 9);
      expect(
        resolveFamilyLeaveFertilityBoost(
          { familyLeaveFertilityBoost: 0.25 },
          { familyLeaveFertilityBoost: 0.2 }
        )
      ).toBe(0.25);

      const basePolicyIdx = fertilityPolicyIndex(50, 50, 0);
      expect(fertilityPolicyIndex(50, 50, 0, 2.06, undefined, 0)).toBe(basePolicyIdx);
      expect(fertilityPolicyIndex(50, 50, 0, 2.06, undefined, 0.16)).toBeGreaterThan(basePolicyIdx);
      expect(fertilityPolicyIndex(50, 50, 0, 2.06, undefined, -0.06)).toBeLessThan(basePolicyIdx);

      const { freezeAndApplyDemographicFlowPlan } = await import("@/lib/demographics/flowJournal");
      const { runDemographicFlows } = await import("@/lib/demographics/phase");

      const runDemo = async (boost?: number) => {
        const db: MockDb = createMockDb();
        const ages = {
          male: Array.from({ length: 101 }, (_, a) => (a >= 20 && a < 60 ? 12_500 : 0)),
          female: Array.from({ length: 101 }, (_, a) => (a >= 20 && a < 60 ? 12_500 : 0)),
        };
        db.collection("regionDemographics").find = vi.fn().mockReturnValue({
          toArray: vi.fn().mockResolvedValue([{ _id: "CA", countryId: "US", ages }]),
        });
        db.collection("states").find = vi.fn().mockReturnValue({
          toArray: vi
            .fn()
            .mockResolvedValue([{ _id: "CA", countryId: "US", population: 1_000_000 }]),
        });
        db.collection("stateMetrics");
        db.collectionMocks.macroMetrics = db.collectionMocks.stateMetrics!;
        db.collectionMocks.stateMetrics!.find = vi.fn().mockReturnValue({
          project: vi.fn().mockReturnValue({
            toArray: vi.fn().mockResolvedValue([
              {
                _id: "CA",
                population: { birthRate: { value: 50 }, migrationRate: { value: 0 } },
                healthcare: { lifeExpectancy: { value: 78 }, preventableMortality: { value: 120 } },
              },
            ]),
          }),
        });

        await runDemographicFlows(
          db as unknown as Db,
          1,
          "expanded-law-levers-epoch",
          { metrics: false },
          1,
          "all",
          boost !== undefined
            ? {
                lawLeversByCountry: new Map([["US", levers({ familyLeaveFertilityBoost: boost })]]),
                lawLeversByState: new Map(),
              }
            : { lawLeversByCountry: new Map(), lawLeversByState: new Map() }
        );
        const call = vi
          .mocked(freezeAndApplyDemographicFlowPlan)
          .mock.calls.findLast(([target]) => target === (db as unknown as Db));
        const region = call![1].regions[0]!;
        return {
          newborns: region.agesAfter.male[0]! + region.agesAfter.female[0]!,
          populationGrowth: region.metricsAfter.populationGrowth,
        };
      };

      const base = await runDemo();
      const neutral = await runDemo(0);
      const boosted = await runDemo(0.16);
      const reduced = await runDemo(-0.06);

      expect(neutral.newborns).toBe(base.newborns);
      expect(neutral.populationGrowth).toBe(base.populationGrowth);
      expect(boosted.newborns).toBeGreaterThan(base.newborns);
      expect(reduced.newborns).toBeLessThan(base.newborns);
    });
  });
});

describe("L82 automationRetentionPp and automationAbsorptionMult", () => {
  it("increases automated crew retention up to MAX_CREW_RETENTION and stays identical at neutral", () => {
    expect(automationCrewRetention(NO_AUTOMATION_POLICY, 0)).toBe(0);
    expect(automationCrewRetention(NO_AUTOMATION_POLICY, 20)).toBeCloseTo(0.2, 9);
    expect(automationCrewRetention({ ...NO_AUTOMATION_POLICY, automationTax: 4 }, 25)).toBe(
      MAX_CREW_RETENTION
    );

    expect(
      resolveAutomationRetentionPp({ automationRetentionPp: 20 }, { automationRetentionPp: 10 })
    ).toBeCloseTo(26, 9);

    const resolver = createSectorAutomationResolver(
      undefined,
      new Map([["US", levers({ automationRetentionPp: 20 })]]),
      new Map([["TX", levers({ automationRetentionPp: 5 })]])
    );
    expect(resolver("US", "TX").crewRetention).toBeCloseTo(0.23, 9);

    const factorNeutral = producerAutomationLabourFactor(
      0.5,
      undefined,
      { lawLeversByCountry: new Map([["US", NEUTRAL_LAW_LEVERS]]) },
      "US",
      "TX"
    );
    const factorRetained = producerAutomationLabourFactor(
      0.5,
      undefined,
      { lawLeversByCountry: new Map([["US", levers({ automationRetentionPp: 20 })]]) },
      "US",
      "TX"
    );
    expect(factorNeutral).toBe(0.5);
    expect(factorRetained).toBeCloseTo(0.6, 9);
  });

  it("scales displaced-worker absorption half-life and absorbed jobs on both stances while staying byte-identical at neutral", () => {
    expect(resolveAutomationAbsorptionMult(NEUTRAL_LAW_LEVERS)).toBe(1);
    expect(
      resolveAutomationAbsorptionMult(
        { automationAbsorptionMult: 1.3 },
        { automationAbsorptionMult: 1.1 }
      )
    ).toBeCloseTo(1.3 * 1.06, 9);

    const baseHalfLife = absorptionHalfLifeYears({ wageInsuranceSupport: 0 });
    expect(absorptionHalfLifeYears({ wageInsuranceSupport: 0 }, 1)).toBe(baseHalfLife);
    expect(absorptionHalfLifeYears({ wageInsuranceSupport: 0, absorptionMult: 1 })).toBe(
      baseHalfLife
    );
    const fastHalfLife = absorptionHalfLifeYears({ wageInsuranceSupport: 0 }, 1.3);
    const slowHalfLife = absorptionHalfLifeYears({ wageInsuranceSupport: 0 }, 0.82);
    expect(fastHalfLife).toBeCloseTo(baseHalfLife / 1.3, 9);
    expect(slowHalfLife).toBeCloseTo(baseHalfLife / 0.82, 9);

    const absorbedBase = advanceAutomationAbsorption({
      displaced: 1000,
      previousAbsorbed: 0,
      turnsPerYear: 48,
      halfLifeYears: baseHalfLife,
    });
    const absorbedFast = advanceAutomationAbsorption({
      displaced: 1000,
      previousAbsorbed: 0,
      turnsPerYear: 48,
      halfLifeYears: fastHalfLife,
    });
    const absorbedSlow = advanceAutomationAbsorption({
      displaced: 1000,
      previousAbsorbed: 0,
      turnsPerYear: 48,
      halfLifeYears: slowHalfLife,
    });
    expect(absorbedFast).toBeGreaterThan(absorbedBase);
    expect(absorbedSlow).toBeLessThan(absorbedBase);

    const regionBase = advanceRegionSocietyPressures({
      turn: 10,
      turnsPerYear: 48,
      countryId: "US",
      adults: 1_000_000,
      automationDisplaced: 5_000,
      educationSpendingResponse: 50,
      laws: NO_SOCIETY_LAWS,
      automation: NO_AUTOMATION_POLICY,
    });
    const regionNeutral = advanceRegionSocietyPressures({
      turn: 10,
      turnsPerYear: 48,
      countryId: "US",
      adults: 1_000_000,
      automationDisplaced: 5_000,
      educationSpendingResponse: 50,
      laws: NO_SOCIETY_LAWS,
      automation: NO_AUTOMATION_POLICY,
      automationAbsorptionMult: 1,
    });
    const regionFast = advanceRegionSocietyPressures({
      turn: 10,
      turnsPerYear: 48,
      countryId: "US",
      adults: 1_000_000,
      automationDisplaced: 5_000,
      educationSpendingResponse: 50,
      laws: NO_SOCIETY_LAWS,
      automation: NO_AUTOMATION_POLICY,
      automationAbsorptionMult: 1.3,
    });
    const regionSlow = advanceRegionSocietyPressures({
      turn: 10,
      turnsPerYear: 48,
      countryId: "US",
      adults: 1_000_000,
      automationDisplaced: 5_000,
      educationSpendingResponse: 50,
      laws: NO_SOCIETY_LAWS,
      automation: NO_AUTOMATION_POLICY,
      automationAbsorptionMult: 0.82,
    });

    expect(regionNeutral.absorbedJobs).toBe(regionBase.absorbedJobs);
    expect(regionFast.absorbedJobs).toBeGreaterThan(regionBase.absorbedJobs);
    expect(regionSlow.absorbedJobs).toBeLessThan(regionBase.absorbedJobs);
  });
});
