import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
/**
 * Import tariffs on a funded producer turn (gameConfig.producerTariffStage).
 *
 * Each importing country gets one tariff account. The tariffs its buyers owe
 * are settled with the market as closing transfers into that account, so the
 * settlement receipt freezes and witnesses them with every other balance
 * change. After settlement the account is emptied into the country's Treasury
 * cash (or, for a country with no budget, out of the world economy). The rates
 * and amounts come from tariffRules.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { producerTradeFlows } from "@/lib/market/producerMarket/rules";
import { summarizeProducerTradeFlows } from "@/lib/market/producerMarket/tradeFlowSummary";
import type {
  EconomyResult,
  SettlementCloseTransfer,
} from "@/lib/market/producerMarket/settlement";
import {
  createFundedTariffsAccumulator,
  fundedTariffs,
  type ImportTariffTable,
} from "@/lib/market/producerMarket/tariffRules";
import {
  automationLevyRevenueMoves,
  batchProducerMoves,
  stateWageWithholdingRevenueMoves,
  tariffRevenueMoves,
  wageWithholdingRevenueMoves,
  type RevenueRow,
} from "@/lib/market/producerMarket/liveFundingRules";
import type { MoneyMove } from "@/lib/banking/moneyMove";
import {
  createAutomationLevyAccumulator,
  type PlantLevy,
} from "@/lib/market/producerMarket/levyCloseRules";
import { automationLevyInputPenalty } from "@/lib/automationPolicy/rules";
import { automationPolicyFor } from "@/lib/automationPolicy/policies";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import { wageTaxRegionKey } from "@/lib/politicalEconomy/rules/householdIncidence";
import type { ProducerWalletScope } from "./producerWallets";
import type { CorporationLookups } from "./types";

/** Countries that can collect a tariff this turn: every importer in the table. */
export function tariffImporters(table: ImportTariffTable | undefined): string[] {
  if (!table) return [];
  const out = new Set<string>();
  for (const key of Object.keys(table)) {
    const [, , importer] = JSON.parse(key) as [string, string, string];
    if (importer) out.add(importer);
  }
  return [...out].sort();
}

/** One tariff/tax collection account per country with a known currency. */
export function tariffCollectorScopes(
  table: ImportTariffTable | undefined,
  currencyOf: (countryId: string) => ProducerWalletScope["currency"] | undefined,
  /** Plants whose countries also collect automation levies through the same account. */
  levies: ReadonlyMap<string, PlantLevy> = new Map(),
  /** Additional countries that collect real household wage withholding through the same account. */
  extraCountries?: Iterable<string>
): ProducerWalletScope[] {
  const countries = new Set([
    ...tariffImporters(table),
    ...[...levies.values()].map((l) => l.countryId),
    ...(extraCountries ?? []),
  ]);
  return [...countries].sort().flatMap((countryId) => {
    const currency = currencyOf(countryId);
    return currency ? [{ kind: "tariffCollector" as const, countryId, currency }] : [];
  });
}

export interface TariffClose {
  transfers: SettlementCloseTransfer[];
  paidByAccount: Map<string, number>;
  meta: {
    collectedByImporter: Record<string, number>;
    paid: number;
    shortfall: number;
    /** Automation levy collected through the same account, when any plant owes one. */
    automationLevy?: {
      collectedByCountry: Record<string, number>;
      paid: number;
      shortfall: number;
    };
  };
}

/**
 * The tariff each buyer owes on this turn's settled cross-border sales, as
 * closing transfers to its country's tariff account, capped at the buyer's
 * closing cash. `closingCash` is reduced in place so later closing transfers
 * plan from what is really left.
 */
export function tariffsAtClose(input: {
  market: EconomyResult;
  table: ImportTariffTable;
  collectorOf: (countryId: string) => string | null;
  closingCash: Map<string, number>;
  trades?: Parameters<typeof fundedTariffs>[0]["trades"];
}): TariffClose {
  const result = fundedTariffs({
    trades: input.trades ?? producerTradeFlows(input.market.tradeReceipt),
    table: input.table,
    collectorOf: input.collectorOf,
    cashOf: (id) => input.closingCash.get(id) ?? 0,
  });
  let paid = 0;
  for (const t of result.transfers) {
    paid += t.amount;
    input.closingCash.set(
      t.fromAccountId,
      (input.closingCash.get(t.fromAccountId) ?? 0) - t.amount
    );
    input.closingCash.set(t.toAccountId, (input.closingCash.get(t.toAccountId) ?? 0) + t.amount);
  }
  return {
    transfers: result.transfers.map((t) => ({
      reason: "import_tariff",
      fromAccountId: t.fromAccountId,
      toAccountId: t.toAccountId,
      amountAnchor: t.amount,
    })),
    paidByAccount: result.paidByAccount,
    meta: {
      collectedByImporter: Object.fromEntries(result.collectedByImporter),
      paid,
      shortfall: result.shortfall,
    },
  };
}

