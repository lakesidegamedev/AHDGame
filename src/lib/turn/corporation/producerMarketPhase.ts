/** The corporation host loads real operating cash and settles one complete funded market. */
import { ObjectId, type Db } from "mongodb";
import { ZOD_CURRENCY_ENUM, type CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation } from "@/lib/db/types";
import type { ProducerCashBinding } from "@/lib/market/producerMarket/cashSettlementRules";
import {
  operatingReserveAccountId,
  type OperatingReserveAccount,
} from "@/lib/market/producerMarket/protectedCashRules";
import {
  assertProducerTurnFence,
  resumeProducerTurn,
  settleProducerTurn,
} from "@/lib/market/producerMarket/settlement";
import type { prepareProducerSector } from "./producerSectorPlan";
import { phaseTimeoutMs } from "@/lib/turn/processingLock";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";
import { producerWalletId, type ProducerWalletScope } from "./producerWallets";
import {
  roundStageTimings,
  stageClock,
  type StageTimings,
} from "@/lib/market/producerMarket/stageTimings";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";

/**
 * Stop on convergence, with a bounded fallback for difficult live markets.
 * Turns 891-895 ran 6 passes in ~11-17 s total (~2-3 s/pass), leaving ~70 s of
 * LIVE_PLANNING_BUDGET_MS unused while 45-203 sites were still converging.
 */
export const LIVE_PLANNING_PASSES = 24;
export const LIVE_PLANNING_RELATIVE_TOLERANCE = 0.005;
/**
 * Cooperative budget includes market preparation (~20 s live); final clearing
 * still completes. 30 s allowed one ~15 s planning pass, leaving 6,500+ plans
 * still moving 40-65% (turn 746); 90 s allows about four within the market
 * execution budget. Owner 2026-11-08.
 */
export const LIVE_PLANNING_BUDGET_MS = 90_000;
/**
 * Size the pre-settlement deadline from the corporation-specific timeout,
 * leaving a quarter of the phase for durable settlement and other work.
 */
export function liveMarketExecutionBudgetMs(timeoutMs: number): number {
  return Math.floor(timeoutMs * 0.75);
}
export const LIVE_MARKET_EXECUTION_BUDGET_MS = liveMarketExecutionBudgetMs(
  phaseTimeoutMs("corporationTurn")
);

export { producerWalletId, type ProducerWalletScope };

type PreparedSector = ReturnType<typeof prepareProducerSector>;
type TurnInput = Parameters<typeof settleProducerTurn>[1];

function observedRate(currency: string, rates: ReadonlyMap<CurrencyCode, number>): number {
  const code = ZOD_CURRENCY_ENUM.find((item) => item === currency);
  const rate = code && rates.get(code);
  if (!rate || !Number.isFinite(rate) || rate <= 0)
    throw new Error("Producer market requires an observed native currency rate");
  return rate;
}

/** Zero-only creation never endows a buyer with imputed wealth or banking deposits. */
export async function createProducerWallets(
  db: Db,
  worldEpoch: string,
  scopes: readonly ProducerWalletScope[]
) {
  const unique = new Map(scopes.map((scope) => [producerWalletId(worldEpoch, scope), scope]));
  const entries = [...unique];
  if (entries.length === 0) return;
  const collection = producerEconomyAccountsCollection(db);
  const existing = await collection
    .find({ _id: { $in: entries.map(([_id]) => _id) } }, { projection: { _id: 1 } })
    .toArray();
  const existingIds = new Set(existing.map((wallet) => wallet._id));
  const missing = entries.filter(([_id]) => !existingIds.has(_id));
  if (missing.length === 0) return;
  // Upserts cover another turn host creating a wallet after the projected read.
  await collection.bulkWrite(
    missing.map(([_id, scope]) => ({
      updateOne: {
        filter: {
          _id,
          worldEpoch,
          kind: scope.kind,
          countryId: scope.countryId,
          stateId: scope.stateId ?? { $exists: false },
          currency: scope.currency,
        },
        update: { $setOnInsert: { _id, worldEpoch, ...scope, cash: 0 } },
        upsert: true,
      },
    })),
    { ordered: false }
  );
}

/**
 * All participants, including companies whose producing sites closed, keep their
 * unpaid invoices. Cash is read immediately before freezing, never inferred from
 * sales or demographic estimates. The caller owns the whole-turn command fence.
 */
