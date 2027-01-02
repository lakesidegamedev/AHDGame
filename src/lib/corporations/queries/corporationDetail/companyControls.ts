/** What the CEO's control panel shows: the settings its sites run on and last turn's figures per good. */
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commodities";
import { writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { ownSiteDeliveries } from "@/lib/corporations/ownSiteDeliveries";
import { loadReceiptLanePrices } from "@/lib/corporations/queries/receiptLanePrices";
import {
  readCompanyControls,
  type CompanyControls,
  type SiteGoods,
} from "@/lib/corporations/rules/companyControls";
import type { ControlPanelGood } from "@/lib/corporations/rules/controlPanel";
import { outputCommodities } from "@/lib/corporations/rules/primaryOutput";
import type { CorporationExpansion, ExpansionHold } from "@/lib/corporations/rules/expansion";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { fundedReceiptUnitCostByCommodity } from "@/lib/market/sellerPricing/rules";
import { loadCollectiveAgreementEffects } from "@/lib/unions/collectiveAgreementEffects";
import type { SectorCurrencyRestatement } from "./currencyRestatement";

export interface ExpansionView {
  sharePct: number;
  focus: CorporationExpansion["focus"];
  /** Set aside so far, in company money. */
  saved: number;
  hold: ExpansionHold | null;
  next: { sectorId: string; cost: number } | null;
  lastOrders: { sectorId: string; plants: number; cost: number; turn: number }[];
}

export interface CompanyControlsView extends CompanyControls {
  goods: ControlPanelGood[];
  expansion: ExpansionView;
  /** Lowest pay a union agreement allows, in percent of industry pay, one entry per covered site. */
  wageFloors: number[];
}

const positive = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0);

interface Tally {
  offered: number;
  sold: number;
  revenue: number;
  marketValue: number;
  marketUnits: number;
  made: number;
  cost: number;
  costUnits: number;
  stock: number;
  sites: number;
  main: boolean;
  inputCost: number;
  outputValue: number;
  ownSupplyValue: number;
}

const emptyTally = (): Tally => ({
  offered: 0,
  sold: 0,
  revenue: 0,
  marketValue: 0,
  marketUnits: 0,
  made: 0,
  cost: 0,
  costUnits: 0,
  stock: 0,
  sites: 0,
  main: false,
  inputCost: 0,
  outputValue: 0,
  ownSupplyValue: 0,
});

/** Last turn's figures per good across every site, in company money. */
function goodsView(
  entries: readonly SiteGoods<CorporateSector>[],
  input: {
    currentTurn: number;
    lanePrices: Readonly<Record<string, number | undefined>>;
    demandRatioOf: (commodity: string) => number | null;
    usualPricePct: number | null;
    toLocal: (anchor: number) => number;
  }
): ControlPanelGood[] {
  const tallies = new Map<string, Tally>();
  const tally = (commodity: string) => {
    const existing = tallies.get(commodity);
    if (existing) return existing;
    const created = emptyTally();
    tallies.set(commodity, created);
    return created;
  };
  for (const { site, goods } of entries) {
    goods.forEach((commodity, i) => {
      const row = tally(commodity);
      row.sites++;
      if (i === 0) row.main = true;
    });
    const receipt = site.producerSettlement;
    if (!receipt || receipt.turn < input.currentTurn - 1) continue;
    const costs = fundedReceiptUnitCostByCommodity(receipt, input.lanePrices);
    for (const product of receipt.products ?? []) {
      // A site that has just changed method can still hold its old goods; they have no setting here.
      if (!goods.includes(product.commodity)) continue;
      const row = tally(product.commodity);
      const offered = Math.max(
        0,
        positive(product.offeredUnits) - positive(product.internalDeliveredUnits)
      );
      const made = positive(product.producedUnits);
      row.offered += offered;
      row.sold += positive(product.soldUnits);
      row.revenue += positive(product.revenue);
      row.made += made;
      const market = positive(input.lanePrices[laneKeyOf(product.commodity, product.book)]);
      if (market > 0) {
        const units = offered || made || 1;
        row.marketValue += market * units;
        row.marketUnits += units;
      }
      const cost = positive(costs.get(product.commodity));
      if (cost > 0 && made > 0) {
        row.cost += cost * made;
        row.costUnits += made;
      }
    }
    for (const stock of receipt.outputStock ?? [])
      if (goods.includes(stock.commodity)) tally(stock.commodity).stock += positive(stock.units);
    if (goods.length > 0) {
      const main = tally(goods[0]);
      const handedOver = ownSiteDeliveries(receipt, input.currentTurn)?.valueAnchor ?? 0;
      main.inputCost += positive(receipt.inputsConsumed);
      main.outputValue += positive(receipt.revenue) + handedOver;
      main.ownSupplyValue += handedOver;
    }
  }
  const { toLocal } = input;
  return [...tallies]
    .map(([commodity, row]) => ({
      commodity,
      label: COMMODITY_LABELS[commodity as CommodityType] ?? commodity,
      marketUnitPrice: row.marketUnits > 0 ? toLocal(row.marketValue / row.marketUnits) : 0,
      paidUnitPrice: row.sold > 0 ? toLocal(row.revenue / row.sold) : null,
      unitCost: row.costUnits > 0 ? toLocal(row.cost / row.costUnits) : null,
      offeredUnits: row.offered,
      soldUnits: row.sold,
      bookDemandRatio: input.demandRatioOf(commodity),
      stockUnits: row.stock,
      madeUnits: row.made,
      usualPricePct: input.usualPricePct,
      main: row.main,
      sites: row.sites,
      inputCost: toLocal(row.inputCost),
      outputValue: toLocal(row.outputValue),
      ownSupplyValue: toLocal(row.ownSupplyValue),
    }))
    .sort((a, b) => b.outputValue - a.outputValue || a.label.localeCompare(b.label));
}

