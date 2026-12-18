import { decodeRedemptionSnapshots, decodeBondSnapshots } from "@/lib/db/sectorSnapshot";
import type { createQueuedPayoutWave } from "./queuedPayoutWave";
/** Queued payouts retain forward pricing, pro rata cash and their original settlement plan. */
import { randomUUID } from "node:crypto";
import { KeyedQueue, runInLanes } from "@/lib/turn/settlementLanes";
import { bondPoolCurrency } from "@/lib/bonds/marketPool";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { equityPoolCurrency } from "@/lib/equities/marketPool";
import {
  type Db,
  type ObjectId,
  type Document,
  type AnyBulkWriteOperation,
  type Collection,
} from "mongodb";
import type {
  IndexFund,
  IndexFundRedemptionQueueEntry,
  IndexFundSnapshot,
} from "@/lib/db/types/indexFund";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { getFundById, listFundsByIds, listPendingRedemptions } from "./fundQueries";
import {
  sellFundHoldingsForRedemptionCash,
  sellQueuedEquityWaves,
  type CorpQuoteRow,
  type QueuedEquitySale,
} from "./fundRedemptionLiquidity";
import type { EquityMarketPool } from "@/lib/db/types/equityMarketPool";
import {
  BondSaleGuardMiss,
  REDEMPTION_BOND_PROJECTION,
  sellBondHoldingsAcrossFundsInTransaction,
  sellFundBondHoldingsForCash,
  type FundBondSaleRequest,
  type RedemptionBond,
  type SellFundBondsResult,
} from "@/lib/bonds/sellFundBondUnits";
import { isDuplicateKeyError } from "@/lib/api/errors";
import { proRataRedemptionCashShare, quoteCashOnlyRedemption } from "./unitAccounting";
import { remainingRedemptionUnits } from "./fundRedemptionQueue";
import {
  isBatchablePayout,
  QUEUED_PAYOUT_BATCH_MAX,
  settleQueuedPayoutBatch,
  fenceAndSettleQueuedPayoutBatch,
  type PayoutBatchMember,
} from "./queuedPayoutBatch";
import {
  holderCreditTarget,
  loadQueuedPayoutAuditContext,
  queuedRedemptionHolderKey,
  recoverQueuedPayouts,
  settleQueuedPayout,
} from "./queuedPayoutSettlement";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { indexFundSnapshotsCollection } from "@/lib/db/repositories/indexFundSnapshots";
import { indexFundRedemptionQueueCollection } from "@/lib/db/repositories/indexFundRedemptionQueue";
import { logger } from "@/lib/observability/logger";

/**
 * Queue claims one redemption pass may make, shared by every fund in the pass.
 * The pro-rata gate gives every waiting entry a slice, so an uncapped pass
 * would re-settle the whole queue each turn. Entries past the budget stay
 * untouched and go first next turn; cash they did not draw stays in the fund.
 *
 * NPP payouts settle in batches (~one claim write each), so the budget sits
 * above the NPP rebalancing inflow (~1,000 claims a turn on a 1991 world).
 */
export const QUEUED_REDEMPTION_CLAIMS_PER_PASS = 2000;

export interface QueuedRedemptionClaimBudget {
  claimsLeft: number;
}

/**
 * Per-pass context shared across every fund: pending queue rows, holder
 * documents they credit, fund-to-native rates and audit context. Loaded once
 * because none of it can change during a pass.
 */
export interface QueuedRedemptionPassContext {
  pendingByFundId: Map<string, IndexFundRedemptionQueueEntry[]>;
  orderedByFundId?: Map<string, IndexFundRedemptionQueueEntry[]>;
  /** A lone claim can join a cross-fund payment only if its holder has no other claim. */
  claimsPerHolder?: ReadonlyMap<string, number>;
  /** Holder documents keyed `<collection>:<_id>`, as the payout paths expect. */
  holders: Map<string, Document>;
  nppCurrencyById: Map<string, CurrencyCode>;
  fxRateByCurrency: Map<CurrencyCode, { rate: number; ok: boolean }>;
  audit: Awaited<ReturnType<typeof loadQueuedPayoutAuditContext>>;
  corpById?: ReadonlyMap<string, CorpQuoteRow>;
  holderLocks?: KeyedQueue;
  payoutWave?: ReturnType<typeof createQueuedPayoutWave>;
  equityLiquidityLocks?: KeyedQueue;
  bondLiquidity?: ReturnType<typeof lazyRedemptionBondLiquidity>;
  equityPools?: Map<CurrencyCode, EquityMarketPool>;
  fxByCurrency?: ReadonlyMap<CurrencyCode, number>;
  turn?: number;
  deferReporting?: boolean;
  upfrontLiquidity?: Map<string, { fund: IndexFund } | { error: unknown }>;
}

/**
 * Queue rows of every fund the pass will serve, in one read, plus their context.
 * A caller that already holds the rows (a single fund paying on its own) passes
 * them in rather than reading the queue twice.
 */
