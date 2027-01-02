import type { Db, WithId } from "mongodb";
import { settlesThroughSecuredSale } from "@/lib/corporations/sectorSalePurchaseQuote";
import { corpCanProspect } from "@/lib/constants/prospecting";
import { OPERATING_SECTOR_TYPE_LABELS, calculateWorkers } from "@/lib/constants/corporations";
import { plannedEconomyMediaSupplyFactor } from "@/lib/constants/sectorStrategies";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import {
  clampWageLevel,
  sectorWageLevel,
  MEDIAN_SECTOR_WAGE_LEVEL,
  minWageFloorMultiplier,
} from "@/lib/labour/laborCost";
import { resolveMinWageRatioByCountry } from "@/lib/labour/minimumWageLaws";
import { employmentStaffingTightness } from "@/lib/labour/rules/employment";
import { buildStateLabourPoolView } from "@/lib/labour/rules/stateLabourPool";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { undergroundUnrestVisible } from "@/lib/unions/enforcementCosts";
import { unionApproval } from "@/lib/unions/unionDues";
import { unionBustingCashCost } from "@/lib/labour/unionBusting";
import { sectorEconomicScale } from "@/lib/corporations/sectorProfitBasis";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import type { SectorDetailContext } from "../sectorDetailContext";
import type { SectorOperatingContext } from "./operations";