/** The levy each plant owes on its input purchases, by plan id. */
export function plantLevies(
  planSector: ReadonlyMap<string, string>,
  lookups: Pick<CorporationLookups, "sectorsByCorp" | "automationPolicyByCountry">,
  currentTurn: number
): Map<string, PlantLevy> {
  const { sectorsByCorp, automationPolicyByCountry: policyByCountry } = lookups;
  const sectorById = new Map(
    [...sectorsByCorp.values()].flat().map((sector) => [sector._id.toHexString(), sector])
  );
  const out = new Map<string, PlantLevy>();
  if (!policyByCountry) return out;
  for (const [planId, sectorId] of planSector) {
    const sector = sectorById.get(sectorId);
    if (!sector?.countryId) continue;
    const penalty = automationLevyInputPenalty(
      automationPolicyFor(policyByCountry, sector.countryId),
      operatingMethodId(sector, currentTurn)
    );
    if (penalty > 0) out.set(planId, { countryId: sector.countryId, penalty });
  }
  return out;
}

/**
 * Import tariffs and automation levies, both paid by companies into the country's collection
 * account as closing transfers. Tariffs come off first, then levies plan from what is left.
 */
export function collectionsAtClose(input: {
  market: EconomyResult;
  table: ImportTariffTable | undefined;
  levyByPlant: ReadonlyMap<string, PlantLevy>;
  collectors: ReadonlyMap<string, string>;
  closingCash: Map<string, number>;
}): TariffClose | null {
  if (!input.table && !input.levyByPlant.size) return null;
  const collectorOf = (c: string) => input.collectors.get(c) ?? null;
  const tariffAcc = input.table
    ? createFundedTariffsAccumulator({
        table: input.table,
        collectorOf,
        cashOf: (id) => input.closingCash.get(id) ?? 0,
      })
    : null;
  const levyAcc = input.levyByPlant.size
    ? createAutomationLevyAccumulator({
        levyByPlant: input.levyByPlant,
        collectorOf,
        cashOf: (id) => input.closingCash.get(id) ?? 0,
      })
    : null;
  // Reuse the single-pass WeakMap summary of settled trade flows instead of
  // replaying all fills again for tariffs and automation levies.
  const summary = summarizeProducerTradeFlows(input.market.tradeReceipt);
  if (tariffAcc) {
    for (const row of summary.crossBorderSales) {
      tariffAcc.add(
        "sale",
        row.buyerAccountId,
        row.commodity,
        row.amount,
        row.sellerCountry,
        row.buyerCountry
      );
    }
  }
  if (levyAcc) {
    for (const row of summary.saleAmountByOrderId) {
      levyAcc.add("sale", row.orderId, row.buyerAccountId, row.amount);
    }
  }
  let tariffs: TariffClose;
  if (tariffAcc) {
    const result = tariffAcc.finish();
    let paid = 0;
    for (const t of result.transfers) {
      paid += t.amount;
      input.closingCash.set(
        t.fromAccountId,
        (input.closingCash.get(t.fromAccountId) ?? 0) - t.amount
      );
      input.closingCash.set(t.toAccountId, (input.closingCash.get(t.toAccountId) ?? 0) + t.amount);
    }
    tariffs = {
      transfers: result.transfers.map((t) => ({
        reason: "import_tariff",
        fromAccountId: t.fromAccountId,
        toAccountId: t.toAccountId,
        amountAnchor: t.amount,
      })),
      paidByAccount: result.paidByAccount,
      meta: {
        collectedByImporter: Object.fromEntries(result.collectedByImporter),
        paid,
        shortfall: result.shortfall,
      },
    };
  } else {
    tariffs = { transfers: [], paidByAccount: new Map<string, number>(), meta: emptyTariffMeta() };
  }
  if (!levyAcc) return tariffs;
  const close = levyAcc.finish();
  let paid = 0;
  for (const t of close.transfers) {
    paid += t.amount;
    input.closingCash.set(
      t.fromAccountId,
      (input.closingCash.get(t.fromAccountId) ?? 0) - t.amount
    );
    input.closingCash.set(t.toAccountId, (input.closingCash.get(t.toAccountId) ?? 0) + t.amount);
  }
  const paidByAccount = new Map(tariffs.paidByAccount);
  for (const [id, amount] of close.paidByAccount)
    paidByAccount.set(id, (paidByAccount.get(id) ?? 0) + amount);
  return {
    transfers: [
      ...tariffs.transfers,
      ...close.transfers.map((t) => ({
        reason: "automation_levy",
        fromAccountId: t.fromAccountId,
        toAccountId: t.toAccountId,
        amountAnchor: t.amount,
      })),
    ],
    paidByAccount,
    meta: {
      ...tariffs.meta,
      automationLevy: {
        collectedByCountry: Object.fromEntries(close.collectedByCountry),
        paid,
        shortfall: close.shortfall,
      },
    },
  };
}

