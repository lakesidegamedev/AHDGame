import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { publicApiGuard } from "@/lib/publicApi/middleware";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { CorporateSector } from "@/lib/db/types/corporationSector";

// The share response includes the sector document for each company.
const sectorProjection = {
  corporateTaxAssessment: 1,
  nationalizationSiteKey: 1,
  ownershipTransferKey: 1,
  producerSettlement: 1,
  cutoverTransition: 1,
  lastDecommission: 1,
  cutoverStruggling: 1,
  cutoverConvertedAtTurn: 1,
  producerZeroSalesTurns: 1,
  fundedLowSaleTurns: 1,
  producerCapacity: 1,
  producerInventory: 1,
  producerQuotes: 1,
  _id: 1,
  contractMutationOwner: 1,
  contractMutationKey: 1,
  contractMutationRevision: 1,
  contractMutationSequence: 1,
  corporationId: 1,
  countryId: 1,
  stateId: 1,
  sectorType: 1,
  displayName: 1,
  targetGrowthRate: 1,
  currentGrowthRate: 1,
  growthRate: 1,
  currentGrowthCost: 1,
  revenue: 1,
  realizedRevenue: 1,
  producedUnits: 1,
  outputUnitsByCommodity: 1,
  outputAnchorByCommodity: 1,
  productQualityByCommodity: 1,
  productLineProjectId: 1,
  productLineOutputTurn: 1,
  productLineOutputUnitsByCommodity: 1,
  productLineSoldUnitsByCommodity: 1,
  productLineQualityByCommodity: 1,
  productOutputCapacityUnits: 1,
  demandThrottleFactor: 1,
  demandIdleTurns: 1,
  lossRunShare: 1,
  lossRunStreak: 1,
  plantCrewShare: 1,
  idleCapacityRetiredUnits: 1,
  contractAchievableUnits: 1,
  soldUnits: 1,
  militaryDivertedFraction: 1,
  militaryDivertedTurn: 1,
  embargoSuspended: 1,
  embargoExportExposure: 1,
  profitMargin: 1,
  workers: 1,
  workersDesired: 1,
  labourStaffingFactor: 1,
  wageLevel: 1,
  effectiveProfitMargin: 1,
  effectiveMarginModelled: 1,
  sprawlMarginPp: 1,
  dominanceMarginPenaltyPp: 1,
  laborCost: 1,
  wagePerWorker: 1,
  unionization: 1,
  representingUnionId: 1,
  workerExpectationIndex: 1,
  strikeStartedAtTurn: 1,
  strikeCooldownUntilTurn: 1,
  bustingCooldownUntilTurn: 1,
  strategyId: 1,
  priceRealization: 1,
  throughputFactor: 1,
  throughputBindingInput: 1,
  throughputStartTurn: 1,
  deliveryLimitedFraction: 1,
  deliveryLimitedFreightClass: 1,
  freightBillingCharge: 1,
  freightBillingCredit: 1,
  freightBillingTurn: 1,
  pricingPosture: 1,
  priceHoldTurns: 1,
  priceFloorMarkup: 1,
  inputBuying: 1,
  goodPricing: 1,
  internalSupplyReceipt: 1,
  sellOutsideFirst: 1,
  clearingFactor: 1,
  soldFraction: 1,
  soldByCommodity: 1,
  soldByCommodityTurn: 1,
  revenueShareByCommodity: 1,
  soldUnitsByCommodity: 1,
  soldUnitsByCommodityTurn: 1,
  effectivePosture: 1,
  clearingStartTurn: 1,
  lowFillTurns: 1,
  pnlLossTurns: 1,
  manualReactivatedTurn: 1,
  trialReopenedTurn: 1,
  stockpileUnsold: 1,
  runFullToStockpile: 1,
  inventoryUnits: 1,
  inventoryValueAnchor: 1,
  inventoryDrainedUnits: 1,
  inventorySpoiledUnits: 1,
  capitalStock: 1,
  capacityVintageYear: 1,
  operatingCapacityUnits: 1,
  operatingCapacityTurn: 1,
  capitalUtilization: 1,
  plantCount: 1,
  plantUnitRemainder: 1,
  plantWearUnits: 1,
  plantsStartTurn: 1,
  nppFoundedTurn: 1,
  plantsGovernorExempt: 1,
  buildQueue: 1,
  buildDeliverySettledTurn: 1,
  constructionFinancing: 1,
  constructionPropertyTransition: 1,
  securedSaleFold: 1,
  pendingFundedNationalization: 1,
  constructionInProgressAnchor: 1,
  capacityBookAnchor: 1,
  otherOpexPerUnitAnchor: 1,
  otherOpexAnchorMarginBasis: 1,
  plantsUpkeepMarginBasisAnchor: 1,
  valuationProfitHistory: 1,
  plantsPnl: 1,
  mothballed: 1,
  activeCapacityPercent: 1,
  legacyRevenueShadow: 1,
  legacyGrowthRateShadow: 1,
  legacyTargetGrowthRateShadow: 1,
  capitalBookAnchor: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
  retoolRescaleApplied: 1,
  extractionRebalanceBasisAppliedTurn: 1,
  transitionCooldownUntilTurn: 1,
  parentDirectedStrategy: 1,
  parentDirectedPricing: 1,
  autoStrategyAdoptedAtTurn: 1,
  isReversing: 1,
  productionPolicy: 1,
  productionPolicyLevel: 1,
  negativeProductionSustainedTurns: 1,
  soeMandate: 1,
  absorbedAtTurn: 1,
  nationalizationProvenance: 1,
  nationalizedAtTurn: 1,
  capacityUtilization: 1,
  capacityBindingResource: 1,
  capacityHaircutStartTurn: 1,
  nationalizationTransitionMultiplier: 1,
  sectorNationalizationScope: 1,
  sectorNationalizationCarveFraction: 1,
  nppPickup: 1,
  nppPickupReceipts: 1,
  forSale: 1,
  retailConfig: 1,
  retailStockState: 1,
  sellToRetailPool: 1,
  createdAt: 1,
  updatedAt: 1,
} satisfies Record<keyof CorporateSector, 1>;

