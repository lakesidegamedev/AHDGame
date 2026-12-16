/**
 * Corporation-level commodity flows for the Commodities tab.
 *
 * Mirrors the world supply ledger (`computeRawSupplyDemand` in
 * `src/lib/constants/commodities.ts`) leg for leg, so the tab reports what the
 * corp actually puts on the market. Any independent derivation drifts from
 * every other surface.
 *
 * Under the plants tier a sector has MEASURED output, so real output is
 * `plantsSupplyScaledUnits(producedUnits) × commodityMixWeight`, the canonical
 * chain used by the ledger, clearing offer and supply-agreement capacity check.
 * The revenue nameplate (`revenue × rate / basePrice`) is only the fallback for
 * a sector that has never run a plants turn, and the sole path for extraction,
 * whose deposit-capacity rationing `producedUnits` would double-count.
 *
 * Revenue arrives in the sector's HOST currency, so every nameplate leg uses
 * `revenueAnchor` (₳), never `revenue`: dividing francs by an ₳ base price
 * reports a French sector at its FX rate, not its output.
 *
 * Global market context (price, stock, cover, spoilage) is read from the latest
 * `commodityFlows` ledger row per commodity; that data is only global, so it is
 * market context, not attributed to the corp.
 */
import { inputBoughtUnitsPerDay } from "@/lib/corporations/rules/inputBoughtUnits";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { CommodityFlow } from "@/lib/db/types/commodityFlow";
import {
  COMMODITY_BASE_PRICES,
  COMMODITY_COLORS,
  COMMODITY_ICONS,
  COMMODITY_LABELS,
  COMMODITY_UNITS,
  NATCORP_COMMODITY_MULTIPLIER,
  SECTOR_SUPPLY,
  commodityMixWeight,
  dollarsToUnits,
  embargoSupplyFactorFor,
  plantsSupplyScaledUnits,
} from "@/lib/constants/commodities";
import type { CommodityType, ExtractableResource } from "@/lib/constants/commodities";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import {
  getEffectiveStrategyRates,
  plannedEconomyMediaSupplyFactor,
} from "@/lib/constants/sectorStrategies";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { freshMilitaryDiversion } from "@/lib/military/arsenal";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import { plantUtilizationForInputs } from "@/lib/corporations/rules/energyProductivityRamp";
import { plantThroughputMultiplier } from "@/lib/corporations/rules/plantThroughput";
import { getInputMultiplier, getOutputMultiplier } from "@/lib/utils/productionPolicy";
import {
  effectiveInputDemandRealPhase,
  inputDemandDeflator,
} from "@/lib/market/inputDemandRealPhase";
import { applyPrecursorRecipePull } from "@/lib/market/producerMarket/consumerEconomyRules";

/** Market context for one commodity, from the latest global flow ledger row. */
export interface CommodityMarketContext {
  basis: CommodityFlow["basis"] | null;
  clearingBasis: CommodityFlow["clearingBasis"] | null;
  price: number | null;
  stockUnits: number | null;
  coverTurns: number | null;
  spoiledUnits: number | null;
  surplusUnits: number | null;
  unmetDemandUnits: number | null;
  surplusUnitsPooled: number | null;
  unmetDemandUnitsPooled: number | null;
}

/** Latest private-agreement supply delivered to this corporation. */
export interface CorpPrivateSupply {
  /** Sum of the active agreements' maximum units for this commodity. */
  contractedUnits: number;
  /** Units actually delivered in the latest settled turn. */
  deliveredUnits: number;
  /** Delivered units that matched this corporation's consumption. */
  consumptionCoveredUnits: number;
  /** Share of consumption covered by delivered agreements, from 0 to 100. */
  coveragePercent: number;
  /** Turn the delivery quantities came from. */
  turn: number;
  /** Buyer consumption used to allocate the latest delivery. */
  consumptionUnits: number;
  previousTurn?: number;
  previousDeliveredUnits?: number;
  previousConsumptionUnits?: number;
}

/** Persisted agreement rollup supplied by the corporation commodities query. */
export interface CorpPrivateSupplySnapshot {
  contractedUnits: number;
  deliveredUnits: number;
  turn: number;
  consumptionUnits?: number;
  previousTurn?: number;
  previousDeliveredUnits?: number;
  previousConsumptionUnits?: number;
}