function emptyTariffMeta(): TariffClose["meta"] {
  return { collectedByImporter: {}, paid: 0, shortfall: 0 };
}

/**
 * Empties each tariff account: into Treasury cash where the country has a budget. The part
 * that was levied on automation methods is swept as its own flow, the rest as tariffs.
 */
export function tariffSweepMoves(input: {
  worldEpoch: string;
  turn: number;
  collectors: readonly { countryId: string; walletId: string; currency: string }[];
  heldLocal: ReadonlyMap<string, number>;
  settledAccounts?: readonly { id: string; cash: number }[];
  resetTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  budgetIdOf: (countryId: string) => string | null;
  rateOf: (currency: string) => number;
  /** Automation levy collected per country this turn, anchor units. */
  levyAnchorByCountry?: ReadonlyMap<string, number> | Record<string, number>;
  /** Federal household wage withholding collected per country this turn, anchor units. */
  federalWageWithholdingAnchorByCountry?: ReadonlyMap<string, number> | Record<string, number>;
  /** State household income tax withholding collected per country -> stateId, anchor units. */
  stateWageWithholdingAnchorByCountryState?: Readonly<Record<string, Record<string, number>>>;
  /** Budget IDs by country and state. Older snapshots used just the state. */
  stateBudgetIdByState?: ReadonlyMap<string, string>;
}): MoneyMove[] {
  const readCountryAnchor = (
    src: ReadonlyMap<string, number> | Record<string, number> | undefined,
    countryId: string
  ): number => {
    const v =
      src instanceof Map ? src.get(countryId) : (src as Record<string, number>)?.[countryId];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  };
  const tariffRows: RevenueRow[] = [];
  const levyRows: typeof tariffRows = [];
  const wageWithholdingRows: typeof tariffRows = [];
  const stateWageRows: {
    countryId: string;
    walletId: string;
    currencyCode: string;
    localPerAnchor: number;
    debitLocal: number;
    credits: { stateBudgetId: string; amountLocal: number }[];
  }[] = [];
  // A retry can find a partly drained collector. Rebuild the original split
  // from the frozen close and let the journal skip any completed payments.
  const frozen = new Map<string, number>();
  if (input.settledAccounts) {
    const ids = new Set(input.collectors.map((c) => c.walletId));
    for (const a of input.settledAccounts) if (ids.has(a.id)) frozen.set(a.id, a.cash);
  }
  for (const c of input.collectors) {
    const localPerAnchor = input.rateOf(c.currency);
    const anchor = frozen.get(c.walletId);
    const held =
      anchor === undefined ? (input.heldLocal.get(c.walletId) ?? 0) : anchor * localPerAnchor;
    if (!(Number.isFinite(held) && held > 0)) continue;
    let remaining = held;
    const levy = Math.min(
      remaining,
      readCountryAnchor(input.levyAnchorByCountry, c.countryId) * localPerAnchor
    );
    remaining = Math.max(0, remaining - levy);
    let fedWithholding = Math.min(
      remaining,
      readCountryAnchor(input.federalWageWithholdingAnchorByCountry, c.countryId) * localPerAnchor
    );
    remaining = Math.max(0, remaining - fedWithholding);

    const stateMap = input.stateWageWithholdingAnchorByCountryState?.[c.countryId];
    const credits: { stateBudgetId: string; amountLocal: number }[] = [];
    if (stateMap && remaining > 0) {
      for (const stateId of Object.keys(stateMap).sort()) {
        const anchorAmt = stateMap[stateId] ?? 0;
        if (!(anchorAmt > 0) || !(remaining > 0)) continue;
        const budgetId =
          input.stateBudgetIdByState?.get(wageTaxRegionKey(c.countryId, stateId)) ??
          input.stateBudgetIdByState?.get(stateId);
        if (!budgetId) throw new Error("Missing state budget for wage withholding");
        const amountLocal = Math.min(remaining, anchorAmt * localPerAnchor);
        if (amountLocal > 0) {
          credits.push({ stateBudgetId: budgetId, amountLocal });
          remaining = Math.max(0, remaining - amountLocal);
        }
      }
    }

    if (fedWithholding > 0 || credits.length) {
      // Only a material remainder is tariff revenue. Replay debits in journal order
      // so the last transfer spends exactly the remaining local currency.
      if (remaining <= Number.EPSILON * held * (4 + credits.length)) remaining = 0;
      const afterLevy = held - remaining - levy;
      if (credits.length) {
        const debitLocal = afterLevy - fedWithholding;
        const prior = credits.slice(0, -1).reduce((sum, credit) => sum + credit.amountLocal, 0);
        credits[credits.length - 1].amountLocal = debitLocal - prior;
        stateWageRows.push({
          countryId: c.countryId,
          walletId: c.walletId,
          currencyCode: c.currency,
          localPerAnchor,
          debitLocal,
          credits,
        });
      } else {
        fedWithholding = afterLevy;
      }
    }

    const row = {
      countryId: c.countryId,
      walletId: c.walletId,
      currencyCode: c.currency,
      localPerAnchor,
      budgetId: input.budgetIdOf(c.countryId),
      resetTarget: input.resetTargets?.get(c.countryId),
    };
    if (levy > 0) levyRows.push({ ...row, amountLocal: levy });
    if (fedWithholding > 0) wageWithholdingRows.push({ ...row, amountLocal: fedWithholding });
    if (remaining > 0) tariffRows.push({ ...row, amountLocal: remaining });
  }
  return [
    ...tariffRevenueMoves(input.worldEpoch, input.turn, tariffRows),
    ...automationLevyRevenueMoves(input.worldEpoch, input.turn, levyRows),
    ...wageWithholdingRevenueMoves(input.worldEpoch, input.turn, wageWithholdingRows),
    ...stateWageWithholdingRevenueMoves(input.worldEpoch, input.turn, stateWageRows),
  ];
}

