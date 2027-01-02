/**
 * Carries out a player company's standing order to expand: sets aside its share
 * of revenue and buys whole plants at the sites worth the most
 * (corporations/rules/expansion). Growth only. It never founds, sells, retools,
 * borrows or touches a price or a budget.
 *
 * Returns the same decision shape the NPP brain does, so cash, ledger rows and
 * demand claims go through the one write path.
 */
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { NppCorpDecision, NppPlantsContext } from "@/lib/turn/npp/corpDecisionTypes";
import type { PlacementSignals } from "@/lib/turn/npp/marketSignals";
import {
  expansionFunds,
  expansionWorth,
  lastingShortage,
  fillsWholePlant,
  plantsForShortage,
  type CorporationExpansion,
  type ExpansionHold,
  type ExpansionOrder,
} from "@/lib/corporations/rules/expansion";
import { freeOwnSupply } from "@/lib/corporations/rules/freeOwnSupply";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPACITY_BUILD_TURNS } from "@/lib/constants/capacityEconomy";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { pacedBuildTurns, queuedUndeliveredUnitsTotal } from "@/lib/corporations/rules/capexPacing";
import {
  hasProtectedConstructionProperty,
  unprotectedConstructionPropertyFilter,
} from "@/lib/corporations/securedConstructionProperty";
import { demandClaimKeyOf } from "@/lib/turn/npp/demandClaimsShell";
import { bucketKey } from "@/lib/market/marketBuckets";
import { nppOperatingCapacityUnits } from "@/lib/turn/npp/rules/fundedSellThrough";
import { extractionGrowthHeadroom } from "@/lib/turn/npp/fragileMarketSupply";
import { growthEvidenceGate } from "@/lib/turn/npp/rules/growthEvidenceGate";
import { corpHeldByCashCut } from "@/lib/turn/npp/rules/cashCutHold";
import { nppSectorProfitability } from "@/lib/turn/npp/sectorProfitability";
import {
  NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH,
  NPP_REINVEST_MAX_SECTORS_PER_TURN,
} from "@/lib/turn/npp/nppCorporationTuning";
import { priceCapacityOrder } from "./capacityOrderPrice";
import { createBuildDominanceReader } from "./buildDominance";

export interface ExpansionDecisionContext {
  corp: Corporation & { expansion: CorporationExpansion };
  sectors: CorporateSector[];
  plants: NppPlantsContext;
  signals: PlacementSignals;
  turn: number;
  now: Date;
  fundedWorldEpoch: string | undefined;
  stateControlled: ReadonlySet<string>;
  /** Company sales last turn, in company money. */
  revenuePerTurnLocal: number;
  /** Cash the order must leave in the company. */
  cashFloorLocal: number;
  acumen: number;
  techGrowthCostMultiplierOf: (sector: CorporateSector) => number;
  localShareOf: (sector: CorporateSector) => number;
  toCorpLocal: (amountAnchor: number) => number;
  toAnchor: (amountLocal: number) => number;
  /** Sector money per day, restated in company money. */
  sectorToCorpLocal: (amount: number, sector: CorporateSector) => number;
  /** Sector money for each unit of anchor money. */
  hostPerAnchorOf: (sector: CorporateSector) => number;
}

interface Site {
  sector: CorporateSector;
  countryId: string;
  plantUnits: number;
  plants: number;
  worth: number;
}