export async function buildSectorDetailIdentity({
  db,
  corporation,
  sector,
  context,
  governorConfig,
  editorialStance,
  operating,
}: {
  db: Db;
  corporation: Corporation;
  sector: WithId<CorporateSector>;
  context: SectorDetailContext;
  governorConfig: WithId<GameConfig> | null;
  editorialStance: Corporation["editorialStance"];
  operating: Pick<SectorOperatingContext, "sectorType" | "sectorRevenueAnchor" | "metrics">;
}) {
  const {
    ceo,
    coveringIndustryUnionDoc,
    federalBudget,
    gameState,
    representingUnionDoc,
    sectorAmountInCorpCurrency,
    sectorCountryId,
    state,
    stateMetrics,
  } = context;
  const { sectorType, sectorRevenueAnchor, metrics } = operating;

  // The same floor the corporation turn applies: admin ratio, else the
  // national minimum wage law in force (minimumWageLawStage).
  const minWageKaitz =
    (
      await resolveMinWageRatioByCountry(
        db,
        [
          {
            countryId: sectorCountryId,
            minimumWageKaitzRatio: federalBudget?.minimumWageKaitzRatio,
            lawLevers: federalBudget?.lawLevers,
          },
        ],
        governorConfig?.minimumWageLawStage
      )
    ).get(sectorCountryId) ?? 0;
  return {
    sector: {
      _id: sector._id,
      stateId: sector.stateId,
      // Market totals use the host currency regardless of the viewer's wallet.
      countryId: sectorCountryId,
      stateName: state?.name ?? sector.stateId,
      sectorType: sector.sectorType,
      mediaAdvertisingCampaignFactor: plannedEconomyMediaSupplyFactor(
        sector.sectorType,
        isPlannedEconomy(
          sectorCountryId,
          gameState?.currentYear,
          governorConfig?.commandEconomyEnabled === true
        )
      ),
      sectorLabel: OPERATING_SECTOR_TYPE_LABELS[sectorType],
      displayName: sector.displayName ?? null,
      targetGrowthRate: sector.targetGrowthRate ?? 0,
      currentGrowthRate: sector.currentGrowthRate ?? sector.growthRate ?? 0,
      currentGrowthCost: Math.round(sectorAmountInCorpCurrency(sector.currentGrowthCost)),
      revenue: Math.round(sectorAmountInCorpCurrency(sector.revenue)),
      workers: sector.workers ?? calculateWorkers(sectorRevenueAnchor, metrics.workforceSkill),
      workersDesired:
        sector.workersDesired ?? calculateWorkers(sectorRevenueAnchor, metrics.workforceSkill),
      labourStaffingFactor: sector.labourStaffingFactor ?? 1,
      // The shared state labour pool remains public when site workforce figures are hidden.
      stateLabourMarket: buildStateLabourPoolView({
        laborForce: stateMetrics?.economic?.laborForce?.value,
        labourDemand: stateMetrics?.economic?.labourDemand?.value,
        coverageTightness: stateMetrics?.economic?.labourTightness?.value,
        allocatedTightness: employmentStaffingTightness(stateMetrics?.labourEmployment),
        corporateEmployed: stateMetrics?.labourEmployment?.corporateEmployed,
        demandWageIndex: stateMetrics?.economic?.labourDemandWageIndex?.value,
        wagesEnabled: true,
        sectorWageLevel: clampWageLevel(sector.wageLevel ?? 1),
      }),
      productionPolicy: sector.productionPolicy ?? 0,
      productionPolicyLevel: sector.productionPolicyLevel ?? 0,
      wageLevel: sector.wageLevel ?? 1,
      payVsMedian:
        Math.round((sectorWageLevel(sector.sectorType) / MEDIAN_SECTOR_WAGE_LEVEL) * 100) / 100,
      minWageUplift:
        Math.round((minWageFloorMultiplier(sector.sectorType, minWageKaitz) - 1) * 1000) / 1000,
      minWageKaitzRatio: minWageKaitz,
      unionLawBias: federalBudget?.unionLawBias ?? 0,
      unionization: sector.unionization ?? 0,
      workerExpectationIndex: sector.workerExpectationIndex ?? null,
      strikeActive: sector.strikeStartedAtTurn != null,
      bustingCooldownUntilTurn: sector.bustingCooldownUntilTurn ?? null,
      bustingCost: unionBustingCashCost(
        sectorAmountInCorpCurrency(
          sectorEconomicScale(
            sector,
            true,
            getEraUnitScale(resolvePresetIdFromGameState(gameState)),
            context.sectorHostFxRate
          )
        )
      ),
      // A vacant industry union has no active wage demand.
      unionWageDemand: coveringIndustryUnionDoc?.ownerId
        ? (coveringIndustryUnionDoc.demandedWageLevel ?? null)
        : null,
      unionId: coveringIndustryUnionDoc?._id?.toString() ?? null,
      unionName: coveringIndustryUnionDoc?.name ?? null,
      // A missing union document leaves the sector unrepresented.
      representingUnionId: representingUnionDoc ? sector.representingUnionId?.toString() : null,
      representingUnionName: representingUnionDoc?.name ?? null,
      representingUnionApproval: representingUnionDoc ? unionApproval(representingUnionDoc) : null,
      undergroundUnrest: undergroundUnrestVisible(
        federalBudget?.unionsBanned === true,
        (representingUnionDoc ?? coveringIndustryUnionDoc)?.undergroundStrength
      ),
      createdAt: sector.createdAt,
      // Listing money is in anchor currency for the viewer's wallet formatter.
      forSale: sector.forSale
        ? {
            listedAt: sector.forSale.listedAt,
            foreclosed: sector.forSale.foreclosed,
            pledged: settlesThroughSecuredSale(sector.constructionFinancing),
            priceAnchor: sector.forSale.priceAnchor,
            npvAnchor: sector.forSale.npvAnchor,
          }
        : null,
    },
    corporation: {
      _id: corporation._id,
      sequentialId: corporation.sequentialId,
      name: corporation.name,
      brandColor: corporation.brandColor,
      logoUrl: corporation.logoUrl ?? null,
      isPrivate: corporation.isPrivate === true,
      // Sector financials are in the corporation's home currency.
      liquidCurrencyCode: corporation.liquidCurrencyCode ?? null,
      isStateOwned: isStateOwned(corporation),
      rdScore: corporation.rdScore ?? 0,
      canProspect: corpCanProspect(corporation) || sector.sectorType === "extraction",
      ...(governorConfig?.mediaEditorialEnabled === true && sector.sectorType === "media"
        ? { mediaEditorialEnabled: true, editorialStance }
        : {}),
    },
    ceo: ceo ? { name: ceo.name, sequentialId: ceo.sequentialId, avatarUrl: ceo.avatarUrl } : null,
  };
}