/**
 * Stores this turn's automation levy receipts on each budget so the budget can show the line.
 * A budget that received none this turn is reset to zero.
 */
export async function recordLevyReceipts(
  db: Db,
  moves: readonly MoneyMove[],
  budgetIds?: ReadonlyMap<string, string>
): Promise<void> {
  const levied = moves.filter((m) => m.kind === "producer_automation_levy_treasury");
  const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
  const ids: string[] = [];
  for (const move of levied) {
    const credit = move.legs.find((l) => l.kind === "credit");
    const id =
      credit?.collection === "resetNationalTreasuries"
        ? budgetIds?.get(String(credit.filter?._id))
        : credit?.filter?._id;
    if (typeof id !== "string") continue;
    ids.push(id);
    ops.push({
      updateOne: {
        filter: { _id: id },
        update: { $set: { automationLevyReceiptsLocal: credit!.amount } },
      },
    });
  }
  ops.push({
    updateMany: {
      filter: { _id: { $nin: ids }, automationLevyReceiptsLocal: { $gt: 0 } },
      update: { $set: { automationLevyReceiptsLocal: 0 } },
    },
  });
  await (await getFederalBudgetCollection(db)).bulkWrite(ops, { ordered: false });
}

/** One batched money move per sweep kind, so each kind pays one journal claim. */
export function sweepBatches(
  worldEpoch: string,
  turn: number,
  moves: readonly MoneyMove[]
): MoneyMove[][] {
  return [...new Set(moves.map((m) => m.kind))].map((kind) =>
    batchProducerMoves(
      worldEpoch,
      turn,
      moves.filter((m) => m.kind === kind)
    )
  );
}
