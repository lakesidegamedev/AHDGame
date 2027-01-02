/** The plants section of the sector detail view. */
import { storeLedgerView } from "@/lib/stores/rules/storeLedgerView";
import { buildStockStoreLedgerView } from "@/lib/stores/rules/stock/liveAdapter";
import type { PlantIdleCause, SectorPlantsSection, PlantBuildOrderView } from "./sectorPlantsTypes";
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import type { CommodityType } from "@/lib/constants/commodities";
import { SOLD_OUT_FILL } from "@/lib/turn/corporation/rules/demandThrottle";
import { type OperatingSectorType, TURNS_PER_DAY } from "@/lib/constants/corporations";
import {
  type GovernorGlide,
  governorAnchorTurn,
  CAPITAL_DEPRECIATION_PER_TURN,
} from "@/lib/market/capital";
import {
  type CommodityTollModel,
  worstTollRatioForOrder,
} from "@/lib/corporations/rules/commodityDominanceRamp";
import type { RetoolHint } from "@/lib/corporations/retoolHint";
import {
  type PlantAccountInput,
  plantAccountTotals,
} from "@/lib/corporations/rules/plantAccountTotals";
import type { PolicyStackRow } from "@/lib/corporations/plantsPnlBasis";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import { plantRetirementQuote } from "@/lib/corporations/rules/plantRetirement";
import { settledProductSales } from "@/lib/corporations/rules/settledProductSales";
import { fundedSaleRecord } from "@/lib/corporations/rules/fundedSaleRecord";
import { strandedWarning } from "@/lib/corporations/rules/strandedWarning";
import { ownSiteDeliveries } from "@/lib/corporations/ownSiteDeliveries";
import {
  activeCapacityFraction,
  investmentWithheldReason,
} from "@/lib/corporations/investment/rules";
import { STRIKE_REVENUE_THROTTLE } from "@/lib/labour/strikes";
import { unitsSoldShare } from "@/lib/corporations/fundedClearingReading";
import {
  deliveredFraction,
  resolveBuildSettledTurn,
  steadyUnitsPerTurn,
  nextArrivalTurn,
  queueUndeliveredCost,
} from "@/lib/corporations/buildDelivery";
import {
  computeBuildCost,
  foundingBuildMultiplier,
  MOTHBALL_UPKEEP_FRACTION,
  IDLE_UPKEEP_FRACTION,
  techBuildTurns,
  CAPACITY_BUILD_TURNS,
  laborIntensity,
} from "@/lib/constants/capacityEconomy";
import { idleUpkeepUnitPrice } from "@/lib/corporations/physicalPnl";
import { sectorOutputCommodities } from "@/lib/corporations/commodityDominanceContext";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  inManualRestartGrace,
  manualRestartGraceEndsTurn,
} from "@/lib/turn/npp/nppCorporationTuning";
import { IDLE_RETIRE_GRACE_TURNS } from "@/lib/turn/corporation/rules/idleCapacityRetirement";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import {
  CAPEX_ESCROW_BUFFER_RATE,
  isMaterialBuildOrder,
  materialBuildOrderFromCost,
} from "@/lib/corporations/rules/materialCapex";
import { buildCapexBomPreview, sectorBomLivePriceIndex } from "@/lib/corporations/rules/capexBom";
import { queuedUndeliveredUnitsTotal } from "@/lib/corporations/rules/capexPacing";

import { fundedIdleWeights, type IdleWeight } from "./sectorFundedIdle";
export { fundedIdleWeights, type IdleWeight } from "./sectorFundedIdle";

// ─── Plants tier (marketSystemMode >= "plants") ──────────────────────────────

/**
 * Build the plants-tier section. Pure: every DB-derived input is passed in, so
 * this is directly testable and adds no read to the sector-detail query beyond
 * the prime rate the caller already has to resolve.
 */