export async function runCorporationProducerMarket(
  db: Db,
  input: {
    worldEpoch: string;
    turn: number;
    /** The funded host already checked for a frozen receipt under the turn fence. */
    recoveryChecked?: boolean;
    corporations: readonly Corporation[];
    deferCorporateCreditsFor?: ReadonlySet<string>;
    prepare: () => readonly PreparedSector[];
    walletScopes: readonly ProducerWalletScope[];
    rates: ReadonlyMap<CurrencyCode, number>;
    demand?: Pick<
      TurnInput["production"],
      | "contractPairs"
      | "electricityNetwork"
      | "households"
      | "externalOrders"
      | "externalOffers"
      | "residualOrders"
      | "residualOffers"
      | "residualExportBuyers"
      | "residualBoostOffers"
      | "inputReservations"
      | "eligibleOffersByOrder"
      | "inputRoutes"
      | "spilloverShare"
      | "storeMarkup"
      | "ownSitesFirst"
      | "demandCurve"
      | "marketFirstAccounts"
      | "stockCoverTurns"
      | "clearingPriceByLane"
      | "postureAnchorByLane"
      | "countryOfProducer"
      | "trackCountryBooks"
      | "credit"
      | "salesAdvanceAtClearing"
      | "salesAdvanceRevenueShare"
      | "restartProbes"
      | "householdIncomeSpend"
      | "captiveShortValue"
      | "shortageAsk"
      | "importTariffs"
    >;
    /** Closing transfers frozen and published with the settlement (see applySettlementClose). */
    close?: Parameters<typeof settleProducerTurn>[1]["close"];
    sectorTailFields?: Parameters<typeof settleProducerTurn>[1]["sectorTailFields"];
  }
) {
  const resumed = input.recoveryChecked ? null : await resumeProducerTurn(db, input);
  if (resumed) return publishHostState(db, input.corporations, resumed);
  const timings: StageTimings = {};
  const clock = stageClock(timings);
  await assertProducerTurnFence(db, input.worldEpoch, input.turn);
  const prepared = input.prepare();
  const corporationIds = new Set(input.corporations.map((corp) => corp._id.toHexString()));
  if (corporationIds.size !== input.corporations.length)
    throw new Error("Duplicate producer corporation");
  for (const row of prepared)
    if (
      !corporationIds.has(row.target.corporationId) ||
      row.plan.accountId !== row.target.corporationId
    )
      throw new Error("Unbound corporation producer plan");
  for (const scope of input.walletScopes) observedRate(scope.currency, input.rates);
  await createProducerWallets(db, input.worldEpoch, input.walletScopes);
  const [corporations, wallets] = await Promise.all([
    corporationsCollection(db)
      .find(
        { _id: { $in: [...corporationIds].map((id) => new ObjectId(id)) } },
        {
          projection: {
            liquidCapital: 1,
            liquidCurrencyCode: 1,
            operatingReserveBalance: 1,
            producerPayables: 1,
            blockedTradeCorporationIds: 1,
          },
        }
      )
      .toArray(),
    producerEconomyAccountsCollection(db)
      .find(
        { worldEpoch: input.worldEpoch },
        { projection: { cash: 1, currency: 1, producerPayables: 1 } }
      )
      .toArray(),
  ]);
  if (corporations.length !== corporationIds.size)
    throw new Error("Producer corporation disappeared");
  const protectedOperatingReserves: OperatingReserveAccount[] = [];
  const producingCompanies = new Set(prepared.map(({ target }) => target.corporationId));
  const bindings: ProducerCashBinding[] = [
    ...corporations.flatMap((corp): ProducerCashBinding[] => {
      if (!corp.liquidCurrencyCode || !Number.isFinite(corp.liquidCapital))
        throw new Error("Producer corporation requires reconciled native cash");
      const id = corp._id.toHexString();
      const localPerAnchor = observedRate(corp.liquidCurrencyCode, input.rates);
      const binding: ProducerCashBinding = {
        kind: "corporation",
        accountId: id,
        corporationId: id,
        ...(input.deferCorporateCreditsFor?.has(id) ? { deferCredit: true } : {}),
        currency: corp.liquidCurrencyCode,
        localPerAnchor,
        openingCashLocal: corp.liquidCapital,
      };
      const reserve = corp.operatingReserveBalance ?? 0;
      if (!(reserve > 0) || !Number.isFinite(reserve) || !producingCompanies.has(id))
        return [binding];
      const reserveAccountId = operatingReserveAccountId(id);
      protectedOperatingReserves.push({ corporationAccountId: id, reserveAccountId });
      return [
        binding,
        {
          kind: "operatingReserve",
          accountId: reserveAccountId,
          corporationId: id,
          currency: corp.liquidCurrencyCode,
          localPerAnchor,
          openingCashLocal: reserve,
        },
      ];
    }),
    ...wallets.map((wallet): ProducerCashBinding => {
      if (!Number.isFinite(wallet.cash) || wallet.cash < 0)
        throw new Error("Invalid producer wallet cash");
      return {
        kind: "economyAccount",
        accountId: wallet._id,
        economyAccountId: wallet._id,
        currency: wallet.currency,
        localPerAnchor: observedRate(wallet.currency, input.rates),
        openingCashLocal: wallet.cash,
      };
    }),
  ];
  const openingPayables = [...corporations, ...wallets].flatMap(
    (row) => row.producerPayables?.claims ?? []
  );
  const openingAccounts = bindings.map((binding) => ({
    id: binding.accountId,
    cash: Math.max(0, binding.openingCashLocal / binding.localPerAnchor),
  }));
  const targets = prepared.map((row) => row.target);
  clock.lap("prepMs");
  const result = await settleProducerTurn(db, {
    stageTimingsMs: timings,
    worldEpoch: input.worldEpoch,
    planningBudgetMs: LIVE_PLANNING_BUDGET_MS,
    executionBudgetMs: LIVE_MARKET_EXECUTION_BUDGET_MS,
    deferTradeReceiptArchival: true,
    defer: deferAfterTurn,
    production: {
      ...input.demand,
      // Small aggregate differences can conceal large site-level errors.
      // Stop when settled, or retain diagnostics when a safety limit is reached.
      maximumPlanningPasses: LIVE_PLANNING_PASSES,
      planningRelativeTolerance: LIVE_PLANNING_RELATIVE_TOLERANCE,
      turn: input.turn,
      accounts: openingAccounts,
      ...(protectedOperatingReserves.length > 0 && { protectedOperatingReserves }),
      blockedAccountPairs: corporations.flatMap((corp) =>
        corp.blockedTradeCorporationIds?.length
          ? [[corp._id.toHexString(), corp.blockedTradeCorporationIds] as const]
          : []
      ),
      payables: openingPayables,
      producers: prepared.map((row) => row.plan),
    },
    bindings,
    targets,
    close: input.close,
    sectorTailFields: input.sectorTailFields,
  });
  const publishStarted = performance.now();
  const published = await publishHostState(db, input.corporations, {
    result,
    bindings,
    targets,
    openingAccounts,
    ...(result.publishedSectors &&
    input.corporations.every((corp) => corp.producerPayables?.worldEpoch === input.worldEpoch)
      ? { freshPayables: { worldEpoch: input.worldEpoch, turn: input.turn, openingPayables } }
      : {}),
  });
  timings.publishHostStateMs = performance.now() - publishStarted;
  // Timing only: one line per turn so the next slow turn names the stage that grew.
  console.info(
    `[producer-timing] turn=${input.turn} ${JSON.stringify(roundStageTimings(timings))}`
  );
  return published;
}