/** A commodity this corporation produces and/or consumes. */
export interface CorpCommodityFlow {
  commodity: CommodityType;
  label: string;
  icon: string;
  color: string;
  unit: string;
  /** Physical output units per day (0 when the corp only consumes it). */
  outputUnits: number;
  /** Physical consumption units per day (0 when the corp only produces it). */
  consumptionUnits: number;
  /** outputUnits − consumptionUnits (net physical position). */
  netUnits: number;
  market: CommodityMarketContext;
  /** Buyer-side outcome from active private supply agreements. */
  privateSupply?: CorpPrivateSupply;
  /** Sectors that produce this commodity (for CEO pricing links). */
  outputSectors?: Array<{ sectorId: string; label: string }>;
}

/** Per-state breakdown of one commodity's flows for this corporation. */
export interface CorpCommodityRegionRow {
  commodity: CommodityType;
  label: string;
  icon: string;
  outputUnits: number;
  consumptionUnits: number;
}

export interface CorpCommodityRegion {
  stateId: string;
  stateName: string;
  region: string | null;
  rows: CorpCommodityRegionRow[];
}

export interface CorpCommodityFlowsResult {
  commodities: CorpCommodityFlow[];
  regions: CorpCommodityRegion[];
}

export type FlowSector = Pick<
  CorporateSector,
  | "sectorType"
  | "stateId"
  | "revenue"
  | "strategyId"
  | "transitionFromStrategyId"
  | "transitionStartTurn"
> & {
  _id?: CorporateSector["_id"];
  /**
   * `revenue` normalized to ₳ at the sector's HOST-state rate. Every nameplate
   * leg runs on this; `revenue` itself is host currency and is only the
   * fallback for callers with no FX table loaded.
   */
  revenueAnchor?: number | null;
  /** Units the plant physically made last turn. Absent before its first plants turn. */
  producedUnits?: number | null;
  /** Nameplate capacity (`capitalStock`), the denominator of plant utilization. */
  capacityUnits?: number | null;
  mothballed?: boolean | null;
  productionPolicyLevel?: number | null;
  embargoSuspended?: boolean | null;
  embargoExportExposure?: number | null;
  /** Share of output taken by a state arsenal — it never reaches the market. */
  militaryDivertedFraction?: number | null;
  /** Turn the diversion was booked. Older than one turn means the contract ended. */
  militaryDivertedTurn?: number | null;
  /** Host country, for the planned-economy output remap. */
  countryId?: string | null;
  /**
   * Last turn's realized price leg (`sectorPriceLeg(clearingFactor, soldFraction)`).
   * With `context.inputDemandRealPhase` it deflates the revenue that drives
   * input demand, exactly as the world ledger does. Absent = 1.
   */
  priceLeg?: number | null;
  /**
   * Input bill the last settled turn booked, ₳ a day. Used with
   * `context.globalPriceOf` to report inputs as bought.
   */
  inputsBookedPerDay?: number | null;
};

/** World context the flow derivation needs beyond the sectors themselves. */
export interface CorpCommodityFlowContext {
  /** Originating preset selects input recipes without following the game clock. */
  preset?: string;
  hardwareInputReliefStartTurn?: number;
  /**
   * Progress (0..1) of the input-demand-follows-real-output phase-in
   * (`inputDemandRealPhaseProgress`). In legacy worlds the ledger divides each
   * sector's revenue by its price leg as this advances; plants worlds never
   * deflate (`effectiveInputDemandRealPhase`). Passing it keeps the rows on the
   * ledger's basis in either mode. Absent = 0, the legacy basis.
   */
  inputDemandRealPhase?: number;
  /** `marketSystemMode >= "plants"` — measured production replaces the nameplate. */
  plantsEnabled?: boolean;
  /** State-owned corp: carries `NATCORP_COMMODITY_MULTIPLIER`. */
  isNatcorp?: boolean;
  /** Era unit basis (`getEraUnitScale`); 1 on every modern preset. */
  eraUnitScale?: number;
  /** `gameState.currentYear` — with the flag below, resolves planned economies. */
  currentYear?: number | null;
  /** `gameConfig.commandEconomyEnabled`. */
  commandEconomyEnabled?: boolean | null;
  /** Producer consumer-economy share (0..1) for precursor recipe pull (e.g. oil/steel for logistics). */
  consumerShare?: number;
  /**
   * When set, input rows show what the plant bought last turn, the same
   * quantity the sector page shows, instead of the nameplate derivation.
   */
  globalPriceOf?: (commodity: CommodityType) => number | null | undefined;
  /**
   * stateId → the state's extractable deposits. An absent key means "no
   * capacity document" (legacy/uncapped); `null` means a document with no
   * resources, i.e. zero capacity for all of them.
   */
  stateResourcesByState?: ReadonlyMap<
    string,
    Partial<Record<ExtractableResource, number>> | null | undefined
  >;
}

