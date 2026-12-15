/**
 * Turn-shell coordinator for Funded-Market Group Supply reservations,
 * closing intra-group rebates (up to 100% free transfer between formalized
 * NPP subsidiaries and the parent corporation), and summary persistence.
 */
import { ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { ProducerTradeReceipt } from "@/lib/market/producerMarket/producerQuotes";
import type {
  EconomyResult,
  SettlementCloseTransfer,
} from "@/lib/market/producerMarket/settlement";
import { resolveGroupRows } from "@/lib/corporations/groups/groupMembership";
import { groupOperator } from "@/lib/corporations/groups/operator";
import { clampGroupDiscount } from "@/lib/corporations/groups/rules/discounts";
import {
  buildFundedGroupSupplyReservations,
  prepareGroupSettlement,
  summarizeFundedGroupSupply,
  type FundedGroupMember,
} from "@/lib/corporations/groups/rules/fundedGroupSupply";
import type { RunFundedProducerTurnStageContext } from "@/lib/turn/corporation/fundedProducerTurn";

interface FundedGroupTurnContext {
  groupRows: ReturnType<typeof resolveGroupRows>;
  members: Map<string, FundedGroupMember>;
  policyByRootId: Map<string, "independent" | "members">;
  discountByRootId: Map<string, number>;
  groupSupplyPlan: ReturnType<typeof buildFundedGroupSupplyReservations>;
  closed: WeakMap<
    ProducerTradeReceipt,
    { turn: number; summaries: ReturnType<typeof summarizeFundedGroupSupply> }
  >;
}

const fundedGroupContextByLookups = new WeakMap<object, FundedGroupTurnContext>();

export function prepareFundedGroupSupplyContext(
  context: RunFundedProducerTurnStageContext,
  marketFirstAccountSet?: ReadonlySet<string>
): ReturnType<typeof buildFundedGroupSupplyReservations> {
  const groupRows = resolveGroupRows(context.lookups.corporations);
  const members = new Map<string, FundedGroupMember>();
  const policyByRootId = new Map<string, "independent" | "members">();
  const discountByRootId = new Map<string, number>();

  for (const corp of context.lookups.corporations) {
    const id = corp._id.toHexString();
    const rootId = groupRows.rootByCorpId.get(id);
    if (!rootId) continue;
    const root = context.corpById.get(rootId) ?? context.lookups.corpById?.get(rootId);
    if (
      !root ||
      root.subsidiaryFormalizedAtTurn != null ||
      root.countryOwnerId ||
      root.suspended ||
      root.ceoVacant ||
      !root.ceoId
    ) {
      continue;
    }
    const policy = root.groupManagement?.supplyPolicy ?? "independent";
    policyByRootId.set(rootId, policy);
    discountByRootId.set(rootId, clampGroupDiscount(root.groupManagement?.supplyDiscount));
    members.set(id, {
      ...groupOperator(corp, rootId),
      policy,
      preference: corp.groupReceiving,
      ...(corp.blockedTradeCorporationIds?.length
        ? { blockedTradeIds: new Set(corp.blockedTradeCorporationIds) }
        : {}),
    });
  }

  const groupSupplyPlan = buildFundedGroupSupplyReservations({
    turn: context.turn,
    ownSitesFirst: context.input.env.ownSitesFirst === true,
    marketFirstAccounts: marketFirstAccountSet,
    electricityEnforced: context.demand.electricityNetwork?.mode === "enforced",
    membersByRootId: groupRows.membersByRootId,
    rootByCorpId: groupRows.rootByCorpId,
    members,
    plans: context.demand.preparedSectors.map((row) => row.plan),
    countryByProducer: context.demand.planCountry,
    eligibleOffersByOrder: context.demand.eligibleOffersByOrder,
  });

  fundedGroupContextByLookups.set(context.lookups, {
    groupRows,
    members,
    policyByRootId,
    discountByRootId,
    groupSupplyPlan,
    closed: new WeakMap(),
  });

  return groupSupplyPlan;
}

/**
 * Applies equal-and-opposite intra-group rebates at settlement close, updating
 * closingCash and settledProfitByCorp before AI profit distributions run so
 * suppliers never distribute dividends on rebated revenue.
 */
export function prepareFundedGroupClose(
  lookups: object,
  turn: number,
  market: EconomyResult,
  closingCash: Map<string, number>,
  settledProfitByCorp: Map<string, number>
) {
  const groupCtx = fundedGroupContextByLookups.get(lookups);
  if (!groupCtx || groupCtx.groupRows.membersByRootId.size === 0 || !market.tradeReceipt) {
    return undefined;
  }
  const collector = prepareGroupSettlement({
    turn,
    membersByRootId: groupCtx.groupRows.membersByRootId,
    policyByRootId: groupCtx.policyByRootId,
    blockedLanesByRoot: groupCtx.groupSupplyPlan.blockedLanesByRoot,
    tradeReceipt: market.tradeReceipt,
    rootByCorpId: groupCtx.groupRows.rootByCorpId,
    members: groupCtx.members,
    discountByRootId: groupCtx.discountByRootId,
    reservationMetaByOrderId: groupCtx.groupSupplyPlan.reservationMetaByOrderId,
    closingCash,
  });
  return {
    ...collector,
    finish(): SettlementCloseTransfer[] {
      const { planned, summaries } = collector.finish();
      groupCtx.closed.set(market.tradeReceipt, { turn, summaries });
      for (const [corpId, delta] of planned.netDeltaByCorp) {
        if (settledProfitByCorp.has(corpId)) {
          settledProfitByCorp.set(corpId, settledProfitByCorp.get(corpId)! + delta);
        }
      }
      return planned.transfers;
    },
  };
}

export function buildFundedGroupSupplySummaryOps(
  lookups: object,
  turn: number,
  tradeReceipt: ProducerTradeReceipt | undefined
): AnyBulkWriteOperation<Corporation>[] {
  const groupCtx = fundedGroupContextByLookups.get(lookups);
  if (!groupCtx || groupCtx.groupRows.membersByRootId.size === 0 || !tradeReceipt) {
    return [];
  }
  // A retry can supply a different frozen receipt for the same turn.
  const closed = groupCtx.closed.get(tradeReceipt);
  const summaries =
    closed?.turn === turn
      ? closed.summaries
      : summarizeFundedGroupSupply({
          turn,
          tradeReceipt,
          membersByRootId: groupCtx.groupRows.membersByRootId,
          rootByCorpId: groupCtx.groupRows.rootByCorpId,
          policyByRootId: groupCtx.policyByRootId,
          discountByRootId: groupCtx.discountByRootId,
          reservationMetaByOrderId: groupCtx.groupSupplyPlan.reservationMetaByOrderId,
          blockedLanesByRoot: groupCtx.groupSupplyPlan.blockedLanesByRoot,
        });
  return [...summaries.entries()].map(([rootId, summary]) => ({
    updateOne: {
      filter: { _id: new ObjectId(rootId) },
      update: { $set: { groupFundedSupplySummary: summary } },
    },
  }));
}