export function buildSectorPlantsSection(args: {
  /** Sector currency per anchor, for receipts stored in anchor (store ledger). Absent = 1. */
  localPerAnchor?: number;
  sector: CorporateSector;
  sectorType: OperatingSectorType;
  currentTurn: number;
  currentYear: number;
  governorCap: number;
  governorRampTurns: number;
  /** World flip turn the governor ramp anchors to (see `MarketContext`). */
  worldGovernorAnchorTurn?: number | null;
  governorGlideEndTurn?: number | null;
  governorGlide?: GovernorGlide | null;
  marketSharePercent: number;
  /** Corporation's aggregate share of the host country's sector market. */
  nationalMarketSharePercent?: number;
  /**
   * Rival corps in this (state, type) cell — scales the dominance build toll.
   * Null when the caller could not resolve it, which prices at the full toll.
   */
  competitorCount: number | null;
  primeRate: number;
  ceoAcumen: number;
  hostCostOfLivingIndex: number | null;
  techGrowthCostMultiplier: number;
  /** Tech dominance shield (cuts the dominance build toll). Optional for older fixtures. */
  techDominanceShield?: number;
  /** `gameConfig.plantBuildPriceScale`, resolved. Absent = shipped default. */
  buildPriceScale?: number;
  /** Combined federal x state capexBuildCostMult law lever (defaults to 1). */
  lawCapexBuildCostMult?: number;
  /** Active share in `[0, 1]` of the 24-turn live BOM build pricing ramp. */
  liveBomShare?: number;
  /** Phase 2 material-gated capex active (`gameConfig.materialCapexStage >= 1`). */
  materialCapexEnabled?: boolean;
  /** Host-market live commodity prices for BOM quoting and itemized preview. */
  livePrices?: Partial<Record<CommodityType, number>>;
  /**
   * Commodity-level toll inputs (see `commodityTollModels`): the firm's potential
   * output of each commodity this sector makes against world demand. Empty or
   * absent when nothing is measurable.
   */
  commodityTollModels?: CommodityTollModel[];
  /** The world's era unit-basis scale (`getEraUnitScale(preset)`). */
  eraUnitScale: number;
  preset?: string;
  corpCapitalAnchor: number;
  /** Expansion appetite; automatic sizing uses measuredDemandGapUnits. */
  demandGapUnits?: number;
  measuredDemandGapUnits?: number | null;
  buildDemand?: import("@/lib/corporations/rules/fundedBuildDemand").BuildDemandRow[];
  buildDemandTurn?: number;
  strategyBuildRoom?: Record<string, number | null>;
  /** Strategy suggestion when the plant's valuable output is oversupplied (computeRetoolHint). */
  retoolHint?: RetoolHint | null;
  workers: number;
  /** ₳/day, all on the same basis as `sector.revenue` normalized to ₳. */
  money: PlantAccountInput;
  /**
   * The modifier stack behind `pnl.policyAnchor`, already in money. Empty when
   * there is no stack to explain. Built by `buildPolicyStackRows` from the same
   * rows the corporation page's margin drilldown shows, so the two agree.
   */
  policyStack?: PolicyStackRow[];
  /** Regulatory burden in margin-pp equivalent (dominance). */
  regulatoryBurdenPp: number;
  /** Active-crisis margin penalty in pp (negative). */
  crisisMarginPenaltyPp: number;
  /** The corporation runs on owner-enabled autopilot. */
  autopilotEnabled?: boolean;
  /** True when this extraction sector is clamped by its state's deposits. */
  depositBound: boolean;
  /** True when at least one output produced by this sector is storable in warehouse inventory. */
  hasStorableOutput?: boolean;
  /**
   * C9: `SECTOR_FX_SPREAD` when the corp's currency differs from the host
   * country's, else 0. Resolved by the caller (which knows both currencies) and
   * passed in so this builder stays pure.
   */
  fxSpreadRate: number;
  investment?: SectorPlantsSection["investment"];
  /** `gameState.buildDeliverySettledTurn`: fallback when the sector has no stamp. */
  worldBuildSettledTurn?: number | null;
}): SectorPlantsSection {
  const {
    sector,
    sectorType,
    currentTurn,
    worldBuildSettledTurn,
    currentYear,
    governorCap,
    governorRampTurns,
    marketSharePercent,
    nationalMarketSharePercent = 0,
    competitorCount,
    primeRate,
    ceoAcumen,
    hostCostOfLivingIndex,
    techGrowthCostMultiplier,
    techDominanceShield = 0,
    buildPriceScale,
    eraUnitScale,
    preset,
    corpCapitalAnchor,
    demandGapUnits = 0,
    retoolHint = null,
    workers,
    money,
    regulatoryBurdenPp,
    crisisMarginPenaltyPp,
    autopilotEnabled = false,
  } = args;

  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const nonNeg = (v: number) => (v > 0 ? v : 0);

  const capacityUnits = num(sector.operatingCapacityUnits ?? sector.capitalStock);
  const plantCount =
    Number.isInteger(sector.plantCount) && (sector.plantCount ?? 0) >= 0
      ? (sector.plantCount as number)
      : seedPlantLedger(sector, sector.capitalStock).plantCount;
  const producedUnits = num(sector.producedUnits);
  const soldUnits = num(sector.soldUnits);
  const mothballed = sector.mothballed === true;

  // Output handed free to the company's own sites is used, not unsold: a Kanto plant that fed its owner's US mines read "75 units went
  // unsold, the market is oversupplied" on a fully used turn.
  // The funded settlement, when it is the plant's latest sales record. Every
  // sales figure below comes from it when present; the legacy market fields are
  // read only for a plant with no funded record, and labelled as an estimate.
  const fundedRecord = fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn);
  const salesTurn = fundedRecord?.turn ?? currentTurn;
  const ownSite = ownSiteDeliveries(fundedRecord ?? sector.producerSettlement, salesTurn);
  const settledOfferedPerTurn = num(fundedRecord?.offeredUnits);
  const settledSoldPerTurn = num(fundedRecord?.soldUnits);
  const settledOwnPerTurn = ownSite?.units ?? 0;
  const settledOffer =
    fundedRecord && settledOfferedPerTurn != null && settledSoldPerTurn != null
      ? {
          turn: fundedRecord.turn,
          offered: settledOfferedPerTurn * TURNS_PER_DAY,
          sold: settledSoldPerTurn * TURNS_PER_DAY,
          ownSites: settledOwnPerTurn * TURNS_PER_DAY,
          unsold:
            nonNeg(settledOfferedPerTurn - settledSoldPerTurn - settledOwnPerTurn) * TURNS_PER_DAY,
        }
      : undefined;
  const storeReceipt = sector.producerSettlement?.store ? sector.producerSettlement : null;
  const storeView = storeReceipt?.store
    ? storeLedgerView({
        turn: storeReceipt.turn,
        turnsPerDay: TURNS_PER_DAY,
        ...(args.localPerAnchor != null ? { localPerAnchor: args.localPerAnchor } : {}),
        receipt: {
          store: storeReceipt.store,
          profit: storeReceipt.profit,
          labourPaid: storeReceipt.labourPaid,
          otherOperatingPaid: storeReceipt.otherOperatingPaid,
          inputsConsumed: storeReceipt.inputsConsumed,
          producedUnits: storeReceipt.producedUnits,
          offeredUnits: storeReceipt.offeredUnits,
        },
      })
    : null;
  const stockStoreLedger = sector.retailStockState?.lastLedger
    ? buildStockStoreLedgerView({
        turn: sector.retailStockState.turn,
        turnsPerDay: TURNS_PER_DAY,
        ...(args.localPerAnchor != null ? { localPerAnchor: args.localPerAnchor } : {}),
        ledger: sector.retailStockState.lastLedger,
      })
    : null;
  const ownSiteShare = ownSite?.share ?? 0;
  const ownSiteUnits = producedUnits != null ? nonNeg(producedUnits * ownSiteShare) : null;
  const unsoldUnits =
    producedUnits != null && soldUnits != null
      ? nonNeg(producedUnits - soldUnits - (ownSiteUnits ?? 0))
      : null;
  const idleUnits =
    capacityUnits != null && producedUnits != null ? nonNeg(capacityUnits - producedUnits) : null;
  // A settled receipt gives the one sector-level figure: units sold over units
  // offered, the same share the sector list and the money panel print.
  const legacyFillRate =
    producedUnits != null && producedUnits > 0 && soldUnits != null
      ? Math.min(1, nonNeg(soldUnits) / producedUnits)
      : null;
  const fillRate =
    (settledOffer ? unitsSoldShare(settledOffer.offered, settledOffer.sold) : null) ??
    legacyFillRate;

  // Buyers' room is reported against the plant that would receive the build.
  // A sector its own demand throttle held back last turn already has idle
  // capacity that reaches the market first, so its room to build is 0.
  const ownThrottle = num(sector.demandThrottleFactor);
  const roomHeldByOwnIdle = !mothballed && ownThrottle != null && ownThrottle < 0.999;

  // ─── Idle attribution ──────────────────────────────────────────────────────
  // Every leg the engine applied is a factor in (0, 1]; its loss weight is
  // 1 − factor. The named weights, including the persisted demand throttle,
  // are scaled to fit inside the ACTUAL idle share and any remainder becomes
  // "other", so the meter reconciles exactly rather than asserting a
  // decomposition the engine did not produce.
  const activeFraction = activeCapacityFraction(sector);
  const idleCauses: PlantIdleCause[] = [];
  if (mothballed && capacityUnits != null && capacityUnits > 0) {
    idleCauses.push({ cause: "mothballed", units: capacityUnits });
  } else if (idleUnits != null && idleUnits > 0 && capacityUnits && capacityUnits > 0) {
    const coldUnits = Math.min(idleUnits, capacityUnits * (1 - activeFraction));
    if (coldUnits > 0) idleCauses.push({ cause: "mothballed", units: coldUnits });
    const idleShare = (idleUnits - coldUnits) / capacityUnits;
    const weights: IdleWeight[] = [];
    const geologyUtilization =
      sector.sectorType === "extraction" ? num(sector.capacityUtilization) : null;
    const bindingResource =
      sector.sectorType === "extraction" ? (sector.capacityBindingResource ?? null) : null;
    const funded = fundedIdleWeights(
      sector.producerSettlement,
      currentTurn,
      geologyUtilization,
      bindingResource
    );
    if (funded) {
      weights.push(...funded);
    } else {
      const throughput = num(sector.throughputFactor);
      if (throughput != null && throughput < 1) {
        const bound = sector.throughputBindingInput;
        weights.push({
          cause: "inputs",
          w: 1 - Math.max(0, throughput),
          ...(bound ? { heldInput: COMMODITY_LABELS[bound as CommodityType] ?? bound } : {}),
        });
      }
      const demandThrottle = num(sector.demandThrottleFactor);
      if (demandThrottle != null && demandThrottle < 1) {
        const cause = fillRate != null && fillRate >= SOLD_OUT_FILL ? "ramping" : "demand";
        weights.push({ cause, w: 1 - Math.max(0, demandThrottle) });
      }
      if (bindingResource && geologyUtilization != null && geologyUtilization < 1) {
        weights.push({
          cause: "deposits",
          w: 1 - Math.max(0, geologyUtilization),
          heldInput: COMMODITY_LABELS[bindingResource as CommodityType] ?? bindingResource,
        });
      }
    }
    if (sector.strikeStartedAtTurn != null) {
      weights.push({ cause: "strike", w: 1 - STRIKE_REVENUE_THROTTLE });
    }
    if (crisisMarginPenaltyPp < 0) {
      // No persisted physical-crisis factor exists; the margin penalty's
      // magnitude is the only honest proxy for how hard the disaster bit.
      weights.push({ cause: "disaster", w: Math.min(1, Math.abs(crisisMarginPenaltyPp) / 100) });
    }
    if ((sector.productionPolicyLevel ?? 0) < 0) {
      weights.push({
        cause: "policy",
        w: Math.min(1, Math.abs(sector.productionPolicyLevel ?? 0) / 10),
      });
    }
    const staffing = num(sector.labourStaffingFactor);
    if (staffing != null && staffing < 1) {
      weights.push({ cause: "staffing", w: 1 - Math.max(0, staffing) });
    }
    // Named weights are scaled to fit the actual idle share; any remainder
    // stays under "other" rather than fabricating a quantity.
    const sumW = weights.reduce((s, x) => s + x.w, 0);
    const scale = sumW > 0 ? Math.min(1, idleShare / sumW) : 0;
    let attributed = coldUnits;
    for (const { cause, w, heldInput } of weights) {
      const units = w * scale * capacityUnits;
      if (units <= 0) continue;
      attributed += units;
      idleCauses.push({ cause, units, ...(heldInput ? { heldInput } : {}) });
    }
    const leftover = nonNeg(idleUnits - attributed);
    if (leftover > 0.0001) idleCauses.push({ cause: "other", units: leftover });
  }

  // ─── Build queue ──────────────────────────────────────────────────────────
  const rawQueue: SectorBuildOrder[] = Array.isArray(sector.buildQueue) ? sector.buildQueue : [];
  const settledTurn = resolveBuildSettledTurn(
    currentTurn,
    sector.buildDeliverySettledTurn,
    worldBuildSettledTurn
  );
  const buildQueue: PlantBuildOrderView[] = rawQueue.map((o, orderIndex) => {
    // `progress` is the share of capacity actually DELIVERED so far: a linear
    // ramp for a smooth order, a step (0 then 1) for a legacy all-at-once order.
    // Capped at the settled stamp: when the corporation turn is behind, the
    // schedule has not actually landed capacity yet.
    const delivered = deliveredFraction(o, Math.min(currentTurn, settledTurn));
    return {
      orderIndex,
      unitsOrdered: o.unitsOrdered,
      unitsDelivered: o.unitsOrdered * delivered,
      ...(typeof o.plantUnits === "number" && Number.isFinite(o.plantUnits) && o.plantUnits > 0
        ? { plantUnits: o.plantUnits }
        : {}),
      smooth: o.smooth === true,
      unitsPerTurn: steadyUnitsPerTurn(o, currentTurn),
      nextArrivalTurn: nextArrivalTurn(o, currentTurn),
      costPaidAnchor: o.costPaidAnchor,
      startTurn: o.startTurn,
      onlineTurn: o.onlineTurn,
      accelerated: o.accelerated === true,
      acceleratedFromTurn: o.accelerated === true ? (num(o.acceleratedFromTurn) ?? null) : null,
      turnsRemaining: nonNeg(o.onlineTurn - currentTurn),
      progress: delivered,
      ...(isMaterialBuildOrder(o)
        ? {
            capexMode: "material_v1" as const,
            escrowAnchor: nonNeg(num(o.escrowAnchor) ?? 0),
            initialEscrowAnchor: nonNeg(num(o.initialEscrowAnchor) ?? 0),
            spentOnMaterialsAnchor: nonNeg(num(o.spentOnMaterialsAnchor) ?? 0),
            awaitingFunding: o.awaitingFunding === true,
            bottleneckCommodity: o.bottleneckCommodity ?? null,
            bomTotal: o.bomTotal ?? {},
            bomDelivered: o.bomDelivered ?? {},
          }
        : {}),
    };
  });

  // ─── Governor ("market support") ──────────────────────────────────────────
  const plantsStartTurn =
    governorAnchorTurn(
      num(sector.plantsStartTurn),
      args.worldGovernorAnchorTurn,
      args.governorGlide
    ) ?? null;
  const ownTurnsRemaining =
    plantsStartTurn != null
      ? nonNeg(plantsStartTurn + governorRampTurns - currentTurn)
      : governorRampTurns;
  const governorTurnsRemaining =
    args.governorGlideEndTurn != null
      ? Math.min(ownTurnsRemaining, nonNeg(args.governorGlideEndTurn - currentTurn))
      : ownTurnsRemaining;

  // ─── Build quote ──────────────────────────────────────────────────────────
  const tollModels = args.commodityTollModels ?? [];
  const materialCapexEnabled = args.materialCapexEnabled === true;
  const liveBomShare = args.liveBomShare ?? 0;
  const liveBomPriceIndex = sectorBomLivePriceIndex(sectorType, args.livePrices, eraUnitScale);
  const oneUnitInputs = {
    sectorType,
    units: 1,
    // Must match what `buildCapacity` charges, or the quote a player sees is
    // 326.9x off the invoice for a rare-earth sector.
    strategyId: sector.strategyId ?? null,
    year: currentYear,
    preset,
    eraUnitScale,
    marketSharePercent,
    nationalMarketSharePercent,
    competitorCount: competitorCount ?? undefined,
    primeRate,
    acumen: ceoAcumen,
    hostCostOfLivingIndex,
    techGrowthCostMultiplier,
    techDominanceShield,
    buildPriceScale,
    liveBomPriceIndex,
    liveBomShare,
    lawCapexBuildCostMult: args.lawCapexBuildCostMult,
  };
  // The local/national toll alone, then the full quote for one unit. The
  // commodity toll reads the ratio after the order lands, so the dialog
  // re-prices quantities from `commodityToll` instead of scaling this linearly.
  const localQuote = computeBuildCost({ ...oneUnitInputs, strategyId: oneUnitInputs.strategyId });
  const oneUnit = computeBuildCost({
    ...oneUnitInputs,
    strategyId: oneUnitInputs.strategyId,
    commodityDominanceRatio: worstTollRatioForOrder(tollModels, 1),
  });
  const materialOneUnit = materialCapexEnabled
    ? materialBuildOrderFromCost({
        sectorType,
        unitsOrdered: 1,
        plantUnits: plantSizeForSector({ sectorType, strategyId: sector.strategyId }),
        buildTurns: 1,
        cost: oneUnit,
        livePrices: args.livePrices,
        eraUnitScale,
      })
    : null;
  const perUnitAnchor = materialOneUnit ? materialOneUnit.costPaidAnchor : oneUnit.totalAnchor;
  // C9: the server charges construction cost PLUS the cross-currency spread
  // (buildCapacity.ts). Both the quote and the affordability gate have to price
  // the same thing the server bills, or a foreign build is quoted low and then
  // rejected.
  const safeFxSpreadRate =
    Number.isFinite(args.fxSpreadRate) && args.fxSpreadRate > 0 ? args.fxSpreadRate : 0;
  const perUnitChargedAnchor = perUnitAnchor * (1 + safeFxSpreadRate);

  // The anchor is stamped on a sector's first plants turn; until then the live
  // margin is the basis the turn itself would stamp.
  const storedMargin = sector.effectiveProfitMargin;
  const upkeepBasis =
    typeof sector.plantsUpkeepMarginBasisAnchor === "number" &&
    Number.isFinite(sector.plantsUpkeepMarginBasisAnchor)
      ? sector.plantsUpkeepMarginBasisAnchor
      : typeof storedMargin === "number" && Number.isFinite(storedMargin)
        ? Math.max(0, 1 - storedMargin / 100)
        : undefined;
  const upkeepUnitDailyAnchor =
    capacityUnits != null &&
    capacityUnits > 0 &&
    typeof upkeepBasis === "number" &&
    typeof money.nameplateRevenueAnchor === "number"
      ? idleUpkeepUnitPrice({
          mixPrice: money.nameplateRevenueAnchor / capacityUnits,
          turnsPerDay: 1,
          anchoredMarginBasis: upkeepBasis,
          liveMarginBasis: upkeepBasis,
        })
      : null;
  // ─── Physical P&L ─────────────────────────────────────────────────────────
  // The engine bills ONE operating number (`maintenanceNet` + labour). These
  // lines split that same number, so the panel can never disagree with the
  // profit the turn actually booked: `otherOperating` is whatever the named
  // physical lines do not explain, which is exactly the residual
  // `physicalPnl.ts` solves for. It is SIGNED, because that residual is signed.
  //
  // The identity every caller may rely on, exactly:
  //   revenue - (inputs + labour + upkeep + compliance + otherOperating
  //              + growthAndBuild) === profit
  const utilization =
    capacityUnits != null && capacityUnits > 0 && producedUnits != null
      ? Math.max(0, Math.min(1, producedUnits / capacityUnits))
      : 1;
  // OWNER-idle share only — the turn charges upkeep on the capacity the owner
  // chose to leave idle, not on capacity the world's input shortage idled (see
  // `ownerIdleUnits`). Reading total idleness here would show players an upkeep
  // line the engine never billed them, and would steal that ₳ from the inputs
  // line it actually belongs to. `throughputFactor` is the involuntary leg this
  // panel can see; disaster/strike/hard-min legs are not persisted per sector,
  // so the split can still over-attribute slightly in those rarer states.
  const involuntaryThrottle = (() => {
    const t = num(sector.throughputFactor);
    return t != null && t > 0 && t <= 1 ? t : 1;
  })();
  const idleShareForBill = Math.max(0, 1 - Math.min(1, utilization / involuntaryThrottle));
  // Invert the plants cost basis (utilization + IDLE × (1 − utilization)) to
  // recover the full-capacity bill, then read the idle slice off it.
  const costBasis = mothballed
    ? MOTHBALL_UPKEEP_FRACTION
    : utilization + IDLE_UPKEEP_FRACTION * idleShareForBill;
  const internalSupplyChargeAnchor = nonNeg(money.internalSupplyChargeAnchor ?? 0);
  const fullMaintenance =
    costBasis > 0 ? (money.maintenanceNetAnchor - internalSupplyChargeAnchor) / costBasis : 0;
  const funded = money.enginePnl ? null : (money.fundedParts ?? null);
  const upkeepAnchor = money.enginePnl
    ? nonNeg(money.enginePnl.upkeep)
    : funded
      ? funded.idleUpkeepAnchor
      : nonNeg(
          mothballed
            ? money.maintenanceNetAnchor
            : fullMaintenance * IDLE_UPKEEP_FRACTION * idleShareForBill
        );
  const complianceAnchor = money.enginePnl
    ? nonNeg(money.enginePnl.compliance)
    : money.fundedComplianceAnchor != null
      ? nonNeg(money.fundedComplianceAnchor)
      : nonNeg((money.realizedRevenueAnchor * Math.max(0, regulatoryBurdenPp)) / 100);
  // The input bill renders at its real size, and `otherOperating` is the SIGNED
  // remainder that makes the named lines sum back to `maintenanceNet` exactly.
  //
  // A sector's derived operating cost can land BELOW its named physical lines:
  // `solveOtherOpexPerUnit` keeps a NEGATIVE residual, and `derivedMarginPct` is
  // capped at 100. Both reconstruct as a maintenance bill smaller than the wage
  // bill, so `maintenanceNet` can go negative once wages are carved out. That is
  // a credit, not an absence of costs; do not clamp it or squeeze the inputs line
  // to fit, or the lines stop summing to profit.
  //
  // This mirrors the corporation page's signed, unclamped `otherPp` residual.

  // FALLBACK ONLY: when the turn's own lines are on the row (`money.enginePnl`)
  // they are used verbatim and nothing is inverted, because the inversion cannot
  // be right at the margin cap. The engine path also carries upkeep and
  // compliance, which the margin's scope excludes and the profit includes.
  const engine = money.enginePnl ?? null;
  const inputsAnchor = engine ? engine.inputs : nonNeg(money.inputsAnchor);
  const internalSupplyDiscountAnchor = engine?.internalSupplyDiscountAnchor ?? 0;
  const groupSupplyRebatePaidAnchor = nonNeg(money.groupSupplyRebatePaidAnchor ?? 0);
  const groupSupplyRebateReceivedAnchor = nonNeg(money.groupSupplyRebateReceivedAnchor ?? 0);
  const otherOperatingAnchor = money.statement
    ? money.statement.externalCost -
      (money.freightCostAnchor ?? 0) -
      inputsAnchor -
      (engine ? engine.labour : nonNeg(money.labourAnchor)) -
      upkeepAnchor -
      complianceAnchor -
      (engine
        ? nonNeg(
            engine.totalCost -
              engine.operatingCost -
              engine.upkeep -
              engine.compliance -
              engine.inventoryCarry
          )
        : nonNeg(money.growthCostAnchor)) +
      (engine?.policyCredit ?? 0) -
      internalSupplyDiscountAnchor +
      groupSupplyRebateReceivedAnchor
    : engine
      ? // Financial legs (disaster losses) and inventory carry have no line of
        // their own in the cost chain, so they sit here in the residual.
        engine.otherOpex +
        engine.financialLegs +
        engine.inventoryCarry -
        internalSupplyDiscountAnchor
      : money.maintenanceNetAnchor -
        upkeepAnchor -
        complianceAnchor -
        inputsAnchor -
        internalSupplyChargeAnchor +
        groupSupplyRebateReceivedAnchor;
  // The whole modifier stack as one signed line: positive is a credit that
  // lowers cost. Rendered as its own row with a drilldown, so a player can see
  // their subsidy or a live crisis as a number in the same units as the wage
  // bill instead of it vanishing inside "other running costs".
  // The named parts of `otherOperatingAnchor`, so no credit hides inside a cost
  // line. Only the turn's own lines can be split; the margin-inversion fallback
  // has nothing to name.
  const otherBreakdown = funded
    ? (() => {
        const siteRunningAnchor = funded.siteRunningAnchor;
        const overproductionMaintenanceAnchor = funded.overproductionMaintenanceAnchor ?? 0;
        const minorInputPremiumAnchor = funded.minorInputPremiumAnchor;
        const inventoryWriteOffAnchor = funded.inventoryWriteOffAnchor;
        const managementOverheadAnchor = funded.managementOverheadAnchor ?? 0;
        const dominanceCostAnchor = funded.dominanceCostAnchor ?? 0;
        return {
          overheadAnchor: 0,
          inventoryCarryAnchor: 0,
          eventsAnchor: 0,
          siteRunningAnchor,
          ...(funded.productionWear != null
            ? { overproductionMaintenanceAnchor, productionWear: funded.productionWear }
            : {}),
          minorInputPremiumAnchor,
          inventoryWriteOffAnchor,
          managementOverheadAnchor,
          dominanceCostAnchor,
          managementOverheadRecorded: funded.managementOverheadAnchor != null,
          remainderAnchor:
            otherOperatingAnchor -
            siteRunningAnchor -
            overproductionMaintenanceAnchor -
            minorInputPremiumAnchor -
            inventoryWriteOffAnchor -
            managementOverheadAnchor -
            dominanceCostAnchor,
        };
      })()
    : engine
      ? (() => {
          const overheadAnchor = engine.otherOpex;
          const inventoryCarryAnchor = engine.inventoryCarry;
          const eventsAnchor = engine.financialLegs - internalSupplyDiscountAnchor;
          return {
            overheadAnchor,
            inventoryCarryAnchor,
            eventsAnchor,
            remainderAnchor:
              otherOperatingAnchor - overheadAnchor - inventoryCarryAnchor - eventsAnchor,
          };
        })()
      : null;
  const policyAnchor = engine ? engine.policyCredit : 0;
  const policyPp = engine ? engine.policyPp : 0;
  const financialEventsAnchor = engine
    ? nonNeg(engine.financialLegs - internalSupplyDiscountAnchor)
    : nonNeg((money.realizedRevenueAnchor * Math.abs(Math.min(0, crisisMarginPenaltyPp))) / 100);

  // ─── Truth headline ───────────────────────────────────────────────────────
  // Everything below is per-PRODUCED-unit on purpose. The stored margin divides
  // by sold revenue, so a sector selling 15% of its output can display a fat
  // positive margin while the whole operation loses money. The headline
  // spreads cost and revenue over every unit made, which is the basis the
  // player's bank balance actually moves on.
  // One definition: market sales over units made, the same two numbers the
  // Offered / Sold / Unsold rows print. The engine's soldFraction is only the
  // fallback when the unit counts are missing.
  const soldFraction = fillRate ?? (fundedRecord ? null : num(sector.soldFraction));
  const receiptSales = fundedRecord ? settledProductSales(fundedRecord, fundedRecord.turn) : null;
  const productFractions = receiptSales
    ? [...receiptSales].flatMap(([commodity, sales]): [string, number][] =>
        sales.offered > 0 ? [[commodity, sales.sold / sales.offered]] : []
      )
    : fundedRecord
      ? []
      : Object.entries(sector.soldByCommodity ?? {});
  let settledOffered = 0;
  let settledTaken = 0;
  for (const sales of receiptSales?.values() ?? []) {
    settledOffered += sales.offered;
    settledTaken += sales.sold + sales.ownSites;
  }
  const soldByCommodity = productFractions
    .filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]))
    .map(([commodity, fraction]) => ({
      commodity,
      fraction: Math.max(0, Math.min(1, fraction)),
    }));
  // Share of the shortfall that is a DELIVERY failure, not a demand failure.
  // Absent on every sector until the freight pass writes it, so it reads as 0
  // and the surfaces render nothing extra. The legacy pass measures it against
  // its own fill, which a funded plant was not paid on, so a funded plant shows
  // none.
  const deliveryLimitedFraction = fundedRecord
    ? null
    : Math.max(0, Math.min(1, num(sector.deliveryLimitedFraction) ?? 0));
  const deliveryLimitedFreightClass =
    !fundedRecord &&
    (sector.deliveryLimitedFreightClass === "bulk" ||
      sector.deliveryLimitedFreightClass === "special" ||
      sector.deliveryLimitedFreightClass === "grid")
      ? sector.deliveryLimitedFreightClass
      : null;
  const legacyLowFillTurns = fundedRecord ? null : (num(sector.lowFillTurns) ?? 0);
  // Full operating bill: maintenanceNet carries inputs, upkeep on idle capacity,
  // compliance and other opex; labour is billed beside it. Floor the SUM, not
  // each leg: maintenanceNet is routinely negative (a credit) under plants, and
  // flooring it alone double-counts wages the credit already offset.
  // When using the engine's own lines, no flooring is needed: a negative total
  // is meaningful there. The fallback keeps the floor because an INVERTED total
  // can go negative for reasons that are artefacts of the inversion.
  const {
    engineGrowthAnchor,
    operatingCostAnchor,
    revenueAnchor,
    ownSiteMemoAnchor,
    statementProfit,
    fillAdjustedMarginPct,
  } = plantAccountTotals(money, (ownSite?.valueAnchor ?? 0) * TURNS_PER_DAY);
  const receivedPerUnitAnchor =
    producedUnits != null && producedUnits > 0 ? revenueAnchor / producedUnits : null;
  const costPerUnitAnchor =
    producedUnits != null && producedUnits > 0 ? operatingCostAnchor / producedUnits : null;
  // Break-even: profit is stored per financial day (TURNS_PER_DAY turns), CIP
  // is a stock. Positive profit pays CIP down in cip / profitPerTurn turns; at
  // zero CIP the sector's own profit sign is the whole story.
  const cipAnchor = Math.max(0, queueUndeliveredCost(rawQueue, currentTurn));
  const profitPerTurnAnchor = statementProfit / TURNS_PER_DAY;
  const breakEven: SectorPlantsSection["truth"]["breakEven"] =
    profitPerTurnAnchor > 0
      ? cipAnchor > 0
        ? { status: "turns", turns: Math.ceil(cipAnchor / profitPerTurnAnchor) }
        : { status: "profitable_now", turns: null }
      : profitPerTurnAnchor === 0 && cipAnchor === 0
        ? { status: "profitable_now", turns: null }
        : { status: "not_at_current_fills", turns: null };

  // The recurring-return forecast waits on the same ramp the governor shows,
  // counted from the anchored starts rather than the sector's own birthday.
  const clearingStart = governorAnchorTurn(
    num(sector.clearingStartTurn),
    args.worldGovernorAnchorTurn,
    args.governorGlide
  );
  const withheldReason = investmentWithheldReason({
    hasUpkeepBasis: upkeepUnitDailyAnchor != null,
    transitioning: !!sector.transitionFromStrategyId,
    observedTurn: sector.plantsPnl?.turn,
    currentTurn: args.currentTurn,
    plantsStartTurn: plantsStartTurn,
    clearingStartTurn: clearingStart ?? null,
    rampTurns: governorRampTurns,
  });

  return {
    plantCount,
    retirement: plantRetirementQuote(sector),
    strategyId: sector.strategyId ?? null,
    capacityUnits,
    producedUnits,
    soldUnits,
    ...(settledOffer ? { settledOffer } : {}),
    ...(storeView ? { storeLedger: storeView } : {}),
    ...(stockStoreLedger ? { stockStoreLedger } : {}),
    ownSiteUnits,
    unsoldUnits,
    idleUnits,
    fillRate,
    idleCauses,
    localMarketOutputs: sectorOutputCommodities(sector, currentTurn)
      .filter(isStateScopedCommodity)
      .map((commodity) => COMMODITY_LABELS[commodity]),
    mothballed,
    ...(autopilotEnabled && !mothballed && inManualRestartGrace(sector, currentTurn)
      ? { autopilotHoldUntilTurn: manualRestartGraceEndsTurn(sector) ?? undefined }
      : {}),
    activeCapacityPercent: activeFraction * 100,
    ...(upkeepUnitDailyAnchor != null
      ? {
          capacityRecovery: {
            coldUpkeepFraction: MOTHBALL_UPKEEP_FRACTION,
            coldUpkeepDailyAnchor:
              upkeepUnitDailyAnchor * (capacityUnits ?? 0) * MOTHBALL_UPKEEP_FRACTION,
          },
          ...(args.investment && withheldReason === null
            ? {
                investment: {
                  ...args.investment,
                },
              }
            : {}),
        }
      : {}),
    ...(args.investment && withheldReason !== null ? { investmentWithheld: withheldReason } : {}),
    buildQueue,
    constructionInProgressAnchor: cipAnchor,
    depreciationPerTurn: CAPITAL_DEPRECIATION_PER_TURN,
    buildTurns: techBuildTurns(CAPACITY_BUILD_TURNS(sectorType), techGrowthCostMultiplier),
    workers,
    workersDesired: num(sector.workersDesired) ?? workers,
    labourStaffingFactor: Math.max(0, Math.min(1, num(sector.labourStaffingFactor) ?? 1)),
    unionizationPct: num(sector.unionization) ?? 0,
    laborIntensity: laborIntensity(sectorType, currentYear, eraUnitScale, sector.strategyId),
    governor: {
      active: governorTurnsRemaining > 0,
      startTurn: plantsStartTurn,
      rampTurns: governorRampTurns,
      turnsRemaining: governorTurnsRemaining,
      cap: governorCap,
    },
    demandGapUnits: roomHeldByOwnIdle ? 0 : nonNeg(demandGapUnits),
    measuredDemandGapUnits: roomHeldByOwnIdle ? 0 : (args.measuredDemandGapUnits ?? null),
    buildDemand: args.buildDemand,
    buildDemandTurn: args.buildDemandTurn,
    strategyBuildRoom: args.strategyBuildRoom,
    roomHeldByOwnIdle,
    // The idle streak is counted on the legacy fill and a funded plant's
    // capacity is not retired by it, so a funded plant shows none.
    ...(!fundedRecord && !mothballed && (num(sector.demandIdleTurns) ?? 0) > 0
      ? {
          idleRetirement: {
            turns: num(sector.demandIdleTurns) ?? 0,
            graceTurns: IDLE_RETIRE_GRACE_TURNS,
            retiredUnits: nonNeg(num(sector.idleCapacityRetiredUnits) ?? 0),
          },
        }
      : {}),
    retoolHint,
    currentTurn,
    buildQuote: {
      unitPriceAnchor: oneUnit.unitPriceAnchor,
      expansionMultiplier: oneUnit.expansionMultiplier,
      buildPriceScaleMultiplier: oneUnit.buildPriceScaleMultiplier,
      foundingMultiplier: foundingBuildMultiplier(currentYear, preset),
      dominanceMultiplier: oneUnit.dominanceMultiplier,
      localDominanceMultiplier: localQuote.dominanceMultiplier,
      ...(tollModels.length > 0
        ? { commodityToll: { models: tollModels, ratioNow: worstTollRatioForOrder(tollModels, 0) } }
        : {}),
      rateMultiplier: oneUnit.rateMultiplier,
      acumenMultiplier: oneUnit.acumenMultiplier,
      techMultiplier: oneUnit.techMultiplier,
      hostPriceMultiplier: oneUnit.hostPriceMultiplier,
      liveBomMultiplier: oneUnit.liveBomMultiplier,
      liveBomShare,
      liveBomPriceIndex,
      ...(materialOneUnit
        ? {
            materialCapexEnabled: true,
            escrowBufferRate: CAPEX_ESCROW_BUFFER_RATE,
            escrowPerUnitAnchor: materialOneUnit.initialEscrowAnchor,
            escrowBufferPerUnitAnchor: materialOneUnit.escrowBufferAnchor,
            financedPerUnitAnchor: oneUnit.totalAnchor,
          }
        : {}),
      materialPerUnitAnchor: materialOneUnit
        ? materialOneUnit.quotedLiveBomCostAnchor
        : oneUnit.materialCostAnchor,
      queuedUndeliveredUnits: queuedUndeliveredUnitsTotal(rawQueue, currentTurn),
      bomLines: buildCapexBomPreview({
        sectorType,
        materialBudgetAnchor:
          (materialOneUnit ? materialOneUnit.quotedLiveBomCostAnchor : oneUnit.materialCostAnchor) *
          plantSizeForSector({ sectorType, strategyId: sector.strategyId }),
        livePrices: args.livePrices,
        eraUnitScale,
      }),
      perUnitAnchor,
      fxSpreadRate: safeFxSpreadRate,
      perUnitChargedAnchor,
      corpCapitalAnchor,
      maxAffordableUnits:
        perUnitChargedAnchor > 0
          ? Math.max(0, Math.floor(corpCapitalAnchor / perUnitChargedAnchor))
          : 0,
    },
    policyStack: args.policyStack ?? [],
    pnl: {
      ...(money.statement ? { statement: money.statement } : {}),
      revenueAnchor,
      inputsAnchor,
      labourAnchor: engine ? engine.labour : nonNeg(money.labourAnchor),
      upkeepAnchor,
      complianceAnchor,
      policyAnchor,
      policyPp,
      otherOperatingAnchor,
      ...(otherBreakdown ? { otherBreakdown } : {}),
      internalSupplyDiscountAnchor,
      ...((money.internalSupplyIncomeAnchor ?? 0) > 0
        ? { internalSupplyIncomeAnchor: money.internalSupplyIncomeAnchor }
        : {}),
      ...(internalSupplyChargeAnchor > 0 ? { internalSupplyChargeAnchor } : {}),
      ...(groupSupplyRebatePaidAnchor > 0 ? { groupSupplyRebatePaidAnchor } : {}),
      ...(groupSupplyRebateReceivedAnchor > 0 ? { groupSupplyRebateReceivedAnchor } : {}),
      ...(ownSiteMemoAnchor > 0 ? { ownSiteMemoAnchor } : {}),
      ...(money.revenueEffects
        ? {
            salesRevenueAnchor: money.salesRevenueAnchor ?? 0,
            revenueEffects: money.revenueEffects,
            subsidyReceivedAnchor: money.subsidyReceivedAnchor ?? 0,
            rivalPayoutAnchor: money.rivalPayoutAnchor ?? 0,
          }
        : {}),
      freightCostAnchor: money.freightCostAnchor ?? 0,
      freightIncomeAnchor: money.freightIncomeAnchor ?? 0,
      growthAndBuildAnchor: engine ? nonNeg(engineGrowthAnchor) : nonNeg(money.growthCostAnchor),
      profitAnchor: statementProfit,
      financialEventsAnchor,
      avgSalePriceAnchor:
        soldUnits != null && soldUnits > 0
          ? (revenueAnchor - (money.internalSupplyIncomeAnchor ?? 0)) / soldUnits
          : null,
      profitPerUnitAnchor:
        producedUnits != null && producedUnits > 0 ? statementProfit / producedUnits : null,
    },
    truth: {
      soldFraction,
      soldByCommodity,
      deliveryLimitedFraction,
      deliveryLimitedFreightClass,
      salesBasis: fundedRecord ? "settlement" : "estimate",
      lowFillTurns: legacyLowFillTurns,
      strandedWarning: strandedWarning({
        settled: fundedRecord ? { offered: settledOffered, taken: settledTaken } : null,
        legacyLowFillTurns,
        soldShare: soldFraction,
      }),
      sellOutsideFirst: sector.sellOutsideFirst === true,
      inventory: (() => {
        const fundedStock = (sector.producerInventory?.outputStock ?? []).filter(
          (row) => typeof row.units === "number" && row.units > 0
        );
        const byCommodity =
          fundedStock.length > 0
            ? [
                ...fundedStock.reduce((m, row) => {
                  m.set(row.commodity, (m.get(row.commodity) ?? 0) + row.units);
                  return m;
                }, new Map<string, number>()),
              ].map(([commodity, units]) => ({ commodity, units }))
            : Object.entries(sector.inventoryUnits ?? {})
                .filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0)
                .map(([commodity, units]) => ({ commodity, units }));
        const heldUnits = byCommodity.reduce((sum, row) => sum + row.units, 0);
        const heldValueAnchor =
          fundedStock.length > 0
            ? fundedStock.reduce(
                (sum, row) => sum + row.units * Math.max(0, row.quoteUnitCost ?? 0),
                0
              )
            : (num(sector.inventoryValueAnchor) ?? 0);
        return {
          stockpileUnsold: sector.stockpileUnsold === true,
          runFullToStockpile: sector.runFullToStockpile === true,
          hasStorableOutput: args.hasStorableOutput ?? true,
          heldUnits,
          heldValueAnchor,
          byCommodity,
          drainedUnits: num(sector.inventoryDrainedUnits) ?? 0,
          spoiledUnits: num(sector.inventorySpoiledUnits) ?? 0,
        };
      })(),
      receivedPerUnitAnchor,
      costPerUnitAnchor,
      fillAdjustedMarginPct,
      breakEven,
    },
  };
}