/**
 * One sector's per-commodity physical supply and demand, mirroring the world
 * supply ledger's display approximation leg for leg. Shared by the Commodities
 * tab and commodity leaderboards; history itself is persisted from the ledger.
 *
 * Returns empty maps for a mothballed plant — it is cold: it supplies nothing
 * and buys nothing.
 */
export function computeSectorCommodityUnits(
  sector: FlowSector,
  currentTurn: number,
  context: CorpCommodityFlowContext = {},
  prepared?: Pick<FlowSector, "revenueAnchor" | "capacityUnits"> & {
    /** Opening strategy for this turn, before state resource constraints. */
    strategyRates?: ReturnType<typeof getEffectiveStrategyRates>;
  }
): {
  supply: Map<CommodityType, number>;
  demand: Map<CommodityType, number>;
  inMix: Set<CommodityType>;
} {
  const supply = new Map<CommodityType, number>();
  const demand = new Map<CommodityType, number>();
  /** Commodities in this sector's output mix, whatever it actually made. */
  const inMix = new Set<CommodityType>();
  const plantsEnabled = context.plantsEnabled === true;
  const isNatcorp = context.isNatcorp === true;
  const eraUnitScale =
    typeof context.eraUnitScale === "number" &&
    Number.isFinite(context.eraUnitScale) &&
    context.eraUnitScale > 0
      ? context.eraUnitScale
      : 1;
  const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

  // D12: a mothballed plant is cold — it supplies nothing and buys nothing.
  if (plantsEnabled && sector.mothballed === true) return { supply, demand, inMix };

  const basis = prepared ?? sector;
  const rates =
    prepared?.strategyRates ??
    getEffectiveStrategyRates(
      sector.sectorType,
      sector.strategyId ?? "standard",
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      currentTurn,
      context.preset,
      context.hardwareInputReliefStartTurn
    );
  // The world ledger treats an unmodified `standard` strategy as the legacy
  // SECTOR_SUPPLY table. Several canonical rates have evolved there without
  // corresponding strategy-preset changes. Custom and transitioning strategies
  // still use their effective strategy mix exactly as before.
  const usesStrategySupply =
    Boolean(sector.strategyId && sector.strategyId !== "standard") ||
    Boolean(sector.transitionFromStrategyId);
  const operatingType = sector.sectorType;
  const ledgerSupplyRates: Partial<Record<CommodityType, number>> = usesStrategySupply
    ? rates.supply
    : Object.fromEntries(
        (SECTOR_SUPPLY[operatingType] ?? []).map((flow) => [flow.commodity, flow.rate])
      );
  const plannedEconomy = isPlannedEconomy(
    sector.countryId,
    context.currentYear,
    context.commandEconomyEnabled
  );
  // Order matters, and matches the ledger and the clearing offer: the
  // planned-economy remap runs FIRST because it can swap the commodity
  // entirely (a command economy's media makes state information, not sold
  // advertising), then the capacity filter culls what the state cannot
  // extract. A sector cannot supply a resource its state has no reserves of;
  // the turn engine, the world ledger and the sector page all filter on that,
  // and without it the corp surfaces invent output it could never have made.
  const supplyRates = applyExtractionResourceCapacityToSupply(
    operatingType,
    ledgerSupplyRates,
    context.stateResourcesByState?.get(sector.stateId ?? "")
  );

  const isExtraction = sector.sectorType === "extraction";
  const revenueAnchor =
    typeof basis.revenueAnchor === "number" && Number.isFinite(basis.revenueAnchor)
      ? basis.revenueAnchor
      : sector.revenue;
  const natcorpScale = isNatcorp ? NATCORP_COMMODITY_MULTIPLIER : 1;
  // Output sold to a state arsenal never reaches the market. Read through
  // `freshMilitaryDiversion` — the field is not cleared when a contract ends,
  // so a raw read keeps shaving output off forever while the world market
  // books the sector in full.
  const militaryRetained =
    1 -
    clamp01(
      freshMilitaryDiversion(
        {
          militaryDivertedFraction: sector.militaryDivertedFraction ?? undefined,
          militaryDivertedTurn: sector.militaryDivertedTurn ?? undefined,
        },
        currentTurn
      )
    );
  const policyLevel = sector.productionPolicyLevel ?? 0;

  // Plants: real production replaces the nameplate. Extraction is excluded on
  // purpose — its supply already carries the deposit-capacity rationing that
  // `producedUnits` also contains, and mixing the two double-counts it.
  //
  // EXTRACTION IS THE ONE FAMILY THIS SURFACE CANNOT MATCH THE LEDGER ON, and
  // that is deliberate. The ledger's extraction leg also carries
  // `extractionRealizedFraction`, `extractionOutputScaleFor` and the per-sector
  // deposit-capacity multipliers. The first is never persisted (the ledger
  // computes it in-memory each turn, see commodityPriceTurn), and the last
  // needs every extraction sector in the state plus the live contract book —
  // a turn pass, not something a display route can re-run without becoming a
  // second source of truth that drifts.
  //
  // So extraction stays on the nameplate plus the state-capacity filter, which
  // is EXACTLY what the sector page reports. Do not "finish" this by adding
  // only the cheap leg: a partial chain matches neither surface, and the
  // comparison players actually make is this tab against their sector pages.
  const plantsSupplyUnits =
    plantsEnabled && !isExtraction
      ? plantsSupplyScaledUnits({
          producedUnits: sector.producedUnits,
          isNatcorp,
          // Mirrors the ledger and the clearing offer: the embargo haircut
          // times the media supply derate. Media is derated in EVERY economy
          // (a market media sector puts a tenth of its output on the
          // advertising book), so omitting it overstated media tenfold.
          embargoSupplyFactor:
            embargoSupplyFactorFor(sector) *
            plannedEconomyMediaSupplyFactor(sector.sectorType, plannedEconomy),
        })
      : null;
  // Utilization scales INPUT demand: a plant running at 60% of nameplate
  // consumes ~60% of its inputs rather than 100%.
  const plantsUtilization =
    plantsEnabled &&
    typeof sector.producedUnits === "number" &&
    typeof basis.capacityUnits === "number" &&
    basis.capacityUnits > 0
      ? plantUtilizationForInputs(
          sector.producedUnits,
          basis.capacityUnits,
          plantThroughputMultiplier(sector, currentTurn, context.preset)
        )
      : 1;

  for (const [commodity, rate] of Object.entries(supplyRates) as [CommodityType, number][]) {
    if (!rate || rate <= 0) continue;
    const basePrice = COMMODITY_BASE_PRICES[commodity];
    if (!(basePrice > 0)) continue;
    // The sector CAN make this, which is what the CEO pricing links are for.
    // Recorded before the quantity, so an idle plant is still reachable.
    inMix.add(commodity);
    const units =
      plantsSupplyUnits != null
        ? plantsSupplyUnits *
          commodityMixWeight(supplyRates, COMMODITY_BASE_PRICES, commodity) *
          militaryRetained
        : dollarsToUnits(revenueAnchor * rate, basePrice) *
          eraUnitScale *
          natcorpScale *
          getOutputMultiplier(policyLevel) *
          militaryRetained;
    if (!(units > 0)) continue;
    supply.set(commodity, (supply.get(commodity) ?? 0) + units);
  }
  // Input demand follows real output: the same revenue basis the ledger feeds
  // its demand leg (see `computeRawSupplyDemand`). Plants never deflate.
  const demandRevenue =
    revenueAnchor /
    inputDemandDeflator(
      sector.priceLeg,
      effectiveInputDemandRealPhase(context.inputDemandRealPhase, plantsEnabled)
    );
  const effectiveDemand =
    (context.consumerShare ?? 0) > 0
      ? applyPrecursorRecipePull(sector.sectorType, rates.demand, context.consumerShare ?? 0)
      : rates.demand;
  if (context.globalPriceOf) {
    const bought = inputBoughtUnitsPerDay({
      revenueAnchor,
      demandRates: effectiveDemand,
      bookedInputsPerDay: sector.inputsBookedPerDay,
      globalPriceOf: context.globalPriceOf,
    });
    for (const [commodity, units] of bought) {
      if (units > 0) demand.set(commodity, (demand.get(commodity) ?? 0) + units);
    }
    return { supply, demand, inMix };
  }
  for (const [commodity, rate] of Object.entries(effectiveDemand) as [CommodityType, number][]) {
    if (!rate || rate <= 0) continue;
    const basePrice = COMMODITY_BASE_PRICES[commodity];
    if (!(basePrice > 0)) continue;
    const units =
      dollarsToUnits(demandRevenue * rate, basePrice) *
      eraUnitScale *
      natcorpScale *
      getInputMultiplier(policyLevel) *
      plantsUtilization;
    if (!(units > 0)) continue;
    demand.set(commodity, (demand.get(commodity) ?? 0) + units);
  }

  return { supply, demand, inMix };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Aggregate a corporation's per-commodity output and consumption across all its
 * sectors, plus a per-state regional breakdown. Pure — no DB access.
 */
export function computeCorpCommodityFlows(
  sectors: FlowSector[],
  currentTurn: number,
  latestFlowByCommodity: ReadonlyMap<CommodityType, CommodityFlow>,
  stateInfoById: ReadonlyMap<string, { name: string; region: string | null }>,
  privateSupplyByCommodity: ReadonlyMap<CommodityType, CorpPrivateSupplySnapshot> = new Map(),
  context: CorpCommodityFlowContext = {}
): CorpCommodityFlowsResult {
  // commodity → { output, consumption } across the whole corp.
  const totals = new Map<CommodityType, { output: number; consumption: number }>();
  // commodity → sectors that supply it.
  const outputSectorsByCommodity = new Map<
    CommodityType,
    Array<{ sectorId: string; label: string }>
  >();
  // stateId → commodity → { output, consumption }.
  const byState = new Map<string, Map<CommodityType, { output: number; consumption: number }>>();

  const bump = (
    map: Map<CommodityType, { output: number; consumption: number }>,
    commodity: CommodityType,
    key: "output" | "consumption",
    units: number
  ) => {
    const entry = map.get(commodity) ?? { output: 0, consumption: 0 };
    entry[key] += units;
    map.set(commodity, entry);
  };

  for (const sector of sectors) {
    const { supply, demand, inMix } = computeSectorCommodityUnits(sector, currentTurn, context);
    if (supply.size === 0 && demand.size === 0 && inMix.size === 0) continue;

    if (sector._id) {
      const sectorId = sector._id.toString();
      for (const commodity of inMix) {
        const list = outputSectorsByCommodity.get(commodity) ?? [];
        if (!list.some((s) => s.sectorId === sectorId)) {
          list.push({
            sectorId,
            label: OPERATING_SECTOR_TYPE_LABELS[sector.sectorType],
          });
          outputSectorsByCommodity.set(commodity, list);
        }
      }
    }

    const stateMap =
      byState.get(sector.stateId) ??
      new Map<CommodityType, { output: number; consumption: number }>();
    byState.set(sector.stateId, stateMap);

    for (const [commodity, units] of supply) {
      bump(totals, commodity, "output", units);
      bump(stateMap, commodity, "output", units);
    }
    for (const [commodity, units] of demand) {
      bump(totals, commodity, "consumption", units);
      bump(stateMap, commodity, "consumption", units);
    }
  }

  // A contract for a commodity this corporation does not otherwise consume is
  // still important information: it is delivered surplus, not an invisible row.
  for (const commodity of privateSupplyByCommodity.keys()) {
    if (!totals.has(commodity)) totals.set(commodity, { output: 0, consumption: 0 });
  }

  const commodities: CorpCommodityFlow[] = [];
  for (const [commodity, { output, consumption }] of totals) {
    const flow = latestFlowByCommodity.get(commodity);
    const privateSupply = privateSupplyByCommodity.get(commodity);
    if (output <= 0 && consumption <= 0 && !privateSupply) continue;
    const settledConsumption = privateSupply
      ? Math.max(0, privateSupply.consumptionUnits ?? consumption)
      : 0;
    const consumptionCoveredUnits = privateSupply
      ? Math.min(Math.max(0, privateSupply.deliveredUnits), settledConsumption)
      : 0;
    commodities.push({
      commodity,
      label: COMMODITY_LABELS[commodity],
      icon: COMMODITY_ICONS[commodity],
      color: COMMODITY_COLORS[commodity],
      unit: COMMODITY_UNITS[commodity],
      outputUnits: round2(output),
      consumptionUnits: round2(consumption),
      netUnits: round2(output - consumption),
      market: {
        basis: flow ? (flow.basis ?? "ledger_aggregate") : null,
        clearingBasis: flow ? (flow.clearingBasis ?? "global_pooled_availability") : null,
        price: flow ? flow.price : null,
        stockUnits: flow ? flow.stockUnits : null,
        coverTurns: flow ? flow.coverTurns : null,
        spoiledUnits: flow ? round2(flow.spoiledUnits) : null,
        surplusUnits: flow ? round2(flow.surplusUnits) : null,
        unmetDemandUnits: flow ? round2(flow.unmetDemandUnits) : null,
        surplusUnitsPooled: flow ? round2(flow.surplusUnitsPooled ?? flow.surplusUnits) : null,
        unmetDemandUnitsPooled: flow
          ? round2(flow.unmetDemandUnitsPooled ?? flow.unmetDemandUnits)
          : null,
      },
      ...(privateSupply
        ? {
            privateSupply: {
              contractedUnits: round2(Math.max(0, privateSupply.contractedUnits)),
              deliveredUnits: round2(Math.max(0, privateSupply.deliveredUnits)),
              consumptionCoveredUnits: round2(consumptionCoveredUnits),
              coveragePercent:
                settledConsumption > 0
                  ? round2(Math.min(100, (consumptionCoveredUnits / settledConsumption) * 100))
                  : 0,
              turn: privateSupply.turn,
              consumptionUnits: round2(settledConsumption),
              ...(privateSupply.previousTurn !== undefined
                ? { previousTurn: privateSupply.previousTurn }
                : {}),
              ...(privateSupply.previousDeliveredUnits !== undefined
                ? { previousDeliveredUnits: round2(privateSupply.previousDeliveredUnits) }
                : {}),
              ...(privateSupply.previousConsumptionUnits !== undefined
                ? { previousConsumptionUnits: round2(privateSupply.previousConsumptionUnits) }
                : {}),
            },
          }
        : {}),
      ...(output > 0 && outputSectorsByCommodity.has(commodity)
        ? { outputSectors: outputSectorsByCommodity.get(commodity) }
        : {}),
    });
  }
  // Largest physical throughput first.
  commodities.sort(
    (a, b) => b.outputUnits + b.consumptionUnits - (a.outputUnits + a.consumptionUnits)
  );

  const regions: CorpCommodityRegion[] = [];
  for (const [stateId, stateMap] of byState) {
    const info = stateInfoById.get(stateId);
    const rows: CorpCommodityRegionRow[] = [];
    for (const [commodity, { output, consumption }] of stateMap) {
      if (output <= 0 && consumption <= 0) continue;
      rows.push({
        commodity,
        label: COMMODITY_LABELS[commodity],
        icon: COMMODITY_ICONS[commodity],
        outputUnits: round2(output),
        consumptionUnits: round2(consumption),
      });
    }
    if (rows.length === 0) continue;
    rows.sort((a, b) => b.outputUnits + b.consumptionUnits - (a.outputUnits + a.consumptionUnits));
    regions.push({
      stateId,
      stateName: info?.name ?? stateId,
      region: info?.region ?? null,
      rows,
    });
  }
  regions.sort((a, b) => a.stateName.localeCompare(b.stateName));

  return { commodities, regions };
}