/** Sites that earn for the company (goods they hand its other sites count), sell what they make and face a lasting shortage of a whole plant or more. */
function rankSites(ctx: ExpansionDecisionContext): {
  sites: Site[];
  seen: Record<string, number>;
} {
  const { corp, plants, signals, turn } = ctx;
  const before = corp.expansion.seen ?? {};
  const seen: Record<string, number> = {};
  const sites: Site[] = [];
  for (const { sector, income } of nppSectorProfitability(
    ctx.sectors,
    plants,
    ctx.hostPerAnchorOf
  )) {
    const countryId = sector.countryId ?? corp.countryId;
    const stock = sector.capitalStock ?? 0;
    const capacity = nppOperatingCapacityUnits(sector, ctx.fundedWorldEpoch) ?? stock;
    if (
      !(stock > 0) ||
      !(capacity > 0) ||
      !((sector.producedUnits ?? 0) > 0) ||
      !(income > 0) ||
      sector.mothballed === true ||
      (sector.activeCapacityPercent ?? 100) < 100 ||
      sector.embargoSuspended === true ||
      sector.forSale ||
      hasProtectedConstructionProperty(sector) ||
      (sector.buildQueue?.length ?? 0) >= NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH ||
      ctx.stateControlled.has(bucketKey(sector.stateId, sector.sectorType)) ||
      growthEvidenceGate(sector, { autopilot: false, fundedWorldEpoch: ctx.fundedWorldEpoch }) ||
      (sector.sectorType === "extraction" && !(extractionGrowthHeadroom(sector, signals, turn) > 0))
    )
      continue;
    const missing =
      signals.unmetDemandUnitsOf?.(
        { stateId: sector.stateId, countryId, sectorType: sector.sectorType },
        { aggregate: "mean", strategyId: sector.strategyId ?? null }
      ) ?? null;
    const plantUnits = plantSizeForSector(sector);
    if (missing === null || !fillsWholePlant(missing, plantUnits)) continue;
    const id = sector._id.toString();
    seen[id] = Math.round(missing);
    const lasting = lastingShortage(missing, before[id]);
    // Never more than double a site in one turn.
    const wanted = Math.min(
      plantsForShortage(lasting, plantUnits),
      Math.max(1, Math.floor(stock / plantUnits))
    );
    if (!(wanted > 0)) continue;
    const perUnit = (amount: number) => ctx.sectorToCorpLocal(amount, sector) / capacity;
    const given = (freeOwnSupply(sector)?.given ?? 0) * ctx.hostPerAnchorOf(sector) * TURNS_PER_DAY;
    const worth = expansionWorth({
      focus: corp.expansion.focus,
      orderUnits: wanted * plantUnits,
      missingUnits: lasting,
      salesPerUnit: perUnit((sector.realizedRevenue ?? sector.revenue ?? 0) + given),
      profitPerUnit: perUnit(income),
    });
    if (worth > 0) sites.push({ sector, countryId, plantUnits, plants: wanted, worth });
  }
  sites.sort(
    (a, b) => b.worth - a.worth || (a.sector._id.toString() < b.sector._id.toString() ? -1 : 1)
  );
  return { sites, seen };
}

