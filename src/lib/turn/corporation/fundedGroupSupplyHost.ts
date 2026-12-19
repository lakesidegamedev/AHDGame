/**
 * Turn-shell coordinator for Funded-Market Group Supply reservations,
 * closing intra-group rebates (up to 100% free transfer between formalized
 * NPP subsidiaries and the parent corporation), and summary persistence.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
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
  type FundedGroupSectorInputFlow,
} from "@/lib/corporations/groups/rules/fundedGroupSupply";
import type { RunFundedProducerTurnStageContext } from "@/lib/turn/corporation/fundedProducerTurn";

/** Serializable per-sector rebate and group-input summary persisted on settlement close meta. */
export interface FundedGroupCloseMeta {
  paidBySector: Record<string, number>;
  receivedBySector: Record<string, number>;
  netDeltaByCorp: Record<string, number>;
  inputsBySector: Record<string, FundedGroupSectorInputFlow[]>;
}

export interface FundedGroupSectorAdjustment {
  paid: number;
  received: number;
  inputs?: readonly FundedGroupSectorInputFlow[];
}

export function readFundedGroupCloseMeta(closeMeta: Record<string, unknown> | undefined): {
  netDeltaByCorp: Record<string, number>;
  forSector: (sectorId: string) => FundedGroupSectorAdjustment | undefined;
} | null {
  const raw = closeMeta?.groupSupplyRebates as FundedGroupCloseMeta | undefined;
  if (!raw) return null;
  const paidBySector = raw.paidBySector ?? {};
  const receivedBySector = raw.receivedBySector ?? {};
  const inputsBySector = raw.inputsBySector ?? {};
  const netDeltaByCorp = raw.netDeltaByCorp ?? {};
  return {
    netDeltaByCorp,
    forSector(sectorId: string) {
      const paid = paidBySector[sectorId] ?? 0;
      const received = receivedBySector[sectorId] ?? 0;
      const inputs = inputsBySector[sectorId];
      if (!(paid > 0) && !(received > 0) && !(inputs && inputs.length > 0)) return undefined;
      return { paid, received, ...(inputs && inputs.length > 0 ? { inputs } : {}) };
    },
  };
}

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
    inputRoutes: context.demand.inputRoutes,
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
  settledProfitByCorp: Map<string, number>,
  planSector?: ReadonlyMap<string, string>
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
    finish(): { transfers: SettlementCloseTransfer[]; meta?: FundedGroupCloseMeta } {
      const { planned, summaries } = collector.finish();
      groupCtx.closed.set(market.tradeReceipt, { turn, summaries });
      for (const [corpId, delta] of planned.netDeltaByCorp) {
        if (settledProfitByCorp.has(corpId)) {
          settledProfitByCorp.set(corpId, settledProfitByCorp.get(corpId)! + delta);
        }
      }
      const sectorOf = (producerId: string) => planSector?.get(producerId) ?? producerId;
      const paidBySector: Record<string, number> = {};
      for (const [producerId, amount] of planned.rebatePaidByProducerId) {
        if (!(amount > 0)) continue;
        const sectorId = sectorOf(producerId);
        paidBySector[sectorId] = (paidBySector[sectorId] ?? 0) + amount;
      }
      const receivedBySector: Record<string, number> = {};
      for (const [producerId, amount] of planned.rebateReceivedByProducerId) {
        if (!(amount > 0)) continue;
        const sectorId = sectorOf(producerId);
        receivedBySector[sectorId] = (receivedBySector[sectorId] ?? 0) + amount;
      }
      const inputsBySector: Record<string, FundedGroupSectorInputFlow[]> = {};
      for (const [producerId, rows] of planned.groupInputsByProducerId) {
        if (rows.length === 0) continue;
        const sectorId = sectorOf(producerId);
        const existing = inputsBySector[sectorId];
        if (!existing) {
          inputsBySector[sectorId] = rows.map((row) => ({ ...row }));
        } else {
          for (const row of rows) {
            const match = existing.find((entry) => entry.commodity === row.commodity);
            if (match) {
              match.units += row.units;
              match.grossAnchor += row.grossAnchor;
              match.rebateAnchor += row.rebateAnchor;
            } else {
              existing.push({ ...row });
            }
          }
        }
      }
      const netDeltaByCorp: Record<string, number> = {};
      for (const [corpId, delta] of planned.netDeltaByCorp) {
        if (delta !== 0) netDeltaByCorp[corpId] = delta;
      }
      const hasMeta =
        Object.keys(paidBySector).length > 0 ||
        Object.keys(receivedBySector).length > 0 ||
        Object.keys(inputsBySector).length > 0;
      return {
        transfers: planned.transfers,
        ...(hasMeta
          ? { meta: { paidBySector, receivedBySector, netDeltaByCorp, inputsBySector } }
          : {}),
      };
    },
  };
}

function buildFundedGroupSupplySummaryOps(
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

export async function persistFundedGroupSupplySummaries(
  db: Db,
  lookups: object,
  turn: number,
  tradeReceipt: ProducerTradeReceipt | undefined
): Promise<void> {
  const ops = buildFundedGroupSupplySummaryOps(lookups, turn, tradeReceipt);
  if (ops.length > 0) await corporationsCollection(db).bulkWrite(ops, { ordered: false });
}