export async function loadCompanyControls(
  db: Db,
  input: {
    corporation: Corporation;
    sectors: readonly CorporateSector[];
    currentTurn: number;
    restatement: SectorCurrencyRestatement;
    balances: ReadonlyMap<string, { supply: number; demand: number }>;
  }
): Promise<CompanyControlsView> {
  const { corporation, sectors, currentTurn, restatement, balances } = input;
  const entries: SiteGoods<CorporateSector>[] = sectors.map((site) => ({
    site,
    goods: outputCommodities(site),
  }));
  const latest = sectors.reduce<CorporateSector["producerSettlement"]>(
    (best, { producerSettlement }) =>
      producerSettlement && (!best || producerSettlement.turn > best.turn)
        ? producerSettlement
        : best,
    undefined
  );
  const [{ laneClearingPrices = {} }, { wageFloorBySectorId }] = await Promise.all([
    loadReceiptLanePrices(db, {
      worldEpochId: latest?.worldEpoch,
      receiptTurn: latest?.turn,
      currentTurn,
    }),
    loadCollectiveAgreementEffects(db, currentTurn),
  ]);
  const toLocal = (anchor: number) =>
    writeCorpEconomicLocal(anchor, restatement.corpCurrency, restatement.corpRate);
  const plan = corporation.expansion;
  return {
    ...readCompanyControls(entries),
    goods: goodsView(entries, {
      currentTurn,
      lanePrices: laneClearingPrices,
      demandRatioOf: (commodity) => {
        const balance = balances.get(commodity);
        return balance && balance.supply > 0 && balance.demand >= 0
          ? balance.demand / balance.supply
          : null;
      },
      usualPricePct:
        typeof corporation.brandPostureNorm === "number"
          ? Math.round(corporation.brandPostureNorm * 100)
          : null,
      toLocal,
    }),
    wageFloors: sectors.flatMap((site) => {
      const floor = wageFloorBySectorId.get(site._id.toString());
      return floor ? [Math.round(floor * 100)] : [];
    }),
    expansion: {
      sharePct: plan?.sharePct ?? 0,
      focus: plan?.focus ?? "profit",
      saved: toLocal(plan?.savedAnchor ?? 0),
      hold: plan?.hold ?? null,
      next:
        plan?.nextSectorId && plan.nextCostAnchor
          ? { sectorId: plan.nextSectorId, cost: toLocal(plan.nextCostAnchor) }
          : null,
      lastOrders: (plan?.lastOrders ?? []).map((order) => ({
        sectorId: order.sectorId,
        plants: order.plants,
        cost: toLocal(order.costAnchor),
        turn: order.turn,
      })),
    },
  };
}
