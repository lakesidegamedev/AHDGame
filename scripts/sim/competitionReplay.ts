import { controlGroupRootByCorpId } from "@/lib/corporations/groups/controlGroups";
import { shareholderVotingPower, totalVotingPower } from "@/lib/corporations/superShares";
import type { Corporation } from "@/lib/db/types/corporation";
import {
  compareCompetitionCredits,
  specialistEfficiency,
  type CompetitionGroup,
} from "./rules/competitionTrial";
import { marketAccountKind } from "@/lib/market/producerMarket/marketAttributionRules";
import {
  forEachProducerTradeFlowIndexed,
  type ProducerTradeReceipt,
} from "@/lib/market/producerMarket/producerQuotes";

type Ownership = Pick<
  Corporation,
  "_id" | "shareholders" | "superShareMultiplier" | "totalShares"
> &
  Parameters<typeof totalVotingPower>[0];

/** Independent corporate roots under one majority voter share one allowance. */
export function competitionGroupIds(companies: readonly Ownership[]) {
  const roots = controlGroupRootByCorpId(companies);
  const rootByOwner = new Map<string, string>();
  const ownerByRoot = new Map<string, string>();
  for (const company of companies) {
    const id = company._id.toString();
    if (roots.get(id) !== id) continue;
    const half = totalVotingPower(company) / 2;
    const owner = company.shareholders
      .find((h) => h.characterId && shareholderVotingPower(company, h) > half)
      ?.characterId?.toString();
    if (!owner) continue;
    ownerByRoot.set(id, owner);
    const first = rootByOwner.get(owner);
    if (!first || id < first) rootByOwner.set(owner, id);
  }
  for (const [id, root] of roots) {
    const owner = ownerByRoot.get(root);
    if (owner) roots.set(id, rootByOwner.get(owner)!);
  }
  return roots;
}

export interface CompetitionCompany {
  id: string;
  groupId: string;
  activeIndustries: number;
  paidRunningCosts: number;
}

export type CompetitionFinances = Omit<
  CompetitionGroup,
  "outsideSales" | "outsidePurchases" | "specialistCosts"
>;

/** Replay a closed turn with all corporate accounts mapped to their ultimate controlling groups. */
export function replayCompetition(
  receipt: ProducerTradeReceipt,
  companies: readonly CompetitionCompany[],
  finances: readonly CompetitionFinances[]
) {
  const groups = new Map(
    finances.map((g) => [
      g.id,
      { ...g, outsideSales: 0, finalSales: 0, outsidePurchases: 0, specialistCosts: 0 },
    ])
  );
  const firms = new Map(companies.map((c) => [c.id, { ...c, offered: 0, outside: 0 }]));
  if (firms.size !== companies.length || groups.size !== finances.length)
    throw new Error("Duplicate competition record");
  for (const c of companies) {
    if (!groups.has(c.groupId) || !Number.isFinite(c.paidRunningCosts) || c.paidRunningCosts < 0)
      throw new Error("Missing group or invalid site costs");
  }
  function account(id: string) {
    const firm = firms.get(id);
    const kind = firm ? "company" : marketAccountKind(id);
    if (!firm && (kind === "company" || kind === "other"))
      throw new Error("Unmapped trading account");
    return { firm, kind, group: firm && groups.get(firm.groupId) };
  }
  const sellers = receipt.offers.map((o) => account(o.accountId));
  const buyers = receipt.orders.map((o) => account(o.accountId));
  const orderById = new Map(receipt.orders.map((o, i) => [o.id, i]));
  const unmatched = new Float64Array(receipt.orders.length);
  const prices = new Map<string, { units: number; paid: number }>();
  let paid = 0;
  for (const f of receipt.fills) {
    if (f.kind !== "sale") continue;
    const index = orderById.get(f.orderId);
    if (index == null) throw new Error("Missing paid order");
    const order = receipt.orders[index];
    unmatched[index] += f.units * f.unitPrice;
    const p = prices.get(order.commodity) ?? { units: 0, paid: 0 };
    p.units += f.units;
    p.paid += f.units * f.unitPrice;
    prices.set(order.commodity, p);
    paid += f.units * f.unitPrice;
  }
  // Common prices only weight product quantities. Actual payments determine credit capacity.
  const weights = receipt.offers.map((o, i) => {
    const p = prices.get(o.commodity);
    const weight = p && p.units > 0 ? p.paid / p.units : 0;
    const firm = sellers[i].firm;
    if (firm) firm.offered += o.units * weight;
    return weight;
  });
  let attributed = 0;
  let related = 0;
  let business = 0;
  let finalSales = 0;
  forEachProducerTradeFlowIndexed(receipt, (sale, i, j, units, _price, amount) => {
    if (!sale || amount <= 0) return;
    attributed += amount;
    unmatched[j] -= amount;
    const seller = sellers[i],
      buyer = buyers[j];
    if (seller.group && seller.group === buyer.group) {
      related += amount;
      return;
    }
    if (buyer.group) buyer.group.outsidePurchases += amount;
    if (!seller.group || !seller.firm) return;
    if (buyer.group) business += amount;
    else if (buyer.kind === "households" || buyer.kind === "publicBuyer") {
      finalSales += amount;
      seller.group.finalSales += amount;
    } else return;
    seller.group.outsideSales += amount;
    seller.firm.outside += units * weights[i];
  });
  // Paid inputs still cost money when a historical fallback lacks the seller link.
  let unmatchedPurchases = 0;
  let overAttributed = 0;
  unmatched.forEach((amount, i) => {
    const group = buyers[i].group;
    if (amount < 0) overAttributed -= amount;
    if (group && amount > 0) {
      group.outsidePurchases += amount;
      unmatchedPurchases += amount;
    }
  });
  let specialists = 0;
  let noOutsideSales = 0;
  for (const firm of firms.values()) {
    if (firm.activeIndustries !== 1 || firm.paidRunningCosts <= 0) continue;
    specialists++;
    if (!firm.outside || !firm.offered) {
      noOutsideSales++;
      continue;
    }
    groups.get(firm.groupId)!.specialistCosts +=
      firm.paidRunningCosts * Math.min(1, firm.outside / firm.offered);
  }
  const rows = [...groups.values()];
  const priorRevenue = rows.reduce((total, row) => total + row.priorRevenue, 0);
  return {
    turn: receipt.turn,
    paid,
    attributed,
    unattributed: paid - attributed,
    unmatchedPurchases,
    overAttributed,
    related,
    business,
    finalSales,
    specialists,
    noOutsideSales,
    inputs: rows,
    efficiency: rows.map((g) =>
      specialistEfficiency(g, priorRevenue > 0 ? g.priorRevenue / priorRevenue : 0)
    ),
    gross: compareCompetitionCredits(rows, false),
    net: compareCompetitionCredits(rows),
    protectFinalSales: compareCompetitionCredits(
      rows.map((g) => ({
        ...g,
        outsidePurchases: Math.min(g.outsidePurchases, Math.max(0, g.outsideSales - g.finalSales)),
      }))
    ),
  };
}