// GET /api/public/v1/market?type=SECTOR&country=CODE&page=N&view=share|unowned
export async function GET(request: Request) {
  try {
    const guard = await publicApiGuard(request, "market");
    if (!guard.ok) return guard.response;

    const url = new URL(request.url);
    const type = url.searchParams.get("type");
    const country = url.searchParams.get("country") ?? undefined;
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10));
    const view = url.searchParams.get("view") ?? "share";

    if (!type) {
      return errorResponse(400, "type is required", { code: "BAD_REQUEST", extra: { ok: false } });
    }

    // `unowned` listed stored market cells, which no longer exist. The request
    // stays valid for existing integrations and answers with an empty list.
    if (view === "unowned") {
      return NextResponse.json(
        {
          ok: true,
          found: false,
          mode: "unowned",
          deprecated:
            "view=unowned is retired: markets are entered by building, so there is no unowned list. Use view=share.",
          sectorType: type,
          page,
          totalPages: 0,
          totalItems: 0,
          sectors: [],
        },
        { headers: guard.headers }
      );
    }

    const db = await getDb();
    const query: Record<string, unknown> = { sectorType: type };
    if (country) query.countryId = country;

    const [companies, total] = await Promise.all([
      corporateSectorsCollection(db)
        .find(query, { projection: sectorProjection })
        .skip((page - 1) * 20)
        .limit(20)
        .toArray(),
      corporateSectorsCollection(db).countDocuments(query),
    ]);
    return NextResponse.json(
      {
        ok: true,
        found: companies.length > 0,
        mode: "share",
        sectorType: type,
        page,
        totalPages: Math.ceil(total / 20),
        totalItems: total,
        companies,
      },
      { headers: guard.headers }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