export async function prepareQueuedRedemptionPass(
  db: Db,
  funds: IndexFund[],
  forexEnabled: boolean,
  loadedPending?: IndexFundRedemptionQueueEntry[],
  loadAudit: () => ReturnType<typeof loadQueuedPayoutAuditContext> = () =>
    loadQueuedPayoutAuditContext(db),
  exchangeRates?: Partial<Record<string, number>>
): Promise<QueuedRedemptionPassContext> {
  const fundIds = funds.map((fund) => fund._id);
  const pending =
    loadedPending ??
    (fundIds.length === 0
      ? []
      : decodeRedemptionSnapshots(
          await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(db)
            .find(
              { fundId: { $in: fundIds }, status: { $in: ["queued", "partial"] } },
              { raw: true }
            )
            // Prices come from the fund at payout. Keep the FX lock, prior
            // payments and claim guards, leaving the request quotes in storage.
            .project<Buffer>({
              _id: 1,
              fundId: 1,
              holderKind: 1,
              nppId: 1,
              characterId: 1,
              imperialCharacterId: 1,
              units: 1,
              unitsBurnedAtRequest: 1,
              status: 1,
              redeemFxRate: 1,
              paidAmountAnchor: 1,
              createdAt: 1,
              updatedAt: 1,
            })
            .sort({ createdAt: 1 })
            .toArray()
        ));
  const claimsPerHolder = new Map<string, number>();
  const pendingByFundId = new Map<string, IndexFundRedemptionQueueEntry[]>();
  for (const entry of pending) {
    const holder = queuedRedemptionHolderKey(entry);
    claimsPerHolder.set(holder, (claimsPerHolder.get(holder) ?? 0) + 1);
    const key = String(entry.fundId);
    const list = pendingByFundId.get(key) ?? [];
    list.push(entry);
    pendingByFundId.set(key, list);
  }

  const holderIds = (field: "nppId" | "characterId" | "imperialCharacterId") => {
    const ids = new Map<string, ObjectId>();
    for (const entry of pending) {
      const id = entry[field];
      if (id) ids.set(String(id), id);
    }
    return [...ids.values()];
  };
  const nppIds = holderIds("nppId");
  const characterIds = holderIds("characterId");
  const imperialCharacterIds = holderIds("imperialCharacterId");
  const currencies = [...new Set(funds.map((fund) => fund.anchorCurrencyCode))];
  type HolderRow = { _id: ObjectId; name?: string };
  const loadHolders = (collection: (db: Db) => Collection<HolderRow>, ids: ObjectId[]) =>
    ids.length > 0
      ? collection(db)
          .find({ _id: { $in: ids } })
          .project<HolderRow>({ name: 1 })
          .toArray()
      : Promise.resolve([]);
  const [nppDocs, characters, imperialCharacters, rates, audit] = await Promise.all([
    nppIds.length > 0
      ? nppsCollection<{ _id: ObjectId; countryId?: string }>(db)
          .find({ _id: { $in: nppIds } })
          .project({ countryId: 1, name: 1 })
          .toArray()
      : Promise.resolve([]),
    loadHolders(charactersCollection<HolderRow>, characterIds),
    loadHolders(imperialCharactersCollection<HolderRow>, imperialCharacterIds),
    forexEnabled && !exchangeRates && currencies.length > 0
      ? exchangeRatesCollection<{ currencyCode: CurrencyCode; rate: number }>(db)
          .find({ currencyCode: { $in: currencies } }, { projection: { currencyCode: 1, rate: 1 } })
          .toArray()
      : Promise.resolve([]),
    loadAudit(),
  ]);

  const holders = new Map<string, Document>();
  const nppCurrencyById = new Map<string, CurrencyCode>();
  for (const doc of nppDocs) {
    nppCurrencyById.set(
      String(doc._id),
      COUNTRY_CURRENCY_MAP[doc.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ?? "USD"
    );
    holders.set(`npps:${doc._id}`, doc);
  }
  for (const doc of characters) holders.set(`characters:${doc._id}`, doc);
  for (const doc of imperialCharacters) holders.set(`imperialCharacters:${doc._id}`, doc);

  const fxRateByCurrency = new Map<CurrencyCode, { rate: number; ok: boolean }>();
  const byCurrency = new Map(rates.map((row) => [row.currencyCode, row.rate]));
  if (forexEnabled) {
    for (const currency of currencies) {
      const rate = exchangeRates ? exchangeRates[currency] : byCurrency.get(currency);
      fxRateByCurrency.set(
        currency,
        typeof rate === "number" && Number.isFinite(rate) && rate > 0
          ? { rate, ok: true }
          : { rate: 1, ok: false }
      );
    }
  }

  return {
    pendingByFundId,
    claimsPerHolder,
    holders,
    nppCurrencyById,
    fxRateByCurrency,
    audit,
  };
}

export function lazyRedemptionBondLiquidity(db: Db, fundIds: readonly ObjectId[]) {
  let loaded: ReturnType<typeof loadRedemptionBondLiquidity> | undefined;
  return () => (loaded ??= loadRedemptionBondLiquidity(db, fundIds));
}

async function loadRedemptionBondLiquidity(db: Db, fundIds: readonly ObjectId[]) {
  const bonds = await bondsCollection<RedemptionBond>(db)
    .find<Buffer>(
      { matured: false, defaulted: { $ne: true }, "holders.fundId": { $in: fundIds } },
      { projection: REDEMPTION_BOND_PROJECTION, raw: true }
    )
    .toArray()
    .then(decodeBondSnapshots);
  const bondsByFund = new Map<string, RedemptionBond[]>();
  const queuedFunds = new Set(fundIds.map(String));
  for (const bond of bonds) {
    for (const holder of bond.holders) {
      if (!holder.fundId || !(holder.units > 0) || !queuedFunds.has(String(holder.fundId)))
        continue;
      const id = String(holder.fundId);
      const positions = bondsByFund.get(id) ?? [];
      positions.push({ ...bond, holders: [holder] });
      bondsByFund.set(id, positions);
    }
  }

  type PendingSale = { request: FundBondSaleRequest } & ReturnType<
    typeof Promise.withResolvers<SellFundBondsResult>
  >;
  const order = new Map(fundIds.map((id, i) => [String(id), i]));
  let pending: PendingSale[] = [];
  let scheduled = false;
  const flush = async (rows: PendingSale[]) => {
    rows.sort(
      (a, b) => order.get(String(a.request.fund._id))! - order.get(String(b.request.fund._id))!
    );
    const waves: Array<{ rows: PendingSale[]; currencies: Set<CurrencyCode> }> = [];
    for (const row of rows) {
      const currencies = new Set(row.request.options?.bonds?.map(bondPoolCurrency));
      const overlapping = waves.filter((wave) =>
        [...currencies].some((currency) => wave.currencies.has(currency))
      );
      if (!overlapping.length) {
        waves.push({ rows: [row], currencies });
        continue;
      }
      const primary = overlapping[0]!;
      primary.rows.push(row);
      for (const currency of currencies) primary.currencies.add(currency);
      for (const other of overlapping.slice(1)) {
        primary.rows.push(...other.rows);
        for (const currency of other.currencies) primary.currencies.add(currency);
        waves.splice(waves.indexOf(other), 1);
      }
    }
    await runInLanes(waves, 8, async ({ rows: wave }) => {
      wave.sort(
        (a, b) => order.get(String(a.request.fund._id))! - order.get(String(b.request.fund._id))!
      );
      try {
        const results = await sellBondHoldingsAcrossFundsInTransaction(
          db,
          wave.map(({ request }) => request)
        );
        wave.forEach(({ resolve }, i) => resolve(results[i]!));
      } catch (error) {
        const code = (error as { code?: number })?.code;
        if (
          !(error instanceof BondSaleGuardMiss) &&
          !isDuplicateKeyError(error) &&
          code !== 20 &&
          code !== 263 &&
          code !== 303
        ) {
          for (const { reject } of wave) reject(error);
          return;
        }
        for (const {
          request: { fund, neededAnchor, now, options },
          resolve,
          reject,
        } of wave) {
          try {
            resolve(await sellFundBondHoldingsForCash(db, fund, neededAnchor, now, options));
          } catch (failure) {
            reject(failure);
          }
        }
      }
    });
  };
  const drain = async () => {
    while (pending.length) {
      const wave = pending;
      pending = [];
      try {
        await flush(wave);
      } catch (error) {
        for (const { reject } of wave) reject(error);
      }
    }
    scheduled = false;
  };
  return {
    sell(request: FundBondSaleRequest) {
      const bonds = bondsByFund.get(String(request.fund._id));
      if (!bonds?.length)
        return Promise.resolve({ proceedsAnchor: 0, unitsSold: 0, bondsTouched: 0 });
      const result = Promise.withResolvers<SellFundBondsResult>();
      pending.push({ ...result, request: { ...request, options: { ...request.options, bonds } } });
      if (!scheduled) {
        scheduled = true;
        setImmediate(() => void drain());
      }
      return result.promise;
    },
  };
}

function redemptionTime(value: Date) {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function redemptionOrder(a: IndexFundRedemptionQueueEntry, b: IndexFundRedemptionQueueEntry) {
  return (
    redemptionTime(a.updatedAt ?? a.createdAt) - redemptionTime(b.updatedAt ?? b.createdAt) ||
    redemptionTime(a.createdAt) - redemptionTime(b.createdAt)
  );
}

function upfrontCashNeeded(
  fund: IndexFund,
  ordered: IndexFundRedemptionQueueEntry[],
  claims: number,
  holders: ReadonlyMap<string, Document>
) {
  const units = ordered
    .slice(0, claims)
    .reduce(
      (sum, entry) =>
        sum + (holders.has(queuedRedemptionHolderKey(entry)) ? remainingRedemptionUnits(entry) : 0),
      0
    );
  return units * fund.quotedNav - fund.cashAnchor;
}

function redemptionBondSaleRequest(
  fund: IndexFund,
  neededAnchor: number,
  turn: number,
  forexEnabled: boolean,
  context: QueuedRedemptionPassContext
): FundBondSaleRequest {
  return {
    fund,
    neededAnchor,
    now: new Date(),
    options: {
      turn,
      thresholds: context.audit.thresholds,
      turnLengthMinutes: context.audit.turnLength,
      operationKey: `redemption:${fund._id}:${turn}`,
      forexEnabled,
      fxRates: context.fxByCurrency ? Object.fromEntries(context.fxByCurrency) : undefined,
    },
  };
}

/** Raise the shared-pool liquidity before any fund enters its payout lane. */
export async function prepareUpfrontRedemptionLiquidity(
  db: Db,
  funds: IndexFund[],
  allotments: ReadonlyMap<string, number>,
  forexEnabled: boolean,
  turn: number,
  context: QueuedRedemptionPassContext
): Promise<void> {
  const pools = context.equityPools;
  if (!pools || !context.bondLiquidity || typeof db.client?.startSession !== "function") return;
  // Keep the original queue for the pro-rata sum in creation order.
  const orderedByFundId = new Map<string, IndexFundRedemptionQueueEntry[]>();
  context.orderedByFundId = orderedByFundId;
  const short = funds.flatMap((fund) => {
    const id = String(fund._id);
    const claims = allotments.get(id) ?? 0;
    if (!claims || (forexEnabled && !context.fxRateByCurrency.get(fund.anchorCurrencyCode)?.ok))
      return [];
    const ordered = [...(context.pendingByFundId.get(id) ?? [])].sort(redemptionOrder);
    orderedByFundId.set(id, ordered);
    const needed = upfrontCashNeeded(fund, ordered, claims, context.holders);
    return Number.isFinite(needed) && needed > 0 ? [{ id, fund, needed }] : [];
  });
  if (!short.length) return;
  const equityPlans = await Promise.all(
    short.map(async ({ fund, needed }) => {
      const plan: QueuedEquitySale[] = [];
      const corps = fund.holdings.flatMap(({ corporationId }) => {
        const row = context.corpById?.get(String(corporationId));
        return row ? [row] : [];
      });
      await sellFundHoldingsForRedemptionCash(db, fund, needed, {
        note: "Queued redemption liquidity",
        corps,
        equityPools: pools,
        fxByCurrency: context.fxByCurrency,
        audit: context.audit,
        turn,
        queuedSaleSink: plan,
      });
      return plan;
    })
  );
  const { raised, refused, errors } = await sellQueuedEquityWaves(
    db,
    equityPlans.flat(),
    pools,
    context.deferReporting
  );
  const serviceable = short.filter(({ id }) => !refused.has(id) && !errors.has(id));
  const liquidity = await context.bondLiquidity();
  const sales = await Promise.allSettled(
    serviceable.map(({ id, fund, needed }) => {
      const remaining = needed - (raised.get(id)?.cashRaisedAnchor ?? 0);
      return remaining > 0
        ? liquidity.sell(redemptionBondSaleRequest(fund, remaining, turn, forexEnabled, context))
        : undefined;
    })
  );
  const changed = serviceable.flatMap(({ fund, id }, index) => {
    const sale = sales[index]!;
    return (raised.get(id)?.cashRaisedAnchor ?? 0) > 0 ||
      (sale.status === "fulfilled" && (sale.value?.proceedsAnchor ?? 0) > 0)
      ? [fund._id]
      : [];
  });
  const refreshed = new Map(
    (await listFundsByIds(db, changed)).map((fund) => [String(fund._id), fund])
  );
  context.upfrontLiquidity = new Map(
    serviceable.map(({ id, fund }, index) => {
      const sale = sales[index]!;
      return [
        id,
        sale.status === "rejected" ? { error: sale.reason } : { fund: refreshed.get(id) ?? fund },
      ];
    })
  );
  for (const [id, error] of errors) context.upfrontLiquidity.set(id, { error });
}

export async function processQueuedRedemptions(
  db: Db,
  fund: IndexFund,
  forexEnabled: boolean,
  currentTurn: number,
  recoveryAlreadyRun = false,
  budget: QueuedRedemptionClaimBudget = { claimsLeft: QUEUED_REDEMPTION_CLAIMS_PER_PASS },
  passContext?: QueuedRedemptionPassContext,
  onClaimsFinished?: () => void
): Promise<number> {
  const recovery = recoveryAlreadyRun
    ? { changed: false, recovered: 0 }
    : await recoverQueuedPayouts(db, fund._id, currentTurn);
  if (recovery.changed) {
    fund = (await getFundById(db, fund._id)) ?? fund;
  }
  const pending = passContext
    ? (passContext.pendingByFundId.get(String(fund._id)) ?? [])
    : await listPendingRedemptions(db, fund._id);
  if (pending.length === 0) return recovery.recovered;
  if (budget.claimsLeft <= 0) return recovery.recovered;
  // A caller driving the whole pass has already loaded everything the payout
  // paths need; a fund paying on its own loads the same context for itself.
  const context =
    passContext ?? (await prepareQueuedRedemptionPass(db, [fund], forexEnabled, pending));
  // Least recently touched first, so the entries a budgeted pass skipped are
  // served before the ones it just paid. Every claim, payout and restore stamps
  // updatedAt. The pro-rata share below still measures against the whole queue.
  const ordered =
    context.orderedByFundId?.get(String(fund._id)) ?? [...pending].sort(redemptionOrder);

  // One batched holder lookup for the pass so each NPP
  // redemption below can be denominated in the NPP home currency (the
  // npp:<id>:<homeCurrency> snapshot key) without a per-entry read.
  const holders = context.holders;
  const nppCurrencyById = context.nppCurrencyById;
  const holderOf = (
    entry: Pick<IndexFundRedemptionQueueEntry, "characterId" | "imperialCharacterId" | "nppId">
  ) => holders.get(queuedRedemptionHolderKey(entry));

  // Wallet credits are in the fund's native currency; the ₳ → native multiplier
  // is stamped on each queue entry at request time (entry.redeemFxRate, ticket
  // grandfather) - 1 for pre-fix legacy units, the fund rate for post-fix
  // units. Fund `cashAnchor` and NPP investment cash stay in ₳. We still gate on
  // rate availability so a momentary outage defers rather than risks a bad payout.
  if (forexEnabled) {
    const fxResult = context.fxRateByCurrency.get(fund.anchorCurrencyCode) ?? {
      rate: 1,
      ok: false,
    };
    if (!fxResult.ok) {
      // Rate unavailable - defer payouts to a later cycle.
      logger.warn(
        "indexfund-cron",
        "Deferring queued redemptions because the FX rate is unavailable",
        {
          fundSlug: fund.slug,
          currencyCode: fund.anchorCurrencyCode,
          redemptionCount: pending.length,
        }
      );
      return 0;
    }
  }

  const audit = context.audit;
  let paid = recovery.recovered;
  const upfront = context.upfrontLiquidity?.get(String(fund._id));
  if (upfront && "error" in upfront) throw upfront.error;
  let fundState = upfront?.fund ?? fund;
  let availableCash = fundState.cashAnchor;
  // Once an equity or bond liquidation attempt returns zero cash for this fund,
  // repeating it for every remaining entry in a pro-rata shortfall queue only
  // burns round trips and forces batch size 1.
  let holdingsLiquidityExhausted = !!upfront || fundState.holdings.length === 0;
  let bondLiquidityExhausted = !!upfront;
  // Units still unserved in this pass. Decremented as each entry is handled so
  // the share is measured against who is still waiting, not the original queue.
  const cancellations: AnyBulkWriteOperation<IndexFundRedemptionQueueEntry>[] = [];
  const releases: AnyBulkWriteOperation<IndexFundRedemptionQueueEntry>[] = [];
  let unservedUnits = pending.reduce((sum, e) => sum + Math.max(0, e.units ?? 0), 0);

  // NPP payouts wait here and settle together (queuedPayoutBatch.ts). The
  // batch is flushed before anything that reads or moves fund cash on its own
  // (a liquidation sale or a single payout), when it is full, and at the end,
  // so every payout still lands in claim order against the same cash.
  const holderLocks = context.holderLocks;
  const lockPayout = <T>(
    entries: readonly IndexFundRedemptionQueueEntry[],
    settle: () => Promise<T>
  ) => (holderLocks ? holderLocks.run(entries.map(queuedRedemptionHolderKey), settle) : settle());
  let batch: PayoutBatchMember[] = [];
  const flushBatch = async (refreshCash = true) => {
    if (!batch.length) return;
    const members = batch;
    batch = [];
    const settle = () =>
      settleQueuedPayoutBatch(db, { fund: fundState, members, turn: currentTurn, audit });
    const paidCount = await lockPayout(
      members.map(({ entry }) => entry),
      settle
    );
    paid += paidCount;
    if (!refreshCash) return;
    if (recoveryAlreadyRun && paidCount === members.length) {
      // The settlement debits the sum once. Match its floating-point operation.
      const debit = members.reduce((sum, member) => sum + member.paidAmount, 0);
      fundState = { ...fundState, cashAnchor: fundState.cashAnchor - debit };
    } else {
      fundState = (await getFundById(db, fund._id)) ?? fundState;
    }
    availableCash = fundState.cashAnchor;
  };

  const tryBatchFenceChunk = async (startIdx: number): Promise<number> => {
    const redemptionNav = fundState.quotedNav;
    if (batch.length || !Number.isFinite(redemptionNav) || redemptionNav <= 0 || availableCash <= 0)
      return 0;
    const maxChunk = Math.min(QUEUED_PAYOUT_BATCH_MAX, budget.claimsLeft);
    const members: PayoutBatchMember[] = [];
    let consumed = 0;
    let simCash = availableCash;
    let simUnserved = unservedUnits;
    const noMoreLiquidation = holdingsLiquidityExhausted && bondLiquidityExhausted;
    for (let j = startIdx; j < ordered.length && consumed < maxChunk; j++) {
      const entry = ordered[j]!;
      const owedUnits = remainingRedemptionUnits(entry);
      const holder = holderOf(entry);
      if (owedUnits <= 0 || !holder || !isBatchablePayout(entry)) break;
      if (!noMoreLiquidation && simCash < owedUnits * redemptionNav) break;
      const cashSlice = proRataRedemptionCashShare({
        entryUnits: owedUnits,
        unservedUnits: simUnserved,
        availableCashAnchor: simCash,
      });
      const quote = quoteCashOnlyRedemption({
        quotedNav: redemptionNav,
        requestedUnits: owedUnits,
        allowFractionalUnits: fundState.mandate?.mode === "picked_stocks",
        cashAnchor: cashSlice,
      });
      if (quote.redeemableUnits <= 0) {
        if (!noMoreLiquidation) break;
        consumed++;
        simUnserved = Math.max(0, simUnserved - owedUnits);
        continue;
      }
      const paidAmount = quote.paidAmountAnchor;
      const paidNative = forexEnabled ? paidAmount * (entry.redeemFxRate ?? 1) : paidAmount;
      const credit = entry.characterId || entry.imperialCharacterId ? paidNative : paidAmount;
      const creditTarget = holderCreditTarget(fundState, entry, credit, forexEnabled);
      if (!creditTarget || !Number.isFinite(credit) || credit <= 0) break;
      members.push({
        entry,
        claimId: randomUUID(),
        paidAmount,
        credit,
        creditTarget,
        units: quote.redeemableUnits,
        remainingUnits: quote.queuedUnits,
        nav: redemptionNav,
        holder,
        nppCurrency: nppCurrencyById.get(entry.nppId?.toString() ?? "") ?? "USD",
      });
      consumed++;
      simUnserved = Math.max(0, simUnserved - owedUnits);
      simCash -= paidAmount;
      if (simCash <= 0) break;
    }
    // Independent one-claim funds can share the wave's atomic queue
    // guards, fund debits, holder credits and receipts. If the wave cannot
    // commit, leave this claim for the original live read and fence below.
    const single = consumed === 1;
    if (
      !consumed ||
      (single &&
        (ordered.length !== 1 ||
          !context.payoutWave ||
          members.length !== 1 ||
          context.claimsPerHolder?.get(queuedRedemptionHolderKey(members[0]!.entry)) !== 1))
    )
      return 0;
    const input = { fund: fundState, members, turn: currentTurn, audit };
    const paidCount = context.payoutWave
      ? await context.payoutWave(input, single)
      : await lockPayout(
          members.map(({ entry }) => entry),
          () => fenceAndSettleQueuedPayoutBatch(db, input)
        );
    if (paidCount === null) return 0;
    budget.claimsLeft -= consumed;
    unservedUnits = simUnserved;
    paid += paidCount;
    if (recoveryAlreadyRun && paidCount === members.length) {
      const debit = members.reduce((sum, member) => sum + member.paidAmount, 0);
      fundState = { ...fundState, cashAnchor: fundState.cashAnchor - debit };
    } else {
      fundState = (await getFundById(db, fund._id)) ?? fundState;
    }
    availableCash = fundState.cashAnchor;
    return consumed;
  };

  const totalNeedAnchor = upfrontCashNeeded(fundState, ordered, budget.claimsLeft, holders);
  if (!upfront && Number.isFinite(totalNeedAnchor) && totalNeedAnchor > 0) {
    let remainingNeed = totalNeedAnchor;
    let equityCashRaised = 0;
    let bondProceeds = 0;
    if (fundState.holdings.length > 0) {
      const corps =
        context.corpById &&
        fundState.holdings.flatMap(({ corporationId }) => {
          const corp = context.corpById?.get(String(corporationId));
          return corp ? [corp] : [];
        });
      const sellEquities = () =>
        sellFundHoldingsForRedemptionCash(db, fundState, remainingNeed, {
          note: "Queued redemption liquidity",
          corps,
          equityPools: context.equityPools,
          fxByCurrency: context.fxByCurrency,
          audit,
          turn: context.turn ?? currentTurn,
          batchQueuedSales: true,
        });
      const keys = (corps ?? []).flatMap((corp) => {
        const currency = equityPoolCurrency(corp);
        return context.equityPools?.has(currency)
          ? [`corporations:${corp._id}`, `equityMarketPools:${currency}`]
          : [`corporations:${corp._id}`];
      });
      const equitySale = await (context.equityLiquidityLocks
        ? context.equityLiquidityLocks.run(keys, sellEquities)
        : sellEquities());
      equityCashRaised = equitySale.cashRaisedAnchor;
      remainingNeed = Math.max(0, remainingNeed - equityCashRaised);
    }
    if (remainingNeed > 0) {
      const request = redemptionBondSaleRequest(
        fundState,
        remainingNeed,
        currentTurn,
        forexEnabled,
        context
      );
      const liquidity = await context.bondLiquidity?.();
      const sale = liquidity
        ? await liquidity.sell(request)
        : await sellFundBondHoldingsForCash(
            db,
            fundState,
            remainingNeed,
            request.now,
            request.options
          );
      bondProceeds = sale.proceedsAnchor;
    }
    holdingsLiquidityExhausted = true;
    bondLiquidityExhausted = true;
    if (equityCashRaised > 0 || bondProceeds > 0)
      fundState = (await getFundById(db, fund._id)) ?? fundState;
    availableCash = fundState.cashAnchor;
  }

  for (let idx = 0; idx < ordered.length; idx++) {
    if (budget.claimsLeft <= 0) break;
    const consumed = await tryBatchFenceChunk(idx);
    if (consumed) {
      idx += consumed - 1;
      continue;
    }

    const pendingEntry = ordered[idx];
    // A deleted holder cannot receive a payout. Burned-unit entries are cash
    // obligations with no recipient; cancel them once without moving money or
    // spending a payout claim. Legacy entries still own units and need manual
    // reconciliation, so keep them queued and warn instead.
    const owedUnits = remainingRedemptionUnits(pendingEntry);
    if (owedUnits > 0 && !holderOf(pendingEntry)) {
      if (pendingEntry.unitsBurnedAtRequest === true) {
        cancellations.push({
          updateOne: {
            filter: {
              _id: pendingEntry._id,
              status: pendingEntry.status,
              units: pendingEntry.units,
              paidAmountAnchor: pendingEntry.paidAmountAnchor,
              unitsBurnedAtRequest: true,
              pendingSettlementProjection: { $exists: false },
            },
            update: {
              $set: { status: "cancelled", cancelReason: "holder_missing", updatedAt: new Date() },
            },
          },
        });
      } else {
        logger.warn(
          "indexfund-cron",
          "Redemption stays queued because the holder is missing and the units were not burned at request",
          {
            fundSlug: fund.slug,
            redemptionId: String(pendingEntry._id),
            holder: queuedRedemptionHolderKey(pendingEntry),
          }
        );
      }
      unservedUnits = Math.max(0, unservedUnits - owedUnits);
      continue;
    }
    if (
      owedUnits > 0 &&
      (!Number.isFinite(fundState.quotedNav) ||
        fundState.quotedNav <= 0 ||
        (availableCash <= 0 && holdingsLiquidityExhausted && bondLiquidityExhausted))
    ) {
      break;
    }
    budget.claimsLeft--;
    // Fence this claim before liquidation or payout. Its frozen journal, not
    // current prices or an acknowledgement, determines every recovery.
    const claimId = randomUUID();
    const entry = await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(
      db
    ).findOneAndUpdate(
      {
        _id: pendingEntry._id,
        status: pendingEntry.status,
        units: pendingEntry.units,
        paidAmountAnchor: pendingEntry.paidAmountAnchor,
        pendingSettlementProjection: { $exists: false },
      },
      {
        $set: {
          status: "processing",
          settlementClaimId: claimId,
          processingTurn: currentTurn,
          processingStartedAt: new Date(),
          updatedAt: new Date(),
        },
        $unset: { payoutPlan: "" },
      },
      { returnDocument: "before" }
    );
    if (!entry) continue;
    const restoreQueueClaim = async () => {
      await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(db).updateOne(
        { _id: entry._id, status: "processing", settlementClaimId: claimId },
        {
          $set: { status: entry.status, updatedAt: new Date() },
          $unset: { processingStartedAt: "", settlementClaimId: "", processingTurn: "" },
        }
      );
    };

    const unitsRemaining = remainingRedemptionUnits(entry);
    if (unitsRemaining <= 0) {
      await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(db).updateOne(
        { _id: entry._id, status: "processing", settlementClaimId: claimId },
        {
          $set: { status: "paid", updatedAt: new Date() },
          $unset: { processingStartedAt: "", settlementClaimId: "", processingTurn: "" },
        }
      );
      continue;
    }

    // Forward pricing. The payout is struck at the fund's CURRENT NAV, never at
    // `requestedNavAnchor` (kept only as the record of what was quoted at
    // request). Honouring a locked price across many turns is what let one
    // GLB50 holder draw 2.46B out of a fund whose assets were falling under
    // them, because their claim stayed fixed in cash terms while everyone
    // else's shrank. A real open-end fund forward-prices for exactly this
    // reason: a redemption spanning several valuation points gets each point's
    // NAV, so the redeemer carries the market like every other holder.
    const redemptionNav = fundState.quotedNav;
    if (!Number.isFinite(redemptionNav) || redemptionNav <= 0) {
      await restoreQueueClaim();
      break;
    }

    const entryObligation = unitsRemaining * redemptionNav;
    const canLiquidate = !holdingsLiquidityExhausted || !bondLiquidityExhausted;
    if (availableCash < entryObligation && canLiquidate) {
      await flushBatch();
      if (availableCash < entryObligation && !holdingsLiquidityExhausted) {
        const cashBeforeHoldings = availableCash;
        if (fundState.holdings.length > 0) {
          await sellFundHoldingsForRedemptionCash(db, fundState, entryObligation - availableCash, {
            note: "Queued redemption liquidity",
          });
          fundState = (await getFundById(db, fund._id)) ?? fundState;
          availableCash = fundState.cashAnchor;
        }
        if (availableCash <= cashBeforeHoldings || fundState.holdings.length === 0) {
          holdingsLiquidityExhausted = true;
        }
      }
      // Bonds are the next line of liquidity: sold to the market pool at its
      // bid, as far as the pool can pay. The only line for a bond fund.
      if (availableCash < entryObligation && !bondLiquidityExhausted) {
        const bondSale = await sellFundBondHoldingsForCash(
          db,
          fundState,
          entryObligation - availableCash,
          new Date(),
          {
            turn: currentTurn,
            thresholds: audit.thresholds,
            operationKey: `redemption:${entry._id}:${currentTurn}`,
          }
        );
        if (bondSale.proceedsAnchor > 0) {
          fundState = (await getFundById(db, fund._id)) ?? fundState;
          availableCash = fundState.cashAnchor;
        } else {
          bondLiquidityExhausted = true;
        }
      }
    }

    if (availableCash <= 0) {
      await restoreQueueClaim();
      break;
    }

    // Pro-rata gate: never let one entry consume the book while others wait.
    // Measured against cash available now, after any liquidation above.
    const cashForThisEntry = proRataRedemptionCashShare({
      entryUnits: unitsRemaining,
      unservedUnits,
      availableCashAnchor: availableCash,
    });
    unservedUnits = Math.max(0, unservedUnits - unitsRemaining);

    const quote = quoteCashOnlyRedemption({
      quotedNav: redemptionNav,
      requestedUnits: unitsRemaining,
      allowFractionalUnits: fundState.mandate?.mode === "picked_stocks",
      cashAnchor: cashForThisEntry,
    });

    if (quote.redeemableUnits <= 0) {
      // This entry's pro-rata slice will not buy a whole unit. That says
      // nothing about the next entry, and the genuinely-out-of-cash case
      // already broke out above, so move on rather than starving the queue.
      await restoreQueueClaim();
      continue;
    }

    const paidAmount = quote.paidAmountAnchor;
    // Native-currency equivalent for personal wallet credits (₳ × blended rate).
    // Absent redeemFxRate = pre-fix queue row → credit rate-free (× 1), matching
    // what the holder was owed under the old symmetric-scale code (no windfall).
    const redeemFxRate = entry.redeemFxRate ?? 1;
    const paidNative = forexEnabled ? paidAmount * redeemFxRate : paidAmount;
    // A holder is paid in its own currency: NPP cash is already ₳, a personal
    // wallet is native. Resolved once here so the batched and single paths
    // credit the same balance.
    const credit = entry.characterId || entry.imperialCharacterId ? paidNative : paidAmount;
    const creditTarget = holderCreditTarget(fundState, entry, credit, forexEnabled);
    if (isBatchablePayout(entry)) {
      const holder = holderOf(entry);
      if (holder && creditTarget) {
        batch.push({
          entry,
          claimId,
          paidAmount,
          credit,
          creditTarget,
          units: quote.redeemableUnits,
          remainingUnits: quote.queuedUnits,
          nav: redemptionNav,
          holder,
          nppCurrency: nppCurrencyById.get(entry.nppId?.toString() ?? "") ?? "USD",
        });
        availableCash -= paidAmount;
        if (
          batch.length >= QUEUED_PAYOUT_BATCH_MAX &&
          budget.claimsLeft > 0 &&
          idx + 1 < ordered.length
        )
          await flushBatch();
        continue;
      }
    }
    await flushBatch();
    const settled = await lockPayout([entry], () =>
      settleQueuedPayout(db, {
        fund: fundState,
        entry,
        claimId,
        paidAmount,
        paidNative,
        units: quote.redeemableUnits,
        remainingUnits: quote.queuedUnits,
        nav: redemptionNav,
        turn: currentTurn,
        forexEnabled,
        nppCurrency: nppCurrencyById.get(entry.nppId?.toString() ?? "") ?? "USD",
        audit,
        holder: holderOf(entry),
      })
    );
    if (!settled) {
      await restoreQueueClaim();
      continue;
    }
    availableCash -= paidAmount;
    fundState = { ...fundState, cashAnchor: availableCash };
    if (entry.unitsBurnedAtRequest !== true)
      fundState = { ...fundState, unitSupply: fundState.unitSupply - quote.redeemableUnits };

    paid++;
  }
  // The tail can only write this fund, its queue rows and their holders.
  onClaimsFinished?.();
  await flushBatch(false);
  if (releases.length > 0) {
    await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(db).bulkWrite(
      releases,
      {
        ordered: false,
      }
    );
  }

  if (cancellations.length > 0) {
    const cancelled = await indexFundRedemptionQueueCollection<IndexFundRedemptionQueueEntry>(
      db
    ).bulkWrite(cancellations, { ordered: false });
    if (cancelled.matchedCount > 0)
      logger.warn("indexfund-cron", "Cancelled queued redemptions with units burned at request", {
        fundSlug: fund.slug,
        redemptionCount: cancelled.matchedCount,
        reason: "holder_missing",
      });
  }
  return paid;
}

export type CronFundSnapshot = Omit<IndexFundSnapshot, "_id" | "targetConstituents"> &
  Partial<Pick<IndexFundSnapshot, "targetConstituents">>;

export async function publishFundSnapshots(
  db: Db,
  snapshots: readonly CronFundSnapshot[]
): Promise<void> {
  if (!snapshots.length) return;
  await indexFundSnapshotsCollection<IndexFundSnapshot>(db).bulkWrite(
    snapshots.map((snapshot) => ({
      updateOne: {
        filter: { fundId: snapshot.fundId, turn: snapshot.turn },
        update: { $set: snapshot },
        upsert: true,
      },
    })),
    { ordered: false }
  );
}