export function decideCompanyExpansion(ctx: ExpansionDecisionContext): NppCorpDecision {
  const { corp, sectors, plants, turn, now, toCorpLocal, toAnchor } = ctx;
  const plan = corp.expansion;
  const { sites, seen } = rankSites(ctx);
  const idleForCash = corpHeldByCashCut(sectors, ctx.fundedWorldEpoch, turn);
  const spareCashLocal = idleForCash ? 0 : (corp.liquidCapital ?? 0) - ctx.cashFloorLocal;
  const opening = expansionFunds({
    savedLocal: toCorpLocal(plan.savedAnchor ?? 0),
    revenuePerTurnLocal: ctx.revenuePerTurnLocal,
    sharePct: plan.sharePct,
    spareCashLocal,
  });

  const dominance = createBuildDominanceReader({ corp, sectors, turn, plants });
  const sectorUpdates: NppCorpDecision["sectorUpdates"] = [];
  const reinvestments: NonNullable<NppCorpDecision["reinvestments"]> = [];
  const demandClaims: NonNullable<NppCorpDecision["demandClaims"]> = [];
  const orders: ExpansionOrder[] = [];
  const ordered = new Set<string>();
  let left = opening;
  let waitingFor: { site: Site; costAnchor: number } | null = null;

  for (const site of sites) {
    if (orders.length >= NPP_REINVEST_MAX_SECTORS_PER_TURN) break;
    const { sector, countryId, plantUnits } = site;
    // Sites selling into one market share one shortage, so an order placed a
    // moment ago may already cover it. The next turn reads what is left.
    const market = demandClaimKeyOf({ ...sector, countryId });
    if (ordered.has(market)) continue;
    const quote = (count: number) =>
      priceCapacityOrder({
        plants,
        sector,
        countryId,
        units: count * plantUnits,
        marketSharePercent: ctx.localShareOf(sector),
        nationalMarketSharePercent:
          plants.nationalShareOf?.(corp._id, countryId, sector.sectorType) ?? 0,
        commodityDominanceRatio: dominance(sector, count * plantUnits),
        acumen: ctx.acumen,
        techGrowthCostMultiplier: ctx.techGrowthCostMultiplierOf(sector),
      });
    let count = 1;
    let priced = quote(1);
    if (!(priced.costAnchor > 0)) continue;
    if (toCorpLocal(priced.costAnchor) > left) {
      // Save for the best site instead of spending the money on a worse one.
      waitingFor = { site, costAnchor: priced.costAnchor };
      break;
    }
    const most = Math.min(site.plants, Math.floor(left / toCorpLocal(priced.costAnchor)));
    if (most > 1) {
      // A large order costs more a plant, so it may not fit where one plant did.
      const larger = quote(most);
      if (toCorpLocal(larger.costAnchor) <= left) {
        count = most;
        priced = larger;
      }
    }
    const units = count * plantUnits;
    const buildTurns = pacedBuildTurns({
      baseTurns: Math.max(1, CAPACITY_BUILD_TURNS(sector.sectorType)),
      unitsOrdered: units,
      plantUnits,
      queuedUndeliveredUnits: queuedUndeliveredUnitsTotal(sector.buildQueue, turn),
    });
    const order = priced.orderOver(turn, buildTurns);
    const costLocal = toCorpLocal(priced.costAnchor);
    left -= costLocal;
    ordered.add(market);
    // A delta, never a whole-array `$set`: the turn may have landed older orders.
    sectorUpdates.push({
      filter: {
        _id: sector._id,
        corporationId: corp._id,
        ...unprotectedConstructionPropertyFilter(),
      },
      update: { $set: { updatedAt: now }, $push: { buildQueue: order } },
    });
    reinvestments.push({
      sectorId: sector._id,
      sectorType: sector.sectorType,
      units,
      costAnchor: priced.costAnchor,
      costLocal,
      onlineTurn: order.onlineTurn,
    });
    demandClaims.push({
      stateId: sector.stateId,
      countryId,
      sectorType: sector.sectorType,
      units,
      ...(sector.sectorType === "extraction" ? { strategyId: sector.strategyId ?? null } : {}),
    });
    orders.push({
      turn,
      sectorId: sector._id.toString(),
      plants: count,
      units,
      costAnchor: priced.costAnchor,
    });
  }

  let hold: ExpansionHold | null = null;
  if (waitingFor) hold = spareCashLocal > 0 ? "saving" : "cash";
  else if (orders.length === 0) hold = "no_room";
  return {
    corpId: corp._id,
    updates: {
      "expansion.savedAnchor": toAnchor(Math.max(0, left)),
      "expansion.seen": seen,
      "expansion.hold": hold,
      "expansion.nextSectorId": waitingFor ? waitingFor.site.sector._id.toString() : null,
      "expansion.nextCostAnchor": waitingFor ? waitingFor.costAnchor : null,
      ...(orders.length > 0 ? { "expansion.lastOrders": orders } : {}),
      updatedAt: now,
    },
    liquidCapitalDelta: left - opening,
    cashFloorLocal: ctx.cashFloorLocal,
    sectorUpdates,
    reinvestments,
    demandClaims,
  };
}
