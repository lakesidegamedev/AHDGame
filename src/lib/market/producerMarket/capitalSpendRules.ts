/**
 * Construction work as funded demand.
 *
 * A build order is paid in full when placed; in the funded market that cash
 * buys construction work from producers as the order progresses, spread over
 * the build window via `deliveredFraction` (linear for any order with a window, all at
 * landing for all-at-once). Using the delivery schedule keeps money closed: a
 * cancellation refunds undelivered cost only, a shortage speed-up preserves
 * the delivered fraction, so work bought plus any refund never exceeds what
 * the order paid. Unbought work stays in the existing sink.
 *
 * Pure: build orders in, per-country purchase lines out.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { sectorCapexBasket } from "@/lib/corporations/rules/capexBom";
import { isMaterialBuildOrder } from "@/lib/corporations/rules/materialCapex";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import type { SectorBuildOrder } from "@/lib/db/types";
import { deliveredFraction } from "@/lib/corporations/buildDelivery";
import type { PublicPurchaseLine } from "./publicBuyerRules";

/**
 * What building capacity buys: structures (construction services, building
 * materials, timber), equipment (steel, electronics, vehicles, iron, plastics),
 * software, and the energy, consulting and freight that go with a build. Weights
 * sum to 1. Tunable.
 */
export const CAPITAL_GOODS_BASKET: Readonly<Partial<Record<CommodityType, number>>> = {
  construction_services: 0.28,
  building_materials: 0.14,
  steel: 0.1,
  electronics: 0.1,
  vehicles: 0.07,
  software: 0.07,
  timber: 0.07,
  energy: 0.04,
  consulting_services: 0.04,
  freight: 0.04,
  iron: 0.03,
  plastics: 0.02,
};

export type BuildOrderWork = Pick<
  SectorBuildOrder,
  | "capexMode"
  | "costPaidAnchor"
  | "materialBudgetAnchor"
  | "startTurn"
  | "onlineTurn"
  | "smooth"
  | "deliveryBaseFraction"
>;

/** Anchor value of the physical construction work done on an order during `turn`. */
export function buildWorkThisTurn(order: BuildOrderWork, turn: number): number {
  // Material-gated orders post physical unit requests via `planMaterialCapexDemand`.
  if (isMaterialBuildOrder(order)) return 0;
  const paid = order.costPaidAnchor;
  if (
    !Number.isFinite(paid) ||
    !(paid > 0) ||
    !Number.isFinite(order.startTurn) ||
    !Number.isFinite(order.onlineTurn)
  )
    return 0;
  // Explicit zero-budget conversion orders mint no construction demand.
  // Regular calendar orders circulate their full paid capex back into capital-goods
  // demand so dominance/financing surcharges do not vanish into a money sink.
  if (order.materialBudgetAnchor === 0) return 0;
  const cost = paid;
  const delivered = (t: number) => deliveredFraction(order as SectorBuildOrder, t);
  const work = cost * (delivered(turn) - delivered(turn - 1));
  return work > 0 ? Math.min(work, cost) : 0;
}

export interface BuildingSector {
  countryId: string;
  stateId: string;
  /** When present, selects that sector type's specific capital-goods BOM. */
  sectorType?: OperatingSectorType;
  buildQueue: readonly BuildOrderWork[];
}

/** Construction buyers per country: this turn's build work across each sector's capital-goods BOM. */
export function investmentBuyerFunding(
  sectors: readonly BuildingSector[],
  turn: number,
  /** Fallback basket for legacy callers that do not pass `sectorType`; absent = CAPITAL_GOODS_BASKET. */
  basket: Readonly<Partial<Record<CommodityType, number>>> = CAPITAL_GOODS_BASKET
): { countryId: string; fundingLocal: number; lines: PublicPurchaseLine[] }[] {
  const byCountry = new Map<string, Map<string, PublicPurchaseLine>>();
  // Sectors share their material mix. Resolve the weights and local
  // delivery rules once per basket, keeping the original addition order.
  const mixes = new Map<
    typeof basket,
    { commodity: CommodityType; weight: number; worldKey: string | null }[]
  >();
  for (const s of sectors) {
    if (!s.countryId) continue;
    const work = s.buildQueue.reduce((sum, o) => sum + buildWorkThisTurn(o, turn), 0);
    if (!(work > 0)) continue;
    const sectorBasket = sectorCapexBasket(s.sectorType) ?? basket;
    let mix = mixes.get(sectorBasket);
    if (!mix) {
      mix = [];
      for (const [commodity, weight] of Object.entries(sectorBasket) as [CommodityType, number][]) {
        if (weight > 0)
          mix.push({
            commodity,
            weight,
            worldKey: isStateScopedCommodity(commodity) ? null : `${commodity}|world`,
          });
      }
      mixes.set(sectorBasket, mix);
    }
    let lines = byCountry.get(s.countryId);
    if (!lines) {
      lines = new Map();
      byCountry.set(s.countryId, lines);
    }
    const localBook = s.stateId ? `state:${s.stateId}` : null;
    for (const { commodity, weight, worldKey } of mix) {
      const book = worldKey ? "world" : localBook;
      if (!book) continue;
      const key = worldKey ?? `${commodity}|${book}`;
      let line = lines.get(key);
      if (!line) {
        line = { commodity, book, amountLocal: 0 };
        lines.set(key, line);
      }
      line.amountLocal += work * weight;
    }
  }
  return [...byCountry]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([countryId, lines]) => {
      const sorted = [...lines].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line);
      return {
        countryId,
        fundingLocal: sorted.reduce((sum, l) => sum + l.amountLocal, 0),
        lines: sorted,
      };
    });
}
