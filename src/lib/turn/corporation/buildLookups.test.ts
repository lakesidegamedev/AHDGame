import { buildOpeningMetricSnapshots1991 } from "@/lib/resetMetrics/seedOpening1991";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { evaluateResetApprovalModifiers } from "@/lib/resetMetrics/rules/approval";
import { computeRegionalConditionMargin } from "@/lib/states/conditions/marginEffects";
/**
 * Unit tests for buildCorporationLookups : focuses on bond holdings classification.
 * Sovereign bonds held by a corp must contribute to bondsHeldByCorpId so they
 * flow into the share-price portfolio anchor (the API already counts them as
 * portfolio assets : the share-price formula must too).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Bond, Corporation } from "@/lib/db/types";
import { buildCorporationLookups, getCachedLookupStates } from "./buildLookups";
import { startExtractionIndependentReads } from "./buildLookupsExtraction";
import { PROSPECT_FINDER_RIGHTS_GRANTOR } from "@/lib/constants/prospecting";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("buildCorporationLookups : bond holdings", () => {
  let db: MockDb;
  const holderCorp: Corporation = {
    _id: new ObjectId(),
    name: "Holder",
    countryId: "US",
    headquartersState: "CA",
    liquidCapital: 1_000_000,
    liquidCurrencyCode: "USD",
    sharePrice: 1,
    totalShares: 1_000_000,
    publicFloat: 0,
    shareholders: [],
    type: "manufacturing",
    marketingBudget: 0,
    marketingStrength: 0,
    logisticsBudget: 0,
    logisticsStrength: 0,
    ceoSalary: 0,
    ceoId: null,
    sequentialId: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Corporation;

  const issuerCorp: Corporation = {
    ...holderCorp,
    _id: new ObjectId(),
    name: "CorpIssuer",
    sequentialId: 2,
  };

  const corporateBond: Bond = {
    _id: new ObjectId(),
    issuerType: "corporation",
    corporationId: issuerCorp._id,
    faceValue: 1000,
    couponRate: 5,
    maturityTurns: 96,
    issuedAtTurn: 100,
    maturityTurn: 196,
    marketPrice: 1.0,
    totalIssued: 50_000_000,
    publicFloat: 0,
    holders: [{ corporationId: holderCorp._id, units: 50_000 }],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const sovereignBond: Bond = {
    _id: new ObjectId(),
    issuerType: "sovereign",
    countryId: "US",
    corporationId: new ObjectId("700000000000000000000011"),
    faceValue: 1000,
    couponRate: 4,
    maturityTurns: 240,
    issuedAtTurn: 100,
    maturityTurn: 340,
    marketPrice: 1.0,
    totalIssued: 100_000_000,
    publicFloat: 0,
    holders: [{ corporationId: holderCorp._id, units: 30_000 }],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    // Pre-create every collection that buildCorporationLookups reads : defaults
    // to empty cursors except bonds + corporations which we override below.
    for (const name of [
      "corporations",
      "corporateSectors",
      "manufacturingProductProjectsV2",
      "stateMetrics",
      "commodityPrices",
      "centralBanks",
      "bonds",
      "federalBudget",
      "stateBudgets",
      "tariffs",
      "subsidies",
      "states",
      "exchangeRates",
    ]) {
      db.collection(name);
    }
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([holderCorp, issuerCorp]));
    db.collectionMocks.bonds.find.mockReturnValue(makeCursor([corporateBond, sovereignBond]));

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("batches v2 condition boards and tolerates the active refresh window on retry", async () => {
    const boards = buildOpeningMetricSnapshots1991("lookup-test", 1).map((board) => ({
      ...board,
      asOfTurn: 2,
      lastRefreshFromTurn: 1,
    }));
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "1991-default",
      currentTurn: 1,
      currentYear: 1991,
      startingYear: 1991,
      isProcessing: true,
      processingKind: "turn",
      processingTargetTurn: 2,
      metricsSystemVersion: "v2",
      resetWorldId: "lookup-test",
      resetVersionSeeds: {
        metrics: {
          worldId: "lookup-test",
          revision: RESET_V2_SEED_REVISION.metrics,
          sourceTurn: 1,
          completedAt: "verified",
          verificationHash: "verified",
          countries: ["US", "UK", "JP", "IE"],
        },
      },
    });
    db.collection("macroMetrics").find.mockReturnValue(
      makeCursor([{ _id: "SCO", countryId: "UK", economic: {} }])
    );
    db.collection("resetMetricSnapshots").find.mockReturnValue(makeCursor(boards));
    const result = await buildCorporationLookups(db as unknown as Db);
    const observations = {
      ...boards.find((board) => board._id === "UK:SCO")!.observations,
      ...boards.find((board) => board._id === "UK:national")!.observations,
    };
    expect(result.regionalConditionMarginByState!.get("SCO")).toBe(
      computeRegionalConditionMargin(
        evaluateResetApprovalModifiers(observations, {
          countryId: "UK",
          preset: "1991-default",
          year: 1991,
        })
      )
    );
    expect(db.collectionMocks.resetMetricSnapshots!.find).toHaveBeenCalledOnce();
    const projection = db.collectionMocks.resetMetricSnapshots!.find.mock.calls[0][1].projection;
    expect(projection).not.toHaveProperty("openingValues");
    expect(projection).not.toHaveProperty("gameplayReferences");
  });

  it("loads the working-age population with the shared state projection", async () => {
    const state = {
      _id: "CA",
      countryId: "US",
      gdp: 842_000,
      population: 1200,
      workingAgePopulation: 760,
    };
    const states = db.collectionMocks.states.find;
    states.mockReturnValue(makeCursor([state]));

    const result = await buildCorporationLookups(db as unknown as Db);

    expect(getCachedLookupStates(result)).toEqual([state]);
    expect(states).toHaveBeenCalledOnce();
    expect(states).toHaveBeenCalledWith(
      {},
      { projection: expect.objectContaining({ workingAgePopulation: 1 }) }
    );
  });

  it("projects grantedBy on active extraction contracts for the corporation turn", async () => {
    db.collection("extractionContracts");
    const extractionContracts = db.collectionMocks.extractionContracts!;
    const contract = {
      _id: new ObjectId(),
      stateId: "MI",
      corporationId: holderCorp._id,
      resource: "iron",
      share: 0.5,
      grantedBy: PROSPECT_FINDER_RIGHTS_GRANTOR,
    };
    extractionContracts.find.mockReturnValue(makeCursor([contract]));
    const reads = startExtractionIndependentReads(
      db as unknown as Db,
      null,
      undefined,
      0,
      false,
      Promise.resolve([{ _id: "MI", countryId: "US" }])
    );
    const contracts = await reads.activeContracts;
    expect(extractionContracts.find).toHaveBeenCalledWith(
      expect.objectContaining({ status: { $nin: ["offered", "declined"] } }),
      expect.objectContaining({
        projection: expect.objectContaining({ grantedBy: 1, share: 1 }),
      })
    );
    expect(contracts).toEqual([contract]);
  });

  it("builds an era clearing book for activated successor countries", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "1953-default",
      currentYear: 1953,
      startingYear: 1953,
    });
    const registry = db.collection("countryGameStates").find;
    registry.mockReturnValue(
      makeCursor([
        { _id: "SCO", status: "active" },
        { _id: "WAL", status: "active" },
      ])
    );
    const result = await buildCorporationLookups(db as unknown as Db);
    const curtainConfig = db.collectionMocks.gameConfig.findOne;
    const curtainCall = curtainConfig.mock.calls.findIndex(
      ([, options]) => options?.projection?.commandEconomyEnabled === 1
    );
    expect(curtainCall).toBeGreaterThanOrEqual(0);
    expect(registry.mock.invocationCallOrder[0]).toBeLessThan(
      curtainConfig.mock.invocationCallOrder[curtainCall]
    );
    expect(result.countryClearingBooks?.has("SCO")).toBe(true);
    expect(result.countryClearingBooks?.has("WAL")).toBe(true);
  });

  it("builds trade routes on a modern world once a block embargo is in force", async () => {
    db.collection("tradeEmbargoes").find.mockReturnValue(
      makeCursor([
        {
          sourceCountry: "US",
          targetCountry: "JP",
          commodity: "iron",
          direction: "export",
          mode: "block",
        },
      ])
    );
    const result = await buildCorporationLookups(db as unknown as Db);
    expect(result.countryClearingBooks).toBeNull();
    expect(result.tradeRoutes).not.toBeNull();
    expect(result.tradeRoutes!.affinityFor("iron" as never, "US" as never, "JP" as never)).toBe(0);
    expect(
      result.tradeRoutes!.affinityFor("iron" as never, "JP" as never, "US" as never)
    ).toBeGreaterThan(0);
  });

  it("builds no trade routes on a modern world whose only embargo is a cap", async () => {
    db.collection("tradeEmbargoes").find.mockReturnValue(
      makeCursor([
        {
          sourceCountry: "US",
          targetCountry: "JP",
          commodity: "iron",
          direction: "export",
          mode: "cap",
          cap: 100,
        },
      ])
    );
    const result = await buildCorporationLookups(db as unknown as Db);
    expect(result.tradeRoutes).toBeNull();
  });

  it("uses allocated tightness alone with the staffing slack stage on", async () => {
    const labourEmployment = {
      version: 1,
      lastTurn: 10,
      laborForce: 1_000_000,
      corporateEmployed: 200_000,
      backgroundEmployed: 670_000,
      backgroundDemand: 670_000,
      referenceCorporateShare: 0.2,
      corporateDemand: 250_000,
      corporateDemandKnown: true,
      structuralRate: 4,
      vacancies: 0,
      vacancyToUnemployment: 0,
      hires: 0,
      separations: 0,
    };
    db.collection("macroMetrics").find.mockReturnValue(
      makeCursor([
        {
          _id: "CA",
          countryId: "US",
          labourEmployment,
          economic: { labourTightness: { value: 2 } },
        },
      ])
    );

    db.collection("gameConfig").findOne.mockResolvedValue(null);
    const off = await buildCorporationLookups(db as unknown as Db);
    expect(off.labourTightnessByState.get("CA")).toBe(2);

    db.collection("gameConfig").findOne.mockResolvedValue({
      _id: "default",
      labourStaffingSlackStage: 1,
    });
    const on = await buildCorporationLookups(db as unknown as Db);
    expect(on.labourTightnessByState.get("CA")).toBeCloseTo(250_000 / 330_000, 8);
  });

  it("includes sovereign bond holdings in bondsHeldByCorpId", async () => {
    const lookups = await buildCorporationLookups(db as unknown as Db);

    const positions = lookups.bondsHeldByCorpId.get(holderCorp._id.toString());
    expect(positions).toBeDefined();
    expect(positions!.length).toBe(2);
    const issuerTypes = positions!.map((p) => p.bond.issuerType ?? "undefined").sort();
    expect(issuerTypes).toEqual(["corporation", "sovereign"]);
  });

  it.each([100, 99])(
    "uses only matching projected legacy freight books (price turn %i)",
    async (priceTurn) => {
      db.collection("gameState");
      db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 100 });
      db.collection("sourcingNetworkLoad");
      db.collectionMocks.sourcingNetworkLoad.find.mockReturnValue(
        makeCursor([
          {
            turn: 100,
            freightCharges: { CA: { food: 2_000 } },
            freightHaulRevenue: { CA: 500 },
          },
        ])
      );
      const prices = [
        {
          commodity: "food",
          turn: priceTurn,
          basePrice: 100,
          globalPrice: 100,
          globalSupply: 0,
          globalDemand: 1_000,
          stateSupply: { CA: 0 },
          stateDemand: { CA: 1_000 },
          nationalSupply: {},
          nationalDemand: {},
        },
        {
          commodity: "freight",
          turn: priceTurn,
          basePrice: 100,
          globalPrice: 100,
          globalSupply: 50,
          globalDemand: 0,
          stateSupply: { CA: 50 },
          stateDemand: { CA: 0 },
          nationalSupply: {},
          nationalDemand: {},
        },
      ];
      // Honor the database projection so the test exercises the documents the
      // real loader receives, rather than handing it fields Mongo would omit.
      db.collectionMocks.commodityPrices.find.mockImplementation(
        (_query, options: { projection: Record<string, number> }) =>
          makeCursor(
            prices.map((price) =>
              Object.fromEntries(
                Object.entries(price).filter(([key]) => options.projection[key] === 1)
              )
            )
          )
      );

      const lookups = await buildCorporationLookups(db as unknown as Db, {
        canonicalFreightBillingEnabled: true,
      });

      expect(lookups.freightDemandByDestState?.get("CA")?.get("food")).toBe(
        priceTurn === 100 ? 1_000 : undefined
      );
      expect(lookups.freightSupplyByOriginState?.get("CA")).toBe(
        priceTurn === 100 ? 50 : undefined
      );
    }
  );

  it("does not add an industry surcharge to producer costs without stock retail", async () => {
    db.collectionMocks.corporateSectors.find.mockReturnValue(
      makeCursor(
        ["manufacturing", "energy", "logistics"].map((sectorType) => ({
          _id: new ObjectId(),
          corporationId: holderCorp._id,
          countryId: "US",
          stateId: "CA",
          sectorType,
          revenue: 100,
          capitalStock: 10,
        }))
      )
    );

    db.collection("gameConfig").findOne.mockResolvedValue({
      _id: "default",
      conglomerateScopeStage: 2,
      retailV2Enabled: false,
    });

    const result = await buildCorporationLookups(db as unknown as Db, { funded: true });

    const scope = result.conglomerateScopeByCorpId?.get(holderCorp._id.toHexString());
    expect(scope?.distinctSectorTypes).toBe(3);
    expect(scope?.runningCostMultiplier).toBe(1);
  });

  it("excludes product output maps from sector reads while the product gate is off", async () => {
    await buildCorporationLookups(db as unknown as Db);

    const sectorFind = db.collectionMocks.corporateSectors.find;
    const corporationFind = db.collectionMocks.corporations.find;
    const projection = sectorFind.mock.calls[0]?.[1]?.projection;
    const corporationProjection = corporationFind.mock.calls[0]?.[1]?.projection;
    expect(projection).not.toHaveProperty("outputUnitsByCommodity");
    expect(projection).not.toHaveProperty("outputAnchorByCommodity");
    expect(projection).not.toHaveProperty("productQualityByCommodity");
    expect(projection).toHaveProperty("capacityBookAnchor", 1);
    expect(corporationProjection).not.toHaveProperty(
      "manufacturingProductAdvertisingObligationsV2"
    );
    expect(corporationProjection).not.toHaveProperty("manufacturingProductAdvertisingReceiptV2");
    expect(corporationProjection).not.toHaveProperty("manufacturingProductDevelopmentReceiptV2");
    expect(corporationProjection).not.toHaveProperty("manufacturingProductDevelopmentPaidTurnV2");
    expect(corporationProjection).not.toHaveProperty("mediaProductAdvertisingObligationsV1");
    expect(corporationProjection).toMatchObject({
      _id: 1,
      shareholders: 1,
      producerPayables: 1,
      bankCharter: 1,
      liquidCapital: 1,
      sharePrice: 1,
    });
  });

  it("loads legacy shadow fields only for a legacy corporation turn", async () => {
    await buildCorporationLookups(db as unknown as Db, { funded: true });
    const fundedProjection =
      db.collectionMocks.corporateSectors.find.mock.calls[0]?.[1]?.projection;
    for (const field of [
      "legacyRevenueShadow",
      "legacyGrowthRateShadow",
      "legacyTargetGrowthRateShadow",
      "foldedRevenue",
      "foldedWorkers",
      "foldedGrowthCost",
      "internalSupplyReceipt",
      "nationalizationProvenance",
      "nppPickupReceipts",
      "productLineQualityByCommodity",
      "revenueShareByCommodity",
    ])
      expect(fundedProjection).not.toHaveProperty(field);
    db.collectionMocks.corporateSectors.find.mockClear();
    await buildCorporationLookups(db as unknown as Db);
    const legacyProjection =
      db.collectionMocks.corporateSectors.find.mock.calls[0]?.[1]?.projection;
    expect(legacyProjection).toHaveProperty("legacyRevenueShadow", 1);
    expect(legacyProjection).toHaveProperty("foldedRevenue", 1);
  });

  it("excludes the construction-claim fields and write-only receipts from the turn reads", async () => {
    await buildCorporationLookups(db as unknown as Db);

    const sectorProjection =
      db.collectionMocks.corporateSectors.find.mock.calls[0]?.[1]?.projection;
    const corporationProjection =
      db.collectionMocks.corporations.find.mock.calls[0]?.[1]?.projection;
    // No turn module reads either construction field; the banking commands do,
    // under their own projections.
    expect(sectorProjection).not.toHaveProperty("constructionFinancing");
    expect(sectorProjection).not.toHaveProperty("constructionPropertyTransition");
    // Written by the paying money move, never read back.
    expect(corporationProjection).not.toHaveProperty("settledKeys");
    expect(sectorProjection).not.toHaveProperty("corporateTaxAssessment");
    expect(corporationProjection).not.toHaveProperty("bankLoanInterestCurrencyByTurn");
    expect(corporationProjection).not.toHaveProperty("bankLoanInterestPaidByTurn");
    expect(corporationProjection).not.toHaveProperty("boardOfDirectors");
    expect(corporationProjection["boardOfDirectors.directorCharacterId"]).toBe(1);
    expect(corporationProjection).not.toHaveProperty("politicalMediaReceipts");
  });

  it("projects product output maps only when explicitly enabled", async () => {
    await buildCorporationLookups(db as unknown as Db, { productLinesV2Enabled: true });

    const sectorFind = db.collectionMocks.corporateSectors.find;
    const corporationFind = db.collectionMocks.corporations.find;
    const projection = sectorFind.mock.calls[0]?.[1]?.projection;
    const corporationProjection = corporationFind.mock.calls[0]?.[1]?.projection;
    expect(projection).toHaveProperty("outputUnitsByCommodity", 1);
    expect(projection).toHaveProperty("outputAnchorByCommodity", 1);
    expect(projection).toHaveProperty("productQualityByCommodity", 1);
    expect(corporationProjection).toHaveProperty("manufacturingProductAdvertisingObligationsV2", 1);
    expect(corporationProjection).toHaveProperty("manufacturingProductAdvertisingReceiptV2", 1);
    expect(corporationProjection).toHaveProperty("manufacturingProductDevelopmentReceiptV2", 1);
    expect(corporationProjection).toHaveProperty("manufacturingProductDevelopmentPaidTurnV2", 1);
    expect(corporationProjection).not.toHaveProperty("mediaProductAdvertisingObligationsV1");
  });

  it("reads media advertising obligations only when the media slate gate is on", async () => {
    await buildCorporationLookups(db as unknown as Db, { mediaProductSlatesEnabled: true });

    const corporationProjection =
      db.collectionMocks.corporations.find.mock.calls[0]?.[1]?.projection;
    expect(corporationProjection).toHaveProperty("mediaProductAdvertisingObligationsV1", 1);
    expect(corporationProjection).toHaveProperty("mediaProductAdvertisingReceiptV1", 1);
  });

  it("projects the budget outlay and currency the producer market shadow funds public buyers from", async () => {
    await buildCorporationLookups(db as unknown as Db);

    const projection = db.collectionMocks.federalBudget.find.mock.calls.find(
      ([, options]) => options?.projection?.currencyCode === 1
    )?.[1]?.projection;
    expect(projection).toMatchObject({ currencyCode: 1, "spending.byCategory": 1 });
  });

  it("does not query the v2 product project collection while the gate is off", async () => {
    await buildCorporationLookups(db as unknown as Db);

    expect(db.collectionMocks.manufacturingProductProjectsV2.find).not.toHaveBeenCalled();
  });

  it("reads active v2 projects only when explicitly enabled", async () => {
    await buildCorporationLookups(db as unknown as Db, { productLinesV2Enabled: true });

    expect(db.collectionMocks.manufacturingProductProjectsV2.find).toHaveBeenCalledWith(
      { activeCorporationId: { $exists: true } },
      { projection: expect.objectContaining({ allocations: 1, kindId: 1, stage: 1 }) }
    );
  });

  it("sovereign bond holdings contribute to bondAndImfPortfolioAnchorByCorpId", async () => {
    const lookups = await buildCorporationLookups(db as unknown as Db);

    // 50_000 units * $1000 face * 1.0 marketPrice (corporate)
    //   + 30_000 units * $1000 face * 1.0 marketPrice (sovereign)
    //   = 80_000_000
    expect(lookups.bondAndImfPortfolioAnchorByCorpId.get(holderCorp._id.toString())).toBe(
      80_000_000
    );
  });

  it("issuer-side bondsByCorpId still excludes sovereign bonds (credit rating uses corporate only)", async () => {
    const lookups = await buildCorporationLookups(db as unknown as Db);

    // Sovereign bond's synthetic issuer must NOT appear in bondsByCorpId : the
    // map is consumed by the credit-rating logic which is corporate-only.
    expect(lookups.bondsByCorpId.has("700000000000000000000011")).toBe(false);
    // Corporate bond's issuer DOES appear.
    expect(lookups.bondsByCorpId.get(issuerCorp._id.toString())?.length).toBe(1);
  });

  it("issuedBondDebtByCorpId sums totalIssued for active corporate bonds", async () => {
    const lookups = await buildCorporationLookups(db as unknown as Db);

    // issuerCorp has one active corporate bond with totalIssued = 50_000_000
    expect(lookups.issuedBondDebtByCorpId.get(issuerCorp._id.toString())).toBe(50_000_000);
  });

  it("issuedBondDebtByCorpId excludes natcorps (countryOwnerId set)", async () => {
    // Override fixture: make issuerCorp a natcorp
    const natcorpIssuer = { ...issuerCorp, countryOwnerId: "US" };
    db.collectionMocks.corporations.find.mockReturnValue(makeCursor([holderCorp, natcorpIssuer]));

    const lookups = await buildCorporationLookups(db as unknown as Db);

    // Natcorp's bond debt must NOT contribute : government backstops principal.
    expect(lookups.issuedBondDebtByCorpId.has(issuerCorp._id.toString())).toBe(false);
  });

  it("issuedBondDebtByCorpId excludes defaulted bonds", async () => {
    const defaultedCorpBond: Bond = {
      ...corporateBond,
      _id: new ObjectId(),
      defaulted: true,
      defaultedAtTurn: 50,
      marketPrice: 0.1,
      totalIssued: 30_000_000,
    };
    db.collectionMocks.bonds.find.mockReturnValue(
      makeCursor([corporateBond, sovereignBond, defaultedCorpBond])
    );

    const lookups = await buildCorporationLookups(db as unknown as Db);

    // Only the active 50M bond counts; the 30M defaulted bond is excluded.
    expect(lookups.issuedBondDebtByCorpId.get(issuerCorp._id.toString())).toBe(50_000_000);
  });

  it("backfills authored rates for countries without a live forex market", async () => {
    // Poland has a real local denomination in 1953, but it is deliberately not
    // forex-traded and therefore has no exchangeRates row. The corporation turn
    // still has to convert its revenue, profit, cash, debt, and market cap at
    // 24 PLZ per anchor rather than silently treating PLZ as 1:1 with anchor.
    db.collectionMocks.exchangeRates.find.mockReturnValue(
      makeCursor([{ currencyCode: "USD", rate: 1 }])
    );
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      preset: "1953-default",
    });

    const lookups = await buildCorporationLookups(db as unknown as Db);

    expect(lookups.exchangeRatesByCurrency.get("PLZ")).toBe(24);
    expect(lookups.exchangeRatesByCurrency.get("CSK")).toBe(27);
  });

  it("populates domestic and foreign corporate tax rate maps per country and state", async () => {
    db.collectionMocks.federalBudget.find.mockReturnValue(
      makeCursor([
        {
          _id: "federal",
          countryId: "US",
          taxRates: { domesticCorporateTax: 20, foreignCorporateTax: 35 },
          economicFactors: {},
          debtToGdpRatio: 0,
          surplus: 0,
          gdp: 1,
        },
        {
          _id: "UK",
          countryId: "UK",
          taxRates: { domesticCorporateTax: 25, foreignCorporateTax: 40 },
          economicFactors: {},
          debtToGdpRatio: 0,
          surplus: 0,
          gdp: 1,
        },
      ])
    );
    db.collectionMocks.stateBudgets.find.mockReturnValue(
      makeCursor([
        { _id: "US_CA", taxRates: { domesticCorporateTax: 10, foreignCorporateTax: 18 } },
        { _id: "UK_ENG", taxRates: { domesticCorporateTax: 0, foreignCorporateTax: 5 } },
      ])
    );

    const lookups = await buildCorporationLookups(db as unknown as Db);

    expect(lookups.domesticCorpTaxRateByCountry.get("US")).toBe(20);
    expect(lookups.foreignCorpTaxRateByCountry.get("US")).toBe(35);
    expect(lookups.domesticCorpTaxRateByCountry.get("UK")).toBe(25);
    expect(lookups.foreignCorpTaxRateByCountry.get("UK")).toBe(40);
    expect(lookups.domesticStateCorpTaxRateByState.get("US_CA")).toBe(10);
    expect(lookups.foreignStateCorpTaxRateByState.get("US_CA")).toBe(18);
    expect(lookups.domesticStateCorpTaxRateByState.get("UK_ENG")).toBe(0);
    expect(lookups.foreignStateCorpTaxRateByState.get("UK_ENG")).toBe(5);
  });
});

describe("buildCorporationLookups : sovereign default contagion FX normalization", () => {
  // Regression: federalBudget.gdp is in local currency. Without FX
  // normalization the cross-country `defaultingCountryGdp / globalGdp`
  // contagion ratio mixes denominations (yen-denominated GDP would dominate
  // a raw sum). The fix normalizes each budget's GDP into anchor units before
  // summing or passing into buildSovereignDefaultMarginByCorpId.
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const name of [
      "corporations",
      "corporateSectors",
      "stateMetrics",
      "commodityPrices",
      "centralBanks",
      "bonds",
      "federalBudget",
      "stateBudgets",
      "tariffs",
      "subsidies",
      "states",
      "exchangeRates",
      "stateResourceCapacity",
      "freeTradeAgreements",
    ]) {
      db.collection(name);
    }
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("normalizes mixed-currency GDPs to anchor before passing to contagion calc", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 150 });
    // US: 30T USD GDP at 1.00 USD/anchor → 30T anchor
    // JP: 600T JPY GDP at 100 JPY/anchor → 6T anchor
    // Without FX normalization, raw sum would be 630T (JPY dominates).
    // With FX normalization, sum should be 36T anchor and US share = 30/36 ≈ 0.833.
    db.collectionMocks.federalBudget.find.mockReturnValue(
      makeCursor([
        {
          _id: "federal",
          countryId: "US",
          gdp: 30_000_000_000_000, // 30T USD (local)
          economicFactors: {},
          debtToGdpRatio: 0,
          surplus: 0,
          taxRates: {},
          sovereignCrisisState: "normal",
          lastDefaultTurn: 100,
          crisisChoice: "repudiate",
        },
        {
          _id: "JP",
          countryId: "JP",
          gdp: 600_000_000_000_000, // 600T JPY (local)
          economicFactors: {},
          debtToGdpRatio: 0,
          surplus: 0,
          taxRates: {},
        },
      ])
    );
    db.collectionMocks.exchangeRates.find.mockReturnValue(
      makeCursor([
        { _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 },
        { _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 100 },
      ])
    );

    const captureSpy = vi.fn().mockReturnValue(new Map());
    vi.doMock("@/lib/sovereignDefault/marginPenalty/buildPerCorpMap", () => ({
      buildSovereignDefaultMarginByCorpId: captureSpy,
    }));

    vi.resetModules();
    const { buildCorporationLookups: buildIsolatedCorporationLookups } =
      await import("./buildLookups");
    await buildIsolatedCorporationLookups(db as unknown as Db);

    expect(db.collectionMocks.federalBudget.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        projection: expect.objectContaining({ lastDefaultTurn: 1, crisisChoice: 1 }),
      })
    );
    expect(captureSpy).toHaveBeenCalledTimes(1);
    const args = captureSpy.mock.calls[0][0] as {
      recoveringBudgets: Array<{ countryId?: string; gdp?: number }>;
      globalGdp: number;
    };
    // globalGdp should be anchor-normalized:
    //   US: 30T / 1.0 + JP: 600T / 100 = 30T + 6T = 36T
    expect(args.globalGdp).toBeCloseTo(36_000_000_000_000, -8);
    // The US is still in the contagion window after formal recovery ends.
    const usRow = args.recoveringBudgets.find((b) => b.countryId === "US");
    expect(usRow?.gdp).toBeCloseTo(30_000_000_000_000, -8);

    vi.doUnmock("@/lib/sovereignDefault/marginPenalty/buildPerCorpMap");
  });

  it("loads prior-turn settled bond coupon cash in anchor units for funded worlds", async () => {
    const holderId = new ObjectId();
    const issuerId = new ObjectId();
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 12 });
    db.collection("gameConfig");
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      _id: "default",
      treasuryCashLedgerEnabled: true,
    });
    const history = db.collection("corporationHistory");
    history.find.mockReturnValue(
      makeCursor([
        {
          corporationId: holderId,
          currencyCode: "JPY",
          fxRateAtWrite: 150,
          settledBondCouponIncome: 1500,
        },
        {
          corporationId: issuerId,
          currencyCode: "USD",
          fxRateAtWrite: 1,
          settledBondCouponIncome: 25,
        },
      ])
    );

    const result = await buildCorporationLookups(db as unknown as Db);

    expect(history.find).toHaveBeenCalledWith(
      { turn: 11, settledBondCouponIncome: { $gt: 0 } },
      expect.objectContaining({
        projection: expect.objectContaining({
          corporationId: 1,
          currencyCode: 1,
          fxRateAtWrite: 1,
          settledBondCouponIncome: 1,
        }),
      })
    );
    expect(result.settledBondCouponIncomeAnchorByCorpId?.get(holderId.toString())).toBe(10);
    expect(result.settledBondCouponIncomeAnchorByCorpId?.get(issuerId.toString())).toBe(25);
  });

  it("does not load settled bond coupon cash on legacy accrued-basis worlds", async () => {
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({ currentTurn: 12 });
    db.collection("gameConfig");
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      _id: "default",
      treasuryCashLedgerEnabled: false,
    });
    const history = db.collection("corporationHistory");
    history.find.mockReturnValue(makeCursor([]));

    const result = await buildCorporationLookups(db as unknown as Db);

    expect(history.find).not.toHaveBeenCalled();
    expect(result.settledBondCouponIncomeAnchorByCorpId).toBeUndefined();
  });
});
