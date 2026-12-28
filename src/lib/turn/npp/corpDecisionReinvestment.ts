/** Capacity reinvestment step of an NPP corporation's turn decision. */
import type {
  NppPlantsContext,
  NppCorpDecisionContext,
  NppCorpDecision,
} from "@/lib/turn/npp/corpDecisionTypes";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import type { SectorProfitInfo } from "@/lib/turn/npp/sectorProfitability";
import type { ObjectId } from "mongodb";
import {
  type PlacementSignals,
  type CommodityPriceRatioFn,
  depositAwarePriceRatioOf,
  plantShortageScore,
  plantPeakShortageScore,
  ESSENTIAL_SHORTAGE_SCORE,
} from "@/lib/turn/npp/marketSignals";
import type { CorporationType } from "@/lib/constants/corporations";
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { pacedCandidate, type ReinvestCandidate } from "@/lib/turn/npp/reinvestCandidatePool";
import {
  evaluateGroupSupplySectorStatus,
  groupSupplyReinvestPriority,
} from "@/lib/corporations/groups/rules/supplyFocus";
import {
  AUTOPILOT_CAPEX_SIZING_SLACK,
  AUTOPILOT_GROWTH_STEP_OF_RUN,
  AUTOPILOT_MAX_INFLIGHT_GROWTH_STEPS,
  evaluateAutopilotGrowthGate,
  autopilotBoundGrowthUnits,
} from "@/lib/corporations/rules/autopilotReinvest";
import {
  createReinvestCapacityObserver,
  evaluateReinvestPreSizingGate,
} from "@/lib/turn/npp/capacityDecisionTelemetry";
import { allowsNppIndustryInvestment } from "./rules/investmentProtection";
import { evaluateAutoBuildRoomGate } from "@/lib/corporations/rules/autoBuildRoomGate";
import { gateFill, wholeSellThrough, type ProductFillRow } from "@/lib/turn/npp/rules/productFill";
import {
  NPP_REINVEST_MAX_QUEUE_DEPTH,
  NPP_REINVEST_MIN_FILL,
  NPP_REINVEST_AGGRESSION,
  NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH,
  NPP_GROWTH_MIN_SHORTAGE,
  NPP_GROWTH_MIN_UTILIZATION,
  NPP_GROWTH_DEPLOY_FRACTION,
  NPP_GROWTH_MAX_STEP_OF_RUN,
  NPP_REINVEST_MAX_SECTORS_PER_TURN,
  NPP_REINVEST_MAINTENANCE_CASH_SHARE,
  NPP_MAX_BUILD_UNITS_PER_ORDER,
} from "@/lib/turn/npp/nppCorporationTuning";
import { bucketKey } from "@/lib/market/marketBuckets";
import {
  hasProtectedConstructionProperty,
  unprotectedConstructionPropertyFilter,
} from "@/lib/corporations/securedConstructionProperty";
import { nppOperatingCapacityUnits } from "@/lib/turn/npp/rules/fundedSellThrough";
import { CAPACITY_BUILD_TURNS, computeBuildCost } from "@/lib/constants/capacityEconomy";
import { pacedBuildTurns, queuedUndeliveredUnitsTotal } from "@/lib/corporations/rules/capexPacing";
import {
  materialBuildOrderFromCost,
  toMaterialBuildOrderFields,
} from "@/lib/corporations/rules/materialCapex";
import {
  fragileReinvestmentPriority,
  extractionGrowthHeadroom,
} from "@/lib/turn/npp/fragileMarketSupply";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { operatorMay, operatorAllowsPlacement } from "@/lib/corporations/rules/operatorPolicy";
import {
  extractionDemandBoundUnits,
  isMarketSaturated,
} from "@/lib/turn/npp/rules/marketSaturation";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { existingPlantGrowthStep, existingPlantGrowthUnits } from "./rules/existingPlantGrowth";
import { computeV7ShortageScaling } from "@/lib/nppAutonomy/v7/rules/smarterCorporations";
import { sizeShortageGrowthFinance } from "@/lib/turn/npp/rules/shortageGrowthFinance";
import { growthEvidenceGate } from "./rules/growthEvidenceGate";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { floorUnitsToPlants } from "@/lib/corporations/wholePlants/rules";
import type { Corporation } from "@/lib/db/types";
import type { GroupDirection } from "@/lib/corporations/groups/managementTypes";
import type { CorporationManagementCohort } from "@/lib/corporations/balanceAudit/rules";
import type { StrategyLevers } from "@/lib/turn/npp/corpStrategy";
import type { OperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";

/** Chooses capacity reinvestments for held plants; returns the remaining cash. */
export function decideNppCapacityReinvestment({
  plants,
  corp,
  groupDirection,
  ctx,
  demandClaims,
  autopilot,
  autopilotCapexBudgetTurn,
  cashLocal,
  effectiveCashFloor,
  capacityCohort,
  rivalCount,
  cashToAnchor,
  capacityObservations,
  sectorProfits,
  operatingCorpType,
  primaryIndustryOnly,
  divestedSectorIds,
  stateControlled,
  cashRunCut,
  floorHold,
  placementSignals,
  priceRatioOf,
  levers,
  operator,
  toCorpLocal,
  nationalShare,
  commodityRatioFor,
  borrowAllowed,
  sectorEconomicToCorpLocal,
  totalIncome,
  constructionFinanceIntents,
  sectorUpdates,
  now,
  reinvestments,
}: {
  plants: NppPlantsContext | undefined;
  corp: Corporation;
  groupDirection: GroupDirection | undefined;
  ctx: NppCorpDecisionContext;
  demandClaims: NonNullable<NppCorpDecision["demandClaims"]>;
  autopilot: boolean;
  autopilotCapexBudgetTurn: number;
  cashLocal: number;
  effectiveCashFloor: number;
  capacityCohort: CorporationManagementCohort;
  rivalCount: (stateId: string, sectorType: string) => number;
  cashToAnchor: (amountLocal: number) => number;
  capacityObservations: CapacityDecisionObservation[];
  sectorProfits: SectorProfitInfo[];
  operatingCorpType:
    | "financial"
    | "media"
    | "manufacturing"
    | "chemical_industries"
    | "healthcare"
    | "retail"
    | "technology"
    | "energy"
    | "agriculture"
    | "real_estate"
    | "construction"
    | "defense"
    | "telecommunications"
    | "logistics"
    | "extraction";
  primaryIndustryOnly: boolean;
  divestedSectorIds: ObjectId[];
  stateControlled: ReadonlySet<string>;
  cashRunCut: boolean;
  floorHold: boolean;
  placementSignals: PlacementSignals | undefined;
  priceRatioOf: CommodityPriceRatioFn;
  levers: StrategyLevers;
  operator: OperatorPermissions;
  toCorpLocal: (amountAnchor: number) => number;
  nationalShare: (countryId: string, sectorType: CorporationType) => number;
  commodityRatioFor: (sector: CorporateSector, extraUnits: number) => number;
  borrowAllowed: boolean;
  sectorEconomicToCorpLocal: (amount: number, sector: CorporateSector) => number;
  totalIncome: number;
  constructionFinanceIntents: NonNullable<NppCorpDecision["constructionFinanceIntents"]>;
  sectorUpdates: NppCorpDecision["sectorUpdates"];
  now: Date;
  reinvestments: NonNullable<NppCorpDecision["reinvestments"]>;
}) {
  if (plants?.enabled && !isStateOwned(corp) && groupDirection?.allowInvestment !== false) {
    const candidates: ReinvestCandidate[] = [];
    // New sites have already used their share of this turn's growth budget.
    let autopilotCapexSpent = 0;
    // Unmet demand in a sector's bucket, net of capacity claimed against it. No
    // reading is no evidence of room.
    // A mine is read on the recipe it actually runs, so a coal mine is not
    // credited with a rare earth shortage.
    const measuredRoomOf = (sector: CorporateSector): number | null => {
      const measured = placementSignals?.unmetDemandUnitsOf?.(
        {
          stateId: sector.stateId,
          countryId: sector.countryId ?? corp.countryId,
          sectorType: sector.sectorType,
        },
        {
          aggregate: "mean",
          ...(sector.sectorType === "extraction" ? { strategyId: sector.strategyId ?? null } : {}),
        }
      );
      return measured == null ? null : Math.max(0, measured);
    };
    const unmetUnitsOf = (sector: CorporateSector): number => measuredRoomOf(sector) ?? 0;
    // Observation for one evaluated reinvestment candidate; see
    // capacityDecisionTelemetry. `readCashLocal` tracks the running balance so
    // unpriced gates observe cash headroom as current cash.
    const { observe: observeReinvestCandidate, observePriced: observePricedReinvestCandidate } =
      createReinvestCapacityObserver({
        cohort: capacityCohort,
        competitorCountOf: rivalCount,
        cashToAnchor,
        readCashLocal: () => cashLocal,
        localShareOf: (sector) => ctx.localShareOf?.(sector) ?? 0,
        push: (observation) => capacityObservations.push(observation),
      });

    for (const sp of sectorProfits) {
      const sector = sp.sector;
      if (!allowsNppIndustryInvestment(operatingCorpType, sector.sectorType, primaryIndustryOnly))
        continue;
      // Nothing built yet (a newborn founding, or a pre-flip sector still
      // awaiting its transition order): there is no capacity to maintain and no
      // fill telemetry to justify a build.
      const capitalStock = sector.capitalStock ?? 0;
      // Queue-array ceiling — see the constant for why this is not the
      // rationing dial.
      const queueDepth = sector.buildQueue?.length ?? 0;
      // (a) Is it selling what it makes? Persisted units telemetry only — no
      // telemetry means no evidence, and no evidence means no build.
      const produced = sector.producedUnits ?? 0;
      const sold = sector.soldUnits ?? 0;
      const fill =
        sector.sectorType === "extraction"
          ? wholeSellThrough(produced, sold)
          : gateFill(
              ctx.productFillStage,
              (sector.producerSettlement as { products?: ProductFillRow[] } | null | undefined)
                ?.products,
              produced,
              sold
            );
      // (b) Is there room in the market to absorb more output? The same unmet
      // demand the founding path sizes against.
      const sectorCountryId = sector.countryId ?? corp.countryId;
      // Pre-sizing gates in precedence order; the first rejection is observed
      // for the capacity funnel instead of silently skipped.
      const preSizingGate = evaluateReinvestPreSizingGate({
        divested: divestedSectorIds.includes(sector._id),
        mothballed: sector.mothballed === true,
        no_capacity: !(capitalStock > 0),
        queue_full: queueDepth >= NPP_REINVEST_MAX_QUEUE_DEPTH,
        no_telemetry: !(produced > 0),
        fill_below_min: produced > 0 && fill < NPP_REINVEST_MIN_FILL,
        state_controlled: stateControlled.has(bucketKey(sector.stateId, sector.sectorType)),
        property_unavailable: !!sector.forSale || hasProtectedConstructionProperty(sector),
        cash_cut_run: cashRunCut || (floorHold && !ctx.shortageGrowthFinance),
      });
      if (preSizingGate) {
        observeReinvestCandidate(preSizingGate, sector, 0, null);
        continue;
      }
      // Unmet demand bounds autopilot GROWTH and ranks candidates, never
      // REPLACEMENT: depreciation wears capacity out of a market that may be
      // fully served, and buying it back adds no world capacity.
      const unmetUnits = unmetUnitsOf(sector);

      // Sizing: replacement restores worn capacity; growth (below) is a
      // separate cash-and-demand decision that no longer reads targetGrowthRate.
      // fill = MIN_FILL ⇒ 0.5×, fill = 1 (sold out) ⇒ 1×. A sector that is only
      // just clearing its output gets a half-sized build, not zero: it still
      // has to replace what wore out.
      const fillScale =
        0.5 +
        0.5 *
          Math.min(1, Math.max(0, (fill - NPP_REINVEST_MIN_FILL) / (1 - NPP_REINVEST_MIN_FILL)));
      // Replacement is sized off the capacity the plant actually RUNS, not off
      // its nameplate. Under plants a sector's output is throughput- and
      // clearing-bound (measured median utilization 0.85 against 0.996 in the
      // capital arm), so the idle remainder is capacity the corp is already
      // paying IDLE_UPKEEP_FRACTION on for nothing — worth ~4.9 points of
      // margin at the A/B's median. Replacing the nameplate would buy that idle
      // share back every turn in perpetuity; replacing the RUN capacity lets it
      // depreciate away and the plant converges on the size it can actually
      // sell.
      // A funded world takes the settled capacity from the receipt.
      const productionCapacity =
        nppOperatingCapacityUnits(sector, ctx.fundedWorldEpoch) ?? capitalStock;
      const utilizationOfOwnedCapacity =
        productionCapacity > 0
          ? Math.max(0, Math.min(1, (sector.producedUnits ?? 0) / productionCapacity))
          : 0;
      const runUnits = capitalStock * utilizationOfOwnedCapacity;
      // ACCRUAL, not a per-turn slice. A build lands `CAPACITY_BUILD_TURNS`
      // turns after it is placed, and the queue ceiling can stop the corp
      // ordering for a stretch; sizing each order off the depreciation that has
      // accrued since the LAST order makes the capacity bought independent of
      // how often the corp got to order. Capped at one build cycle so a sector
      // that has never ordered (or whose queue just emptied after a long gap)
      // cannot place a giant catch-up build.
      const buildCycle = Math.max(1, CAPACITY_BUILD_TURNS(sector.sectorType));
      const lastOrderTurn = (sector.buildQueue ?? []).reduce(
        (latest, o) => (Number.isFinite(o.startTurn) ? Math.max(latest, o.startTurn) : latest),
        Number.NEGATIVE_INFINITY
      );
      const accrualTurns = Number.isFinite(lastOrderTurn)
        ? Math.min(buildCycle, Math.max(0, ctx.turn - lastOrderTurn))
        : 1;
      // Stranded-plant decay (supply-dislocation P1b): in a state whose own
      // market is deep-glut for this sector's outputs, replace only half of
      // what wears out. Full replacement held every misplaced plant at its
      // built size forever; half lets it shrink toward what its state can
      // absorb while a plant in a starved state replaces in full. Growth is
      // already state-tilted via targetGrowthRate (section 2a).
      // A mine is scored only on the resources its state holds, so a shortage
      // it cannot extract neither props up its replacement nor its growth.
      const statePriceRatioOf = depositAwarePriceRatioOf(
        sector.sectorType,
        sector.stateId,
        placementSignals,
        (commodity, cid) =>
          placementSignals?.statePriceRatioOf?.(commodity, sector.stateId) ??
          priceRatioOf(commodity, cid)
      );
      // A mine is also scored only on what its recipe sells: an oil and gas
      // well must not grow on a coal or rare earth shortage while crude sits
      // at the price floor (rules/plantOutputShortage).
      const stateShortage = plantShortageScore(sector, sectorCountryId, statePriceRatioOf);
      const peakStateShortage = plantPeakShortageScore(sector, sectorCountryId, statePriceRatioOf);
      const criticalShortage = peakStateShortage >= ESSENTIAL_SHORTAGE_SCORE;
      const interventionPriority = fragileReinvestmentPriority(
        sector,
        sectorCountryId,
        placementSignals,
        priceRatioOf,
        ctx.turn
      );
      const strandedDecayScale = stateShortage <= 0.85 ? 0.5 : 1;
      const accruedReplacementUnits =
        runUnits *
        CAPITAL_DEPRECIATION_PER_TURN *
        accrualTurns *
        fillScale *
        strandedDecayScale *
        NPP_REINVEST_AGGRESSION;
      // Two pending builds already cover this plant's current investment
      // cadence. Do not fill the larger storage-only queue with a tiny
      // replacement order every turn: those orders occupied all 20 slots in
      // chronic shortages and prevented the meaningful growth leg from ever
      // reopening. Replacement accrual catches up when a slot lands.
      const replacementUnits =
        queueDepth >= NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH ? 0 : accruedReplacementUnits;
      // GROWTH — build from nothing, sized by cash and demand, exactly as a
      // player tops up a plant with `buildCapacity`. Demand-side sectors have no
      // hard cap: their proven sell-through is the demand signal and the
      // affordability rail limits the order. Extraction
      // is different. Its physical market is the state's finite deposit, so the
      // deposit headroom signal gates and scales new growth. Without that second
      // gate a rare-earth price spike could make a mine keep adding capacity
      // after the state's geology was already exhausted; production was capped,
      // but the balance sheet and national sector mix kept inflating.
      const utilization = capitalStock > 0 ? runUnits / capitalStock : 0;
      const extractionHeadroom =
        sector.sectorType === "extraction"
          ? extractionGrowthHeadroom(sector, placementSignals, ctx.turn)
          : 1;
      // A mine grows only into demand: the deposit bounds the step, it never
      // justifies one. No demand signal wired leaves the deposit step alone.
      const mineUnmetUnits =
        sector.sectorType === "extraction" && placementSignals?.unmetDemandUnitsOf
          ? unmetUnits
          : null;
      // Growth is bounded by capacity IN FLIGHT, not by how many orders are
      // pending. The old gate counted orders, so two replacement-sized slices
      // (each ~0.05% of the plant, placed while growth was briefly ineligible)
      // shut growth out for a whole build cycle: on the live 1991 world 80% of
      // retail capacity, 87% of real estate and 58% of healthcare sat in plants
      // with a healthy fill and two trivial orders pending, in markets running
      // at 30% of demand. Two full-size growth orders is the in-flight ceiling.
      const pendingUnits = (sector.buildQueue ?? []).reduce(
        (sum, o) => sum + (Number.isFinite(o.unitsOrdered) ? Math.max(0, o.unitsOrdered) : 0),
        0
      );
      const groupSupplyStatus = ctx.groupSupplyNeeds
        ? evaluateGroupSupplySectorStatus(sector, ctx.groupSupplyNeeds, ctx.turn)
        : null;
      const groupShort = groupSupplyStatus?.hasDeficit === true;
      const groupSupplyPriority = groupSupplyStatus
        ? groupSupplyReinvestPriority(groupSupplyStatus)
        : 0;
      const canGrow =
        // Autopilot never grows on a shortage alone: the plant must already earn.
        (sp.isProfitable || (criticalShortage && !autopilot)) &&
        levers.allowGrowthCapex &&
        // Growth only: replacing worn capacity is upkeep, so a placement limit never stops it.
        operatorMay(operator, "grow") &&
        operatorAllowsPlacement(operator, sector.sectorType, sectorCountryId) &&
        !(ctx.retailExpansionPaused && sector.sectorType === "retail") &&
        (stateShortage > NPP_GROWTH_MIN_SHORTAGE || groupShort) &&
        // Utilization is measured on throttled output. In a critical shortage
        // the throttle, not demand, is what holds the run rate down, so the
        // gate would lock out exactly the capacity the market is missing.
        // A price-read shortage cannot override a cell whose incumbents the
        // throttle already holds deep under capacity (rules/marketSaturation).
        (utilization >= NPP_GROWTH_MIN_UTILIZATION ||
          ((criticalShortage || groupShort) &&
            !isMarketSaturated(placementSignals?.marketSaturationOf?.(sector)))) &&
        (sector.sectorType !== "extraction" ||
          (extractionHeadroom > 0 && (mineUnmetUnits === null || mineUnmetUnits > 0)));
      // Existing plants pay the same dominance-tolled list price as players.
      const growthShare = capitalStock > 0 ? (ctx.localShareOf?.(sector) ?? 0) : 0;
      const unitGrowthQuote = canGrow
        ? computeBuildCost({
            sectorType: sector.sectorType,
            units: 1,
            strategyId: sector.strategyId ?? null,
            year: plants.year,
            preset: plants.preset,
            eraUnitScale: plants.eraUnitScale,
            marketSharePercent: growthShare,
            nationalMarketSharePercent: nationalShare(sectorCountryId, sector.sectorType),
            primeRate: plants.primeRateOf(sectorCountryId),
            commodityDominanceRatio: commodityRatioFor(sector, 1),
            acumen: NEUTRAL_STAT,
            hostCostOfLivingIndex: plants.costOfLivingOf(sector.stateId),
            founding: false,
            buildPriceScale: plants.buildPriceScale,
            liveBomPriceIndex: plants.liveBomPriceIndexOf?.(sector.sectorType, sectorCountryId),
            liveBomShare: plants.capexLiveBomShare,
          })
        : null;
      const perUnitGrowthAnchor = unitGrowthQuote
        ? plants.materialCapexEnabled
          ? materialBuildOrderFromCost({
              sectorType: sector.sectorType,
              unitsOrdered: 1,
              plantUnits: plantSizeForSector(sector),
              buildTurns: 1,
              cost: unitGrowthQuote,
              livePrices: plants.livePricesOf?.(sectorCountryId),
              eraUnitScale: plants.eraUnitScale,
            }).costPaidAnchor
          : unitGrowthQuote.totalAnchor
        : 0;
      const perUnitGrowthLocal = unitGrowthQuote ? toCorpLocal(perUnitGrowthAnchor) : 0;
      // A firm behind a dominant sector leader deploys more of its surplus and
      // steps faster. The leader and healthy sectors read 1, so nothing slows.
      // Autopilot is a hands-off owner's money: no catch-up boost.
      const challengerPull = autopilot
        ? 1
        : Math.max(1, ctx.challengerBoostOf?.(sector.sectorType, corp._id.toString()) ?? 1);
      // Engine 7 (v7): break shortage stalls on sold-out unsaturated plants by
      // scaling existing-site growth steps and surplus deployment cleanly within
      // existing order and queue caps.
      const v7Shortage = ctx.engineSeven
        ? computeV7ShortageScaling({
            peakShortageScore: peakStateShortage,
            fillRate: fill,
            isSaturated: isMarketSaturated(placementSignals?.marketSaturationOf?.(sector)),
            autopilot,
            hasNoEnterableMarket: false,
          })
        : { active: false, stepMultiplier: 1, deployFractionBonus: 0 };
      const growthBudgetLocal = autopilot
        ? autopilotCapexBudgetTurn * AUTOPILOT_CAPEX_SIZING_SLACK
        : Math.max(0, cashLocal - effectiveCashFloor) *
          Math.min(1, NPP_GROWTH_DEPLOY_FRACTION * challengerPull + v7Shortage.deployFractionBonus);
      // Demand anchor: grow by at most this share of proven throughput a turn
      // (at least one unit for demand-side sectors), not the whole treasury
      // at once. Extraction growth is additionally scaled by finite deposit
      // headroom and never floors up to a facility when the deposit cannot
      // support one.
      const growthStepOfRun = autopilot
        ? AUTOPILOT_GROWTH_STEP_OF_RUN
        : Math.min(1, NPP_GROWTH_MAX_STEP_OF_RUN * challengerPull * v7Shortage.stepMultiplier);
      const growthStepUnits =
        sector.sectorType === "extraction"
          ? extractionDemandBoundUnits(
              Math.floor(runUnits * growthStepOfRun * extractionHeadroom),
              mineUnmetUnits
            )
          : existingPlantGrowthStep(runUnits, growthStepOfRun);
      const growthCapUnits = Math.min(
        growthStepUnits,
        Math.floor(
          growthStepUnits *
            (autopilot
              ? AUTOPILOT_MAX_INFLIGHT_GROWTH_STEPS
              : NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH) -
            pendingUnits
        )
      );
      // Existing-site top-ups use the player's one-unit minimum. Keep the
      // throughput step, in-flight ceiling and protected cash reserve; a full
      // facility minimum belongs to greenfield entry, not an operating plant.
      const affordableGrowthUnits =
        canGrow && perUnitGrowthLocal > 0
          ? Math.floor(
              Math.min(
                growthBudgetLocal / perUnitGrowthLocal,
                growthCapUnits,
                NPP_MAX_BUILD_UNITS_PER_ORDER
              )
            )
          : 0;
      let growthUnits = existingPlantGrowthUnits(affordableGrowthUnits, growthCapUnits);
      const sectorProfitPerTurnLocal = sectorEconomicToCorpLocal(sp.income, sector) / TURNS_PER_DAY;
      const shortageSizing =
        ctx.shortageGrowthFinance && !autopilot && borrowAllowed && canGrow && sp.isProfitable
          ? sizeShortageGrowthFinance(ctx.shortageGrowthFinance, sector, {
              sectorProfitLocal: sectorProfitPerTurnLocal,
              operatingCapacityUnits: productionCapacity,
              perUnitBuildCostLocal: perUnitGrowthLocal,
              stepCapUnits: Math.min(growthCapUnits, NPP_MAX_BUILD_UNITS_PER_ORDER),
              cashLocal,
              cashFloorLocal: effectiveCashFloor,
              floorHeld: plants?.holdExpansionAtCashFloor === true,
            })
          : null;
      if (shortageSizing) growthUnits = Math.max(growthUnits, shortageSizing.growthUnits);
      // Market-throttle and input-starvation evidence (rules/growthEvidenceGate)
      // refuse the growth leg; replacement of worn capacity still goes through.
      const evidenceGate =
        growthUnits > 0
          ? growthEvidenceGate(sector, { autopilot, fundedWorldEpoch: ctx.fundedWorldEpoch })
          : null;
      if (evidenceGate) {
        growthUnits = 0;
        observeReinvestCandidate(evidenceGate, sector, replacementUnits, null);
      }
      // Autopilot builds only where the plant already earns, the market has
      // room and the order repays itself; a refused growth leg still lets the
      // replacement leg through.
      let autopilotGate: ReturnType<typeof evaluateAutopilotGrowthGate> = null;
      if (autopilot && growthUnits > 0) {
        growthUnits = autopilotBoundGrowthUnits(growthUnits, unmetUnits);
        autopilotGate = evaluateAutopilotGrowthGate({
          sectorProfitLocal: sectorProfitPerTurnLocal,
          operatingCapacityUnits: productionCapacity,
          corpEarningsLocal: totalIncome / TURNS_PER_DAY,
          growthUnits,
          growthCostLocal: perUnitGrowthLocal * growthUnits,
          unmetDemandUnits: unmetUnits,
        });
        if (autopilotGate) {
          growthUnits = 0;
          // Recorded even when the replacement leg still places, so a refused
          // growth leg is never invisible in the capacity funnel.
          observeReinvestCandidate(autopilotGate, sector, replacementUnits, null);
        }
      }
      // The room-to-build gate every automatic build shares: no unmet demand
      // for the output, or none measured, means neither leg is ordered. A
      // growth leg sized on a measured shortage, or a computer-run plant facing
      // a critical unsaturated shortage, passes.
      const unsaturatedShortage =
        !autopilot &&
        peakStateShortage >= 1.15 &&
        !isMarketSaturated(placementSignals?.marketSaturationOf?.(sector));
      const criticalShortageOverride =
        !autopilot &&
        criticalShortage &&
        !isMarketSaturated(placementSignals?.marketSaturationOf?.(sector)) &&
        growthUnits > 0;
      const roomGate = evaluateAutoBuildRoomGate({
        roomUnits: measuredRoomOf(sector),
        demandLed: (shortageSizing != null && growthUnits > 0) || criticalShortageOverride,
      });
      if (roomGate) {
        growthUnits = 0;
        observeReinvestCandidate(roomGate, sector, replacementUnits, null);
      }
      // Keep replacement builds alive during an unsaturated shortage so worn
      // capacity does not erode while prices are elevated.
      const orderedReplacementUnits = roomGate && !unsaturatedShortage ? 0 : replacementUnits;
      const rawUnits = orderedReplacementUnits + growthUnits;
      // Whole plants: an NPP orders whole plants, at least one.
      const units =
        plants?.wholePlants && rawUnits > 0
          ? Math.max(
              plantSizeForSector(sector),
              floorUnitsToPlants(rawUnits, plantSizeForSector(sector))
            )
          : rawUnits;
      if (!(units > 0)) {
        if (!autopilotGate && !evidenceGate && !roomGate) {
          observeReinvestCandidate("below_minimum_order", sector, units, null);
        }
        continue;
      }

      candidates.push({
        sector,
        units,
        growthUnits,
        replacementUnits: orderedReplacementUnits,
        fill,
        unmetUnits,
        interventionPriority,
        groupShort,
        groupSupplyPriority,
        shortageGrowth: growthUnits > 0 ? shortageSizing?.shortageGrowth : undefined,
        ...(criticalShortageOverride ? { criticalShortageOverride: true } : {}),
      });
    }

    // The governed treatment first reallocates the existing build slot to a
    // critically short fragile market. Normal ranking then uses sell-through
    // and unmet demand, including the build size so replacement candidates differ.
    candidates.sort(
      (a, b) =>
        Number(groupDirection?.regions.includes(b.sector.stateId) ?? false) -
          Number(groupDirection?.regions.includes(a.sector.stateId) ?? false) ||
        (b.groupSupplyPriority ?? 0) - (a.groupSupplyPriority ?? 0) ||
        Number(b.groupShort === true) - Number(a.groupShort === true) ||
        Number(b.interventionPriority > 0) - Number(a.interventionPriority > 0) ||
        b.interventionPriority - a.interventionPriority ||
        b.fill * (b.unmetUnits + b.units) - a.fill * (a.unmetUnits + a.units)
    );

    let placed = 0;
    for (const candidate of candidates) {
      if (placed >= NPP_REINVEST_MAX_SECTORS_PER_TURN) break;
      // NPP growth shares the cell's per-turn budget of new capacity with every
      // other NPP order; replacement of worn capacity is never paced.
      if (!autopilot && candidate.growthUnits > 0 && placementSignals?.paceRoomUnitsOf) {
        const paceRoom = placementSignals.paceRoomUnitsOf(
          {
            stateId: candidate.sector.stateId,
            countryId: candidate.sector.countryId ?? corp.countryId,
            sectorType: candidate.sector.sectorType,
          },
          demandClaims,
          candidate.sector.sectorType === "extraction"
            ? { strategyId: candidate.sector.strategyId ?? null }
            : undefined
        );
        const plantUnits = plantSizeForSector(candidate.sector);
        const roomBelowOneWholePlant =
          plants?.wholePlants === true && plantUnits > 0 && paceRoom < plantUnits;
        if ((paceRoom > 0 && !roomBelowOneWholePlant) || !candidate.criticalShortageOverride) {
          const paced = pacedCandidate(candidate, {
            roomUnits: paceRoom,
            plantUnits,
            wholePlants: plants?.wholePlants === true,
          });
          candidate.growthUnits = paced.growthUnits;
          candidate.units = paced.units;
          if (!(candidate.units > 0)) {
            observeReinvestCandidate("below_minimum_order", candidate.sector, 0, null);
            continue;
          }
        }
      }
      const { sector, units } = candidate;

      // Price on the harsher of local footprint and national sector share.
      const capitalStock = sector.capitalStock ?? 0;
      const marketSharePercent = capitalStock > 0 ? (ctx.localShareOf?.(sector) ?? 0) : 0;

      // Keep the breakdown for capacity-decision telemetry.
      const sectorCountryId = sector.countryId ?? corp.countryId;
      const plantUnits = plantSizeForSector(sector);
      const livePrices = plants.materialCapexEnabled
        ? plants.livePricesOf?.(sectorCountryId)
        : undefined;
      const baseBuildTurns = Math.max(1, CAPACITY_BUILD_TURNS(sector.sectorType));
      const reinvestPrice = computeBuildCost({
        sectorType: sector.sectorType,
        units,
        strategyId: sector.strategyId ?? null,
        year: plants.year,
        preset: plants.preset,
        eraUnitScale: plants.eraUnitScale,
        marketSharePercent,
        nationalMarketSharePercent: nationalShare(sectorCountryId, sector.sectorType),
        // Replacement units re-lay capacity that is wearing out; only the
        // growth part raises the firm's potential output.
        commodityDominanceRatio: commodityRatioFor(sector, candidate.growthUnits),
        primeRate: plants.primeRateOf(sectorCountryId),
        // An NPP CEO is an NPP, not a Character — no Business Acumen to read.
        acumen: NEUTRAL_STAT,
        hostCostOfLivingIndex: plants.costOfLivingOf(sector.stateId),
        // NOT a founding build: this plant already exists, so the founding
        // discount does not apply. An NPP topping up capacity pays the same
        // list price a player pays through `buildCapacity`.
        founding: false,
        buildPriceScale: plants.buildPriceScale,
        liveBomPriceIndex: plants.liveBomPriceIndexOf?.(sector.sectorType, sectorCountryId),
        liveBomShare: plants.capexLiveBomShare,
      });
      const initialMaterialInit = plants.materialCapexEnabled
        ? materialBuildOrderFromCost({
            sectorType: sector.sectorType,
            unitsOrdered: units,
            plantUnits,
            buildTurns: baseBuildTurns,
            cost: reinvestPrice,
            livePrices,
            eraUnitScale: plants.eraUnitScale,
          })
        : null;
      const costAnchor = initialMaterialInit
        ? initialMaterialInit.costPaidAnchor
        : reinvestPrice.totalAnchor;
      const costLocal = toCorpLocal(costAnchor);

      // Affordability. Nobody builds free — this is also the SOE capex
      // discipline: a state enterprise pays cash for its builds like anyone
      // else, and the CIP it creates is what the remittance pass amortizes
      // (CAPEX_AMORTIZATION_PER_TURN) instead of being swept to the treasury.
      //
      // Two rails, because the two legs are different decisions. A build with a
      // GROWTH leg is a discretionary bet and faces the same entry floor the
      // founding path uses. A REPLACEMENT-ONLY build is maintenance, rationed
      // as a share of cash (see NPP_REINVEST_MAINTENANCE_CASH_SHARE).
      // A zero or negative charge is not a buildable quote: observe it as a
      // sizing rejection, the same outcome as sizing to non-positive units.
      if (!(costLocal > 0)) {
        observeReinvestCandidate("below_minimum_order", sector, units, null);
        continue;
      }
      // Autopilot's per-turn capex ceiling, shared by every growth order in
      // ranking order. A refused order frees the budget for the next candidate.
      if (
        autopilot &&
        candidate.growthUnits > 0 &&
        autopilotCapexSpent + costLocal > autopilotCapexBudgetTurn
      ) {
        observePricedReinvestCandidate(
          "autopilot_capex_cap",
          sector,
          units,
          costAnchor,
          reinvestPrice.dominanceMultiplier,
          cashToAnchor(cashLocal)
        );
        continue;
      }
      const affordable =
        candidate.growthUnits > 0
          ? cashLocal - costLocal >= effectiveCashFloor
          : costLocal <= Math.max(0, cashLocal) * NPP_REINVEST_MAINTENANCE_CASH_SHARE &&
            cashLocal - costLocal > 0;
      let effectiveUnits = units;
      let effectivePrice = reinvestPrice;
      let effectiveCostAnchor = costAnchor;
      let effectiveMaterialBudgetAnchor = initialMaterialInit
        ? initialMaterialInit.materialBudgetAnchor
        : reinvestPrice.materialCostAnchor;
      let effectiveCostLocal = costLocal;
      let effectiveAffordable = affordable;
      // When borrowing is unavailable (or not queued), shrink an oversized
      // cash build down to what surplus cash actually covers instead of
      // dropping the whole build after dominance or whole-plant rounding.
      if (!effectiveAffordable && !borrowAllowed && candidate.growthUnits > 0) {
        const cashRoomLocal = Math.max(0, cashLocal - effectiveCashFloor);
        const unitCostLocal = effectiveUnits > 0 ? effectiveCostLocal / effectiveUnits : 0;
        if (cashRoomLocal > 0 && unitCostLocal > 0) {
          const rawFit = Math.floor(cashRoomLocal / unitCostLocal);
          const fitUnits = plants?.wholePlants
            ? floorUnitsToPlants(rawFit, plantSizeForSector(sector))
            : rawFit;
          if (fitUnits > 0 && fitUnits < effectiveUnits) {
            const fitPrice = computeBuildCost({
              sectorType: sector.sectorType,
              units: fitUnits,
              strategyId: sector.strategyId ?? null,
              year: plants.year,
              preset: plants.preset,
              eraUnitScale: plants.eraUnitScale,
              marketSharePercent,
              nationalMarketSharePercent: nationalShare(sectorCountryId, sector.sectorType),
              commodityDominanceRatio: commodityRatioFor(
                sector,
                Math.max(0, fitUnits - (candidate.replacementUnits ?? 0))
              ),
              primeRate: plants.primeRateOf(sectorCountryId),
              acumen: NEUTRAL_STAT,
              hostCostOfLivingIndex: plants.costOfLivingOf(sector.stateId),
              founding: false,
              buildPriceScale: plants.buildPriceScale,
              liveBomPriceIndex: plants.liveBomPriceIndexOf?.(sector.sectorType, sectorCountryId),
              liveBomShare: plants.capexLiveBomShare,
            });
            const fitMaterialInit = plants.materialCapexEnabled
              ? materialBuildOrderFromCost({
                  sectorType: sector.sectorType,
                  unitsOrdered: fitUnits,
                  plantUnits,
                  buildTurns: baseBuildTurns,
                  cost: fitPrice,
                  livePrices,
                  eraUnitScale: plants.eraUnitScale,
                })
              : null;
            const fitCostAnchor = fitMaterialInit
              ? fitMaterialInit.costPaidAnchor
              : fitPrice.totalAnchor;
            const fitCostLocal = toCorpLocal(fitCostAnchor);
            if (
              fitCostLocal > 0 &&
              cashLocal - fitCostLocal >= effectiveCashFloor &&
              (!autopilot || autopilotCapexSpent + fitCostLocal <= autopilotCapexBudgetTurn)
            ) {
              effectiveUnits = fitUnits;
              effectivePrice = fitPrice;
              effectiveCostAnchor = fitCostAnchor;
              effectiveMaterialBudgetAnchor = fitMaterialInit
                ? fitMaterialInit.materialBudgetAnchor
                : fitPrice.materialCostAnchor;
              effectiveCostLocal = fitCostLocal;
              effectiveAffordable = true;
            }
          }
        }
      }
      const buildTurns = pacedBuildTurns({
        baseTurns: baseBuildTurns,
        unitsOrdered: effectiveUnits,
        plantUnits,
        queuedUndeliveredUnits: queuedUndeliveredUnitsTotal(sector.buildQueue, ctx.turn),
      });
      if (!effectiveAffordable) {
        const cashContributionLimitLocal =
          candidate.growthUnits > 0
            ? Math.max(0, cashLocal - effectiveCashFloor)
            : Math.max(0, Math.min(cashLocal, cashLocal * NPP_REINVEST_MAINTENANCE_CASH_SHARE));
        // Bank-financed builds stay on calendar delivery in Phase 2 (no material escrow buffer).
        const financedOrder: SectorBuildOrder = {
          unitsOrdered: effectiveUnits,
          strategyId: sector.strategyId ?? null,
          costPaidAnchor: effectivePrice.totalAnchor,
          materialBudgetAnchor: effectivePrice.materialCostAnchor,
          startTurn: ctx.turn,
          onlineTurn: ctx.turn + buildTurns,
          smooth: true,
          deliveryBaseFraction: 0,
          ...(plants?.wholePlants ? { plantUnits } : {}),
        };
        const financedCostLocal = toCorpLocal(effectivePrice.totalAnchor);
        // An operator barred from borrowing never queues a financing request.
        const cappedGrowth = autopilot && candidate.growthUnits > 0;
        if (
          borrowAllowed &&
          (!cappedGrowth || autopilotCapexSpent + financedCostLocal <= autopilotCapexBudgetTurn)
        ) {
          if (cappedGrowth) autopilotCapexSpent += financedCostLocal;
          constructionFinanceIntents.push({
            sector,
            order: financedOrder,
            costLocal: financedCostLocal,
            cashContributionLimitLocal,
            growthUnits: candidate.growthUnits,
            priority: candidate.interventionPriority,
            fill: candidate.fill,
            shortageGrowth: candidate.growthUnits > 0 ? candidate.shortageGrowth : undefined,
          });
        }
        observePricedReinvestCandidate(
          "insufficient_cash",
          sector,
          effectiveUnits,
          effectiveCostAnchor,
          reinvestPrice.dominanceMultiplier,
          cashToAnchor(cashLocal - effectiveCostLocal)
        );
        continue;
      }
      const finalMaterialInit = plants.materialCapexEnabled
        ? materialBuildOrderFromCost({
            sectorType: sector.sectorType,
            unitsOrdered: effectiveUnits,
            plantUnits,
            buildTurns,
            cost: effectivePrice,
            livePrices,
            eraUnitScale: plants.eraUnitScale,
          })
        : null;
      const order: SectorBuildOrder = {
        unitsOrdered: effectiveUnits,
        strategyId: sector.strategyId ?? null,
        costPaidAnchor: finalMaterialInit ? finalMaterialInit.costPaidAnchor : effectiveCostAnchor,
        materialBudgetAnchor: finalMaterialInit
          ? finalMaterialInit.materialBudgetAnchor
          : effectiveMaterialBudgetAnchor,
        startTurn: ctx.turn,
        onlineTurn: ctx.turn + buildTurns,
        smooth: true,
        deliveryBaseFraction: 0,
        ...(plants?.wholePlants ? { plantUnits } : {}),
        ...(finalMaterialInit ? toMaterialBuildOrderFields(finalMaterialInit) : {}),
      };

      // ─── The queue write is a DELTA, never a whole-array `$set` ───────────
      //
      // `sector.buildQueue` is a snapshot read at the top of this turn phase.
      // A `$set` of the recomputed array would land AFTER `sectorTurn`'s own
      // `$pull` of the orders that completed this turn (bulkWrite is ordered,
      // and the NPP ops are appended last), resurrecting every landed order —
      // the capacity would be delivered again on the next tick. It would also
      // erase any order a player CEO placed during the phase. `$push` touches
      // only what this decision actually owns, and composes with both.
      // Same rule, same reason as `sectorTurn`'s C4 note.
      sectorUpdates.push({
        filter: {
          _id: sector._id,
          corporationId: corp._id,
          ...unprotectedConstructionPropertyFilter(),
        },
        update: {
          $set: { updatedAt: now },
          $push: { buildQueue: order },
        },
      });
      // Growth capacity is claimed against the bucket's unmet demand so later
      // corporations this pass read the market net of it; replacement claims
      // nothing.
      const effectiveGrowthUnits = Math.max(
        0,
        Math.min(candidate.growthUnits, effectiveUnits - (candidate.replacementUnits ?? 0))
      );
      if (effectiveGrowthUnits > 0) {
        demandClaims.push({
          stateId: sector.stateId,
          countryId: sector.countryId ?? corp.countryId,
          sectorType: sector.sectorType,
          units: effectiveGrowthUnits,
          ...(sector.sectorType === "extraction" ? { strategyId: sector.strategyId ?? null } : {}),
        });
      }
      cashLocal -= effectiveCostLocal;
      autopilotCapexSpent += effectiveCostLocal;
      reinvestments.push({
        sectorId: sector._id,
        sectorType: sector.sectorType,
        units: effectiveUnits,
        costAnchor: effectiveCostAnchor,
        costLocal: effectiveCostLocal,
        onlineTurn: order.onlineTurn,
      });
      // Observed after the spend: cash headroom is cash after the charged
      // cost, the same post-cost figure the player path records.
      observePricedReinvestCandidate(
        "placed",
        sector,
        effectiveUnits,
        effectiveCostAnchor,
        reinvestPrice.dominanceMultiplier,
        cashToAnchor(cashLocal)
      );
      placed += 1;
    }
  }
  return { cashLocal };
}