type SettledContext = Omit<
  NonNullable<Awaited<ReturnType<typeof resumeProducerTurn>>>,
  "request"
> & {
  freshPayables?: {
    worldEpoch: string;
    turn: number;
    openingPayables: readonly { debtorAccountId: string }[];
  };
};

export async function publishHostState(
  db: Db,
  corporations: readonly Corporation[],
  settled: SettledContext
) {
  const corporationIds = settled.bindings.flatMap((binding) =>
    binding.kind === "corporation" ? [binding.corporationId] : []
  );
  const corpIdSet = new Set(corporationIds);
  const canReusePayables =
    settled.freshPayables !== undefined &&
    settled.freshPayables.openingPayables.every(
      (claim) =>
        corpIdSet.has(claim.debtorAccountId) ||
        settled.bindings.some(
          (binding) =>
            binding.kind === "economyAccount" && binding.economyAccountId === claim.debtorAccountId
        )
    );
  const freshPayables = canReusePayables ? settled.freshPayables : undefined;
  // Still read scalar cash fields so concurrent player spends stay exact;
  // omit producerPayables on a fresh publish when the closing state is known.
  const [closingCorporations, closingSectors] = await Promise.all([
    corporationsCollection(db)
      .find(
        { _id: { $in: [...corporationIds].map((id) => new ObjectId(id)) } },
        {
          projection: {
            liquidCapital: 1,
            pendingOperatingCash: 1,
            operatingReserveBalance: 1,
            ...(freshPayables ? {} : { producerPayables: 1 }),
          },
          batchSize: 5000,
        }
      )
      .toArray(),
    settled.result.publishedSectors ??
      corporateSectorsCollection(db)
        .find(
          { _id: { $in: settled.targets.map((target) => new ObjectId(target.sectorId)) } },
          {
            projection: {
              corporationId: 1,
              producerSettlement: 1,
              producerCapacity: 1,
              producerInventory: 1,
              capitalStock: 1,
              capacityBookAnchor: 1,
              buildQueue: 1,
              constructionInProgressAnchor: 1,
              plantCount: 1,
              plantUnitRemainder: 1,
              mothballed: 1,
              sectorType: 1,
              strategyId: 1,
            },
            batchSize: 5000,
          }
        )
        .toArray(),
  ]);
  if (
    closingCorporations.length !== corporationIds.length ||
    closingSectors.length !== settled.targets.length
  )
    throw new Error("Producer publication target disappeared");
  const touchedDebtors = freshPayables
    ? new Set([
        ...freshPayables.openingPayables.map((claim) => claim.debtorAccountId),
        ...settled.result.payables.map((claim) => claim.debtorAccountId),
      ])
    : undefined;
  const closingClaimsByCorp = freshPayables
    ? new Map<string, (typeof settled.result.payables)[number][]>()
    : undefined;
  if (closingClaimsByCorp) {
    for (const claim of settled.result.payables) {
      const rows = closingClaimsByCorp.get(claim.debtorAccountId);
      if (rows) rows.push(claim);
      else closingClaimsByCorp.set(claim.debtorAccountId, [claim]);
    }
  }
  const closingByCorp = new Map(closingCorporations.map((corp) => [corp._id.toHexString(), corp]));
  for (const corp of corporations) {
    const id = corp._id.toHexString();
    const closing = closingByCorp.get(id)!;
    if (!closing) continue;
    corp.pendingOperatingCash = closing.pendingOperatingCash ?? 0;
    corp.liquidCapital = closing.liquidCapital + (closing.pendingOperatingCash ?? 0);
    corp.operatingReserveBalance = closing.operatingReserveBalance;
    if (freshPayables && touchedDebtors && closingClaimsByCorp) {
      if (touchedDebtors.has(id)) {
        corp.producerPayables = {
          worldEpoch: freshPayables.worldEpoch,
          turn: freshPayables.turn,
          claims: closingClaimsByCorp.get(id) ?? [],
        };
      }
    } else {
      corp.producerPayables = closing.producerPayables;
    }
  }
  const operatingByCorporation = new Map<
    string,
    { revenue: number; expenses: number; profit: number; cashFlow: number }
  >();
  const opening = new Map(settled.openingAccounts.map((account) => [account.id, account.cash]));
  const closing = new Map(settled.result.accounts.map((account) => [account.id, account.cash]));
  for (const id of corporationIds) {
    const reserveId = operatingReserveAccountId(id);
    operatingByCorporation.set(id, {
      revenue: 0,
      expenses: 0,
      profit: 0,
      cashFlow:
        closing.get(id)! -
        opening.get(id)! +
        ((closing.get(reserveId) ?? 0) - (opening.get(reserveId) ?? 0)),
    });
  }
  const ownerByProducer = new Map(
    settled.targets.map((target) => [target.producerId, target.corporationId])
  );
  for (const receipt of settled.result.producers) {
    const id = ownerByProducer.get(receipt.id);
    const totals = id && operatingByCorporation.get(id);
    if (!totals) throw new Error("Missing producer accounting owner");
    totals.revenue += receipt.revenue;
    totals.expenses += receipt.revenue - receipt.profit;
    totals.profit += receipt.profit;
  }
  return {
    result: settled.result,
    closingSectors,
    operatingByCorporation,
    openingAccounts: settled.openingAccounts,
  };
}
