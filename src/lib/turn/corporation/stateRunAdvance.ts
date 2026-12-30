/**
 * Shell for the state operating advance on a funded producer turn (see
 * stateRunAdvanceRules). Before the market plans, the owning treasury advances
 * each state company the gap between its cash and its full run; right after
 * settlement the company returns whatever of that advance it still holds.
 *
 * Both legs are durable, keyed settlements, so a retried turn replays the
 * frozen amounts instead of re-pricing them from cash the first attempt already
 * moved. The treasury side follows the existing SOE loss backing: with funded
 * Treasury cash it is a guarded transfer from spendable cash, otherwise the
 * signed `treasuryBalance` moves unconditionally (soft budget: a treasury that
 * cannot afford it goes into debt rather than leaving the plants idle).
 */
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import * as Sentry from "@sentry/nextjs";
import type { Corporation } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { settleTransition } from "@/lib/banking/settlementJournal";
import type { BankingTransition, TransitionLeg } from "@/lib/banking/rules/boundary";
import { writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  resolveTreasuryCashOptions,
  witnessTreasuryCash,
  type TreasuryCashOptions,
} from "@/lib/nationalization/treasuryLedger";
import {
  snapshotCorporationCurrency,
  snapshotTreasuryCurrency,
} from "@/lib/ledger/balanceSnapshot";
import type { ProducerPayable } from "@/lib/market/producerMarket/payablesRules";
import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import {
  stateRunAdvanceReturn,
  stateRunAdvances,
} from "@/lib/market/producerMarket/stateRunAdvanceRules";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import type { CorporationLookups } from "./types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import {
  cashCreditLegTarget,
  cashDebitLegTarget,
  loadResetTreasuryCashTargets,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { finalizeLedgerEntry } from "@/lib/ledger/emit";
import type { LedgerEntryInput } from "@/lib/ledger/types";

type CorpCash = Pick<
  Corporation,
  | "_id"
  | "liquidCapital"
  | "pendingOperatingCash"
  | "liquidCurrencyCode"
  | "producerPayables"
  | "countryOwnerId"
  | "countryId"
>;

export interface StateRunAdvanceContext {
  worldEpoch: string;
  turn: number;
  now: Date;
  /** Observed local-per-anchor rate by currency. */
  rates: ReadonlyMap<CurrencyCode, number>;
  /** Budget currency of each owning country. */
  treasuryCurrency: (countryId: string) => CurrencyCode | undefined;
  ledger?: TreasuryCashOptions;
}

/** Anchor advanced per company this turn, as frozen in its receipt. */
export type StateAdvances = Map<string, number>;

export const stateAdvanceKey = (worldEpoch: string, turn: number, corpId: string) =>
  `producer-state-advance:${worldEpoch}:${turn}:${corpId}`;
export const stateAdvanceReturnKey = (worldEpoch: string, turn: number, corpId: string) =>
  `producer-state-advance-return:${worldEpoch}:${turn}:${corpId}`;
const stateAdvanceReturnBatchKey = (worldEpoch: string, turn: number, countryId: string) =>
  `producer-state-advance-return-batch:${worldEpoch}:${turn}:${countryId}`;
const stateAdvanceReturnWorldKey = (worldEpoch: string, turn: number) =>
  `producer-state-advance-return-world:${worldEpoch}:${turn}`;

const ownerOf = (corp: CorpCash) => String(corp.countryOwnerId ?? corp.countryId ?? "");

type StateAdvanceReceipt = {
  _id: string;
  status?: string;
  legs?: {
    collection?: string;
    amount: number;
    valuation?: { localPerAnchor: number };
    filter?: { _id?: ObjectId };
  }[];
};

function frozenAnchor(receipt: StateAdvanceReceipt): number {
  const leg = receipt.legs?.find((l) => l.collection === "corporations");
  const rate = leg?.valuation?.localPerAnchor;
  return receipt.status === "rejected" || !leg || !rate ? 0 : leg.amount / rate;
}

/**
 * The anchor value each existing receipt froze on its corporation leg, so a
 * retry settles what the first attempt priced, not what live cash says now.
 */
async function frozenAnchors(db: Db, keys: readonly string[]): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const records = await bankMoneyMovesCollection<StateAdvanceReceipt>(db)
    .find({ _id: { $in: [...keys] } }, { projection: { status: 1, legs: 1 } })
    .toArray();
  return new Map(records.map((receipt) => [receipt._id, frozenAnchor(receipt)]));
}

async function loadStateCorps(
  db: Db,
  ids: readonly string[],
  includePending = false
): Promise<CorpCash[]> {
  if (ids.length === 0) return [];
  return corporationsCollection(db)
    .find(
      { _id: { $in: ids.map((id) => new ObjectId(id)) } },
      {
        projection: {
          liquidCapital: 1,
          ...(includePending ? { pendingOperatingCash: 1 } : {}),
          liquidCurrencyCode: 1,
          producerPayables: 1,
          countryOwnerId: 1,
          countryId: 1,
        },
      }
    )
    .toArray();
}

/** One leg pair plus the signed fiscal projection, in either treasury mode. */
function advanceTransition(input: {
  key: string;
  kind: "producer_state_advance" | "producer_state_advance_return";
  turn: number;
  now: Date;
  corp: CorpCash;
  countryId: string;
  amountAnchor: number;
  corpRate: number;
  treasuryCurrency: CurrencyCode;
  treasuryRate: number;
  fundedTreasury: boolean;
  resetTarget?: ResetTreasuryCashTarget;
}): { transition: BankingTransition; corpLocal: number; treasuryLocal: number } {
  const corpCurrency = input.corp.liquidCurrencyCode ?? "USD";
  const corpLocal = input.amountAnchor * input.corpRate;
  const treasuryLocal = Math.round(
    writeGovBudgetLocal(input.amountAnchor, input.treasuryCurrency, input.treasuryRate)
  );
  const toCorp = input.kind === "producer_state_advance";
  const corpLeg: TransitionLeg = {
    kind: toCorp ? "credit" : "debit",
    amount: corpLocal,
    valuation: { currencyCode: corpCurrency, localPerAnchor: input.corpRate },
    collection: "corporations",
    filter: { _id: input.corp._id },
    path: "liquidCapital",
    note: toCorp ? "state operating advance for this turn's run" : "unspent operating advance",
  };
  const treasuryValuation = {
    currencyCode: input.treasuryCurrency,
    localPerAnchor: treasuryLocal / input.amountAnchor,
  };
  // With funded Treasury cash the advance is a real transfer from spendable
  // cash. Without it the signed balance below is the only treasury account, so
  // the cash enters (and leaves) the company through a named mint and burn.
  const usesResetTreasury = input.fundedTreasury && input.resetTarget !== undefined;
  const treasuryLegTarget = usesResetTreasury
    ? toCorp
      ? cashDebitLegTarget(
          new Map([[input.countryId, input.resetTarget!]]),
          input.countryId,
          { countryId: input.countryId },
          treasuryLocal
        )
      : cashCreditLegTarget(new Map([[input.countryId, input.resetTarget!]]), input.countryId, {
          _id: getNationalBudgetId(input.countryId as CountryId),
        })
    : null;
  const treasuryLeg: TransitionLeg = input.fundedTreasury
    ? {
        kind: toCorp ? "debit" : "credit",
        amount: treasuryLocal,
        valuation: treasuryValuation,
        collection: treasuryLegTarget ? treasuryLegTarget.collection : "federalBudget",
        filter: treasuryLegTarget
          ? treasuryLegTarget.filter
          : toCorp
            ? { countryId: input.countryId, treasuryCashLocal: { $gte: treasuryLocal } }
            : { _id: getNationalBudgetId(input.countryId as CountryId) },
        path: treasuryLegTarget ? treasuryLegTarget.path : "treasuryCashLocal",
        ...(usesResetTreasury
          ? {}
          : { inc: { treasuryBalance: toCorp ? -treasuryLocal : treasuryLocal } }),
        set: { updatedAt: input.now },
        note: toCorp ? "advance from spendable Treasury cash" : "advance returned to Treasury cash",
      }
    : {
        kind: toCorp ? "mint" : "burn",
        amount: corpLocal,
        valuation: { currencyCode: corpCurrency, localPerAnchor: input.corpRate },
        note: toCorp
          ? "advance drawn on the owning treasury's signed balance"
          : "advance returned to the owning treasury's signed balance",
      };
  return {
    corpLocal,
    treasuryLocal,
    transition: {
      key: input.key,
      kind: input.kind,
      turn: input.turn,
      currency: corpCurrency,
      legs: toCorp ? [treasuryLeg, corpLeg] : [corpLeg, treasuryLeg],
      projections:
        input.fundedTreasury && !usesResetTreasury
          ? []
          : [
              {
                collection: "federalBudget",
                filter: toCorp
                  ? { countryId: input.countryId }
                  : { _id: getNationalBudgetId(input.countryId as CountryId) },
                update: {
                  $inc: { treasuryBalance: toCorp ? -treasuryLocal : treasuryLocal },
                  $set: { updatedAt: input.now },
                },
                note: "Signed fiscal position moves with the state operating advance",
              },
            ],
      event: {
        kind: "monetary.executed",
        command: "producerMarket.stateRunAdvance",
        subjectType: "government",
        subjectId: input.countryId,
        amount: treasuryLocal,
        meta: { flow: "soe_loss_backing" },
      },
    },
  };
}

/** Witness both sides like the SOE loss backing: the treasury leg only off funded cash. */
async function witness(
  db: Db,
  ledger: TreasuryCashOptions,
  corp: CorpCash,
  countryId: string,
  corpLocal: number,
  treasuryLocal: number,
  now: Date
) {
  if (!ledger.context?.treasuryCashLedgerEnabled)
    await witnessTreasuryCash(db, ledger, {
      flow: "soe_loss_backing",
      account: { kind: "government", countryId: countryId as CountryId },
      amount: treasuryLocal,
      now,
      site: "producerMarket/stateRunAdvance",
    });
  await witnessTreasuryCash(db, ledger, {
    flow: "soe_loss_backing",
    account: {
      kind: "corporation",
      corpId: corp._id.toHexString(),
      currency: snapshotCorporationCurrency(corp),
    },
    amount: corpLocal,
    now,
    site: "producerMarket/stateRunAdvance",
  });
}

async function treasuryCashByCountry(
  db: Db,
  countryIds: readonly string[],
  resetTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>
): Promise<Map<string, number>> {
  const nonResetIds = countryIds.filter((id) => !resetTargets?.has(id));
  const rows = nonResetIds.length
    ? await federalBudgetCollection(db)
        .find(
          { countryId: { $in: nonResetIds as CountryId[] } },
          { projection: { countryId: 1, treasuryCashLocal: 1 } }
        )
        .toArray()
    : [];
  const out = new Map(
    rows.map((r) => [
      String(r.countryId),
      Math.max(0, (r as { treasuryCashLocal?: number }).treasuryCashLocal ?? 0),
    ])
  );
  for (const id of countryIds) {
    const target = resetTargets?.get(id);
    if (target) out.set(id, Math.max(0, target.cashLocal));
  }
  return out;
}

type AdvanceInput = { plans: readonly ProductionPlan[]; stateCorpIds: ReadonlySet<string> };

export async function advanceFundedStateRuns(
  db: Db,
  ctx: StateRunAdvanceContext,
  demand: {
    preparedSectors: readonly { plan: ProductionPlan }[];
    ownerKindByCompany: ReadonlyMap<string, string>;
  },
  lookups: Pick<CorporationLookups, "preset" | "federalBudgets">,
  references?: {
    gameConfig: { ledgerShadow?: boolean; treasuryCashLedgerEnabled?: boolean } | null;
    exchangeRates: Promise<readonly { currencyCode: string; rate: number }[]>;
  }
): Promise<StateAdvances> {
  const started = performance.now();
  try {
    const stateCorpIds = new Set(
      [...demand.ownerKindByCompany].flatMap(([id, kind]) => (kind === "state" ? [id] : []))
    );
    if (!stateCorpIds.size) return new Map();
    const gameConfig = references
      ? Promise.resolve(references.gameConfig)
      : gameConfigCollection(db).findOne(
          { _id: "default" },
          { projection: { ledgerShadow: 1, treasuryCashLedgerEnabled: 1 } }
        );
    const ledger = gameConfig.then(async (config) => {
      const ledgerShadowEnabled = config?.ledgerShadow === true;
      const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
      // The producer lookup also includes authored rates for operating cash.
      const rates = ledgerShadowEnabled
        ? new Map(
            (
              await (references?.exchangeRates ??
                exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
                  .find({}, { projection: { currencyCode: 1, rate: 1 } })
                  .toArray())
            ).map(({ currencyCode, rate }) => [currencyCode, rate])
          )
        : ctx.rates;
      const resetTreasuryTargets = treasuryCashLedgerEnabled
        ? await loadResetTreasuryCashTargets(
            db,
            lookups.federalBudgets.map((budget) => budget.countryId)
          )
        : undefined;
      return (ctx.ledger = {
        context:
          ledgerShadowEnabled || treasuryCashLedgerEnabled
            ? {
                turn: ctx.turn,
                preset: lookups.preset ?? DEFAULT_SEED_PRESET,
                rates,
                treasuryCurrencies: new Map(
                  lookups.federalBudgets.map((budget) => [
                    budget.countryId,
                    snapshotTreasuryCurrency({
                      countryId: budget.countryId,
                      currencyCode: budget.currencyCode as CurrencyCode | undefined,
                    }),
                  ])
                ),
                ledgerShadowEnabled,
                treasuryCashLedgerEnabled,
                ...(resetTreasuryTargets && resetTreasuryTargets.size > 0
                  ? { resetTreasuryTargets }
                  : {}),
              }
            : null,
      });
    });
    return await advanceStateRuns(db, ctx, {
      plans: demand.preparedSectors.map(({ plan }) => plan),
      stateCorpIds,
      ledger,
    });
  } finally {
    recordPhaseSubstep("fundedProducer.advanceStateRuns", performance.now() - started);
  }
}

/**
 * Advance every state company the cash its full run needs, before the market
 * plans. Returns the anchor each company was advanced (frozen on a retry).
 */
export async function advanceStateRuns(
  db: Db,
  ctx: StateRunAdvanceContext,
  input: AdvanceInput & { ledger?: Promise<TreasuryCashOptions> }
): Promise<StateAdvances> {
  const advanced: StateAdvances = new Map();
  const ids = [...input.stateCorpIds].sort();
  if (ids.length === 0) return advanced;
  const [corps, frozen, ledger] = await Promise.all([
    loadStateCorps(db, ids),
    frozenAnchors(
      db,
      ids.map((id) => stateAdvanceKey(ctx.worldEpoch, ctx.turn, id))
    ),
    input.ledger ?? resolveTreasuryCashOptions(db, ctx.ledger),
  ]);
  const rateOf = (code: string | null | undefined) => {
    const r = code ? ctx.rates.get(code as CurrencyCode) : undefined;
    return r && Number.isFinite(r) && r > 0 ? r : null;
  };
  const cashByAccount = new Map<string, number>();
  const payables: ProducerPayable[] = [];
  for (const corp of corps) {
    const rate = rateOf(corp.liquidCurrencyCode);
    if (!rate) continue;
    cashByAccount.set(corp._id.toHexString(), Math.max(0, (corp.liquidCapital ?? 0) / rate));
    payables.push(...(corp.producerPayables?.claims ?? []));
  }
  const fresh = new Map(
    stateRunAdvances({
      plans: input.plans,
      payables,
      cashByAccount,
      stateAccountIds: new Set(cashByAccount.keys()),
    }).map((a) => [a.accountId, a.amount])
  );
  const fundedTreasury = ledger.context?.treasuryCashLedgerEnabled === true;
  const resetTreasuryTargets = ledger.context?.resetTreasuryTargets;
  const spendable = fundedTreasury
    ? await treasuryCashByCountry(db, [...new Set(corps.map(ownerOf))], resetTreasuryTargets)
    : null;
  // Partition by treasury country so corps drawing on the same country treasury
  // run serially in deterministic order while disjoint countries execute concurrently.
  const corpsByCountry = new Map<string, typeof corps>();
  for (const corp of corps) {
    const countryId = ownerOf(corp);
    let lane = corpsByCountry.get(countryId);
    if (!lane) {
      lane = [];
      corpsByCountry.set(countryId, lane);
    }
    lane.push(corp);
  }
  const countryLanes = [...corpsByCountry.values()];
  const advanceConcurrency = Math.min(8, Math.max(1, countryLanes.length));
  let advanceCursor = 0;
  await Promise.all(
    Array.from({ length: advanceConcurrency }, async () => {
      while (advanceCursor < countryLanes.length) {
        const lane = countryLanes[advanceCursor++];
        for (const corp of lane) {
          const id = corp._id.toHexString();
          const key = stateAdvanceKey(ctx.worldEpoch, ctx.turn, id);
          const replay = frozen.has(key);
          let amountAnchor = replay ? frozen.get(key)! : (fresh.get(id) ?? 0);
          const countryId = ownerOf(corp);
          const treasuryCurrency = ctx.treasuryCurrency(countryId);
          const corpRate = rateOf(corp.liquidCurrencyCode);
          const treasuryRate = treasuryCurrency ? rateOf(treasuryCurrency) : null;
          if (!(amountAnchor > 0) || !treasuryCurrency || !corpRate || !treasuryRate) continue;
          // Funded Treasury cash cannot go below zero: advance what it can spend and
          // let the run scale down on the rest, as a private company's would.
          if (spendable && !replay) {
            // The Treasury leg settles in whole units, so cap at the whole units it
            // holds. Rounding a fraction up would ask for more than its cash.
            const left = Math.floor(spendable.get(countryId) ?? 0);
            const capAnchor = left / treasuryRate;
            amountAnchor = Math.min(amountAnchor, capAnchor);
            if (!(amountAnchor > 0)) continue;
          }
          const built = advanceTransition({
            key,
            kind: "producer_state_advance",
            turn: ctx.turn,
            now: ctx.now,
            corp,
            countryId,
            amountAnchor,
            corpRate,
            treasuryCurrency,
            treasuryRate,
            fundedTreasury,
            resetTarget: resetTreasuryTargets?.get(countryId),
          });
          if (!(built.treasuryLocal > 0)) continue;
          if (spendable && !replay)
            spendable.set(countryId, (spendable.get(countryId) ?? 0) - built.treasuryLocal);
          const result = await settleTransition(db, built.transition);
          if (result.status === "rejected" || result.status === "partial") {
            // A refused advance leaves the company on its own cash, as before this
            // change; the turn goes on rather than stopping the whole economy.
            Sentry.captureMessage("State operating advance did not settle", {
              level: "warning",
              extra: { key, status: result.status, error: result.error },
            });
            continue;
          }
          if (result.status === "applied")
            await witness(
              db,
              ledger,
              corp,
              countryId,
              built.corpLocal,
              -built.treasuryLocal,
              ctx.now
            );
          advanced.set(id, amountAnchor);
        }
      }
    })
  );
  return advanced;
}

/**
 * Return each state company's unspent advance to its treasury right after
 * settlement, capped at the cash it holds. Returns the local amount each
 * company paid back, so the caller can keep its in-memory cash in step.
 */
export async function returnStateRunAdvances(
  db: Db,
  ctx: StateRunAdvanceContext,
  advances: StateAdvances,
  closingCash?: Map<string, number>
): Promise<Map<string, number>> {
  const returnedLocal = new Map<string, number>();
  const ids = [...advances.keys()].sort();
  if (ids.length === 0) return returnedLocal;
  const prefix = `producer-state-advance-return-batch:${ctx.worldEpoch}:${ctx.turn}:`;
  const worldKey = stateAdvanceReturnWorldKey(ctx.worldEpoch, ctx.turn);
  const individualKeys = new Set(
    ids.map((id) => stateAdvanceReturnKey(ctx.worldEpoch, ctx.turn, id))
  );
  const [corps, ledger, receipts] = await Promise.all([
    loadStateCorps(db, ids, closingCash !== undefined),
    resolveTreasuryCashOptions(db, ctx.ledger),
    bankMoneyMovesCollection<StateAdvanceReceipt>(db)
      .find(
        {
          $or: [
            { _id: { $in: [...individualKeys, worldKey] } },
            { _id: { $gte: prefix, $lt: `${prefix}\uffff` } },
          ],
        },
        { projection: { status: 1, legs: 1 } }
      )
      .toArray(),
  ]);
  corps.sort((a, b) => a._id.toHexString().localeCompare(b._id.toHexString()));
  const liquidById = new Map(
    corps.map((corp) => [corp._id.toHexString(), corp.liquidCapital ?? 0])
  );
  const pendingById = new Map(
    corps.map((corp) => [corp._id.toHexString(), corp.pendingOperatingCash ?? 0])
  );
  for (const [id, liquid] of liquidById) closingCash?.set(id, liquid + (pendingById.get(id) ?? 0));
  const refreshCash = new Set<string>();
  const recordReturnedCash = (id: string, amount: number) => {
    const liquid = (liquidById.get(id) ?? 0) - amount;
    liquidById.set(id, liquid);
    closingCash?.set(id, liquid + (pendingById.get(id) ?? 0));
  };
  const fundedTreasury = ledger.context?.treasuryCashLedgerEnabled === true;
  const frozen = new Map<string, number>();
  const priorByKey = new Map<string, StateAdvanceReceipt>();
  for (const receipt of receipts) {
    if (individualKeys.has(receipt._id)) frozen.set(receipt._id, frozenAnchor(receipt));
    else priorByKey.set(receipt._id, receipt);
  }
  const worldPrior = priorByKey.get(worldKey);
  const worldPriorLocal = new Map(
    worldPrior?.legs
      ?.filter((leg) => leg.collection === "corporations" && leg.filter?._id)
      .map((leg) => [String(leg.filter!._id), leg.amount]) ?? []
  );
  const hasNewCorp =
    worldPrior !== undefined && corps.some((corp) => !worldPriorLocal.has(corp._id.toHexString()));
  const returnByCountry = new Map<string, typeof corps>();
  for (const corp of corps) {
    const priorAmount = worldPriorLocal.get(corp._id.toHexString());
    if (hasNewCorp && priorAmount !== undefined) {
      returnedLocal.set(corp._id.toHexString(), priorAmount);
      continue;
    }
    const countryId = ownerOf(corp);
    let lane = returnByCountry.get(countryId);
    if (!lane) {
      lane = [];
      returnByCountry.set(countryId, lane);
    }
    lane.push(corp);
  }
  const returnLanes = [...returnByCountry.values()];
  const batchedWitnesses: { key: string; index: number; entry: LedgerEntryInput }[] = [];
  let checkExistingWitnesses = false;
  const useWorldBatch =
    !hasNewCorp && priorByKey.size === (worldPrior ? 1 : 0) && frozen.size === 0;
  if (useWorldBatch) {
    const parts = corps.flatMap((corp) => {
      const id = corp._id.toHexString();
      const countryId = ownerOf(corp);
      const corpRate = ctx.rates.get((corp.liquidCurrencyCode ?? "USD") as CurrencyCode);
      const treasuryCurrency = ctx.treasuryCurrency(countryId);
      const treasuryRate = treasuryCurrency ? ctx.rates.get(treasuryCurrency) : undefined;
      if (!corpRate || !(corpRate > 0) || !treasuryCurrency || !treasuryRate || !(treasuryRate > 0))
        return [];
      const heldAnchor = Math.max(0, Math.floor(corp.liquidCapital ?? 0)) / corpRate;
      const amountAnchor = worldPrior
        ? (worldPriorLocal.get(id) ?? 0) / corpRate
        : stateRunAdvanceReturn(advances.get(id) ?? 0, heldAnchor);
      if (!(amountAnchor > 0)) return [];
      const built = advanceTransition({
        key: worldKey,
        kind: "producer_state_advance_return",
        turn: ctx.turn,
        now: ctx.now,
        corp,
        countryId,
        amountAnchor,
        corpRate,
        treasuryCurrency,
        treasuryRate,
        fundedTreasury,
        resetTarget: ledger.context?.resetTreasuryTargets?.get(countryId),
      });
      return built.treasuryLocal > 0 ? [{ corp, id, countryId, amountAnchor, built }] : [];
    });
    if (parts.length > 0) {
      const first = parts[0].built.transition;
      const byCountry = new Map<string, typeof parts>();
      for (const part of parts) {
        const group = byCountry.get(part.countryId) ?? [];
        group.push(part);
        byCountry.set(part.countryId, group);
      }
      const treasuryLocal = parts.reduce((sum, part) => sum + part.built.treasuryLocal, 0);
      const transition: BankingTransition = {
        ...first,
        key: worldKey,
        legs: [
          ...parts.map((part) => part.built.transition.legs[0]),
          ...(fundedTreasury
            ? [...byCountry].map(([countryId, group]) => {
                const amount = group.reduce((sum, part) => sum + part.built.treasuryLocal, 0);
                const anchor = group.reduce((sum, part) => sum + part.amountAnchor, 0);
                const usesReset = ledger.context?.resetTreasuryTargets?.has(countryId) === true;
                return {
                  ...group[0].built.transition.legs[1],
                  amount,
                  ...(usesReset ? {} : { inc: { treasuryBalance: amount } }),
                  set: { updatedAt: ctx.now },
                  valuation: {
                    currencyCode: ctx.treasuryCurrency(countryId)!,
                    localPerAnchor: amount / anchor,
                  },
                };
              })
            : parts.map((part) => part.built.transition.legs[1])),
        ],
        projections: [
          ...(!fundedTreasury
            ? [...byCountry].map(([, group]) => ({
                ...group[0].built.transition.projections[0],
                update: {
                  $inc: {
                    treasuryBalance: group.reduce((sum, part) => sum + part.built.treasuryLocal, 0),
                  },
                  $set: { updatedAt: ctx.now },
                },
              }))
            : [...byCountry]
                .filter(([countryId]) => ledger.context?.resetTreasuryTargets?.has(countryId))
                .map(([, group]) => ({
                  ...group[0].built.transition.projections[0],
                  update: {
                    $inc: {
                      treasuryBalance: group.reduce(
                        (sum, part) => sum + part.built.treasuryLocal,
                        0
                      ),
                    },
                    $set: { updatedAt: ctx.now },
                  },
                }))),
        ],
        batchIndependentDebits: true,
        event: { ...first.event, subjectId: "world", amount: treasuryLocal },
      };
      const result = await settleTransition(db, transition);
      if (result.status === "rejected" || result.status === "partial") {
        if (result.status === "partial") for (const part of parts) refreshCash.add(part.id);
        Sentry.captureMessage("State operating advance return did not settle", {
          level: "warning",
          extra: { key: worldKey, status: result.status, error: result.error },
        });
      } else {
        if (result.status !== "applied") checkExistingWitnesses = true;
        if (result.status === "applied")
          for (const part of parts) recordReturnedCash(part.id, part.built.corpLocal);
        else for (const part of parts) refreshCash.add(part.id);
        const context = ledger.context;
        if (context && context.ledgerShadowEnabled !== false) {
          // Receipt keys depend on witness order across retries.
          const witnesses: LedgerEntryInput[][] = [];
          await Promise.all(
            parts.map((part) => {
              const pending: LedgerEntryInput[] = [];
              witnesses.push(pending);
              return witness(
                db,
                { context: { ...context, pending } },
                part.corp,
                part.countryId,
                -part.built.corpLocal,
                part.built.treasuryLocal,
                ctx.now
              );
            })
          );
          let index = 0;
          for (const pending of witnesses)
            for (const entry of pending)
              batchedWitnesses.push({ key: worldKey, index: index++, entry });
        }
        for (const part of parts) returnedLocal.set(part.id, part.built.corpLocal);
      }
    }
  } else {
    const returnConcurrency = Math.min(8, Math.max(1, returnLanes.length));
    let returnCursor = 0;
    await Promise.all(
      Array.from({ length: returnConcurrency }, async () => {
        while (returnCursor < returnLanes.length) {
          const lane = returnLanes[returnCursor++];
          const country = ownerOf(lane[0]);
          const batchKey = stateAdvanceReturnBatchKey(ctx.worldEpoch, ctx.turn, country);
          if (
            (lane.length > 1 || priorByKey.has(batchKey)) &&
            !lane.some((corp) =>
              frozen.has(stateAdvanceReturnKey(ctx.worldEpoch, ctx.turn, corp._id.toHexString()))
            )
          ) {
            const prior = priorByKey.get(batchKey);
            const priorLocal = new Map(
              prior?.legs
                ?.filter((leg) => leg.collection === "corporations" && leg.filter?._id)
                .map((leg) => [String(leg.filter!._id), leg.amount]) ?? []
            );
            const parts = lane.flatMap((corp) => {
              const id = corp._id.toHexString();
              const corpRate = ctx.rates.get((corp.liquidCurrencyCode ?? "USD") as CurrencyCode);
              const treasuryCurrency = ctx.treasuryCurrency(country);
              const treasuryRate = treasuryCurrency ? ctx.rates.get(treasuryCurrency) : undefined;
              if (
                !corpRate ||
                !(corpRate > 0) ||
                !treasuryCurrency ||
                !treasuryRate ||
                !(treasuryRate > 0)
              )
                return [];
              const heldAnchor = Math.max(0, Math.floor(corp.liquidCapital ?? 0)) / corpRate;
              const amountAnchor = prior
                ? (priorLocal.get(id) ?? 0) / corpRate
                : stateRunAdvanceReturn(advances.get(id) ?? 0, heldAnchor);
              if (!(amountAnchor > 0)) return [];
              const built = advanceTransition({
                key: batchKey,
                kind: "producer_state_advance_return",
                turn: ctx.turn,
                now: ctx.now,
                corp,
                countryId: country,
                amountAnchor,
                corpRate,
                treasuryCurrency,
                treasuryRate,
                fundedTreasury,
                resetTarget: ledger.context?.resetTreasuryTargets?.get(country),
              });
              return built.treasuryLocal > 0 ? [{ corp, id, amountAnchor, built }] : [];
            });
            if (parts.length > 0) {
              const treasuryLocal = parts.reduce((sum, part) => sum + part.built.treasuryLocal, 0);
              const anchor = parts.reduce((sum, part) => sum + part.amountAnchor, 0);
              const first = parts[0].built.transition;
              const usesReset = ledger.context?.resetTreasuryTargets?.has(country) === true;
              const transition: BankingTransition = {
                ...first,
                key: batchKey,
                legs: [
                  ...parts.map((part) => part.built.transition.legs[0]),
                  ...(fundedTreasury
                    ? [
                        {
                          ...first.legs[1],
                          amount: treasuryLocal,
                          ...(usesReset ? {} : { inc: { treasuryBalance: treasuryLocal } }),
                          set: { updatedAt: ctx.now },
                          valuation: {
                            currencyCode: ctx.treasuryCurrency(country)!,
                            localPerAnchor: treasuryLocal / anchor,
                          },
                        },
                      ]
                    : parts.map((part) => part.built.transition.legs[1])),
                ],
                projections:
                  fundedTreasury && !usesReset
                    ? []
                    : [
                        {
                          ...first.projections[0],
                          update: {
                            $inc: { treasuryBalance: treasuryLocal },
                            $set: { updatedAt: ctx.now },
                          },
                        },
                      ],
                batchIndependentDebits: true,
                event: { ...first.event, amount: treasuryLocal },
              };
              const result = await settleTransition(db, transition);
              if (result.status === "rejected" || result.status === "partial") {
                if (result.status === "partial") for (const part of parts) refreshCash.add(part.id);
                Sentry.captureMessage("State operating advance return did not settle", {
                  level: "warning",
                  extra: { key: batchKey, status: result.status, error: result.error },
                });
                continue;
              }
              if (result.status !== "applied") checkExistingWitnesses = true;
              if (result.status === "applied")
                for (const part of parts) recordReturnedCash(part.id, part.built.corpLocal);
              else for (const part of parts) refreshCash.add(part.id);
              const pending: LedgerEntryInput[] = [];
              const witnessOptions: TreasuryCashOptions = {
                context: ledger.context ? { ...ledger.context, pending } : null,
              };
              for (const part of parts) {
                await witness(
                  db,
                  witnessOptions,
                  part.corp,
                  country,
                  -part.built.corpLocal,
                  part.built.treasuryLocal,
                  ctx.now
                );
                returnedLocal.set(part.id, part.built.corpLocal);
              }
              pending.forEach((entry, index) =>
                batchedWitnesses.push({ key: batchKey, index, entry })
              );
            }
            continue;
          }
          for (const corp of lane) {
            const id = corp._id.toHexString();
            const key = stateAdvanceReturnKey(ctx.worldEpoch, ctx.turn, id);
            const corpRate = ctx.rates.get((corp.liquidCurrencyCode ?? "USD") as CurrencyCode);
            const countryId = ownerOf(corp);
            const treasuryCurrency = ctx.treasuryCurrency(countryId);
            const treasuryRate = treasuryCurrency ? ctx.rates.get(treasuryCurrency) : undefined;
            if (
              !corpRate ||
              !(corpRate > 0) ||
              !treasuryCurrency ||
              !treasuryRate ||
              !(treasuryRate > 0)
            )
              continue;
            // Floor the held cash a hair so float error cannot ask the guarded debit
            // for more than the company holds.
            const heldAnchor = Math.max(0, Math.floor(corp.liquidCapital ?? 0)) / corpRate;
            const amountAnchor = frozen.has(key)
              ? frozen.get(key)!
              : stateRunAdvanceReturn(advances.get(id) ?? 0, heldAnchor);
            if (!(amountAnchor > 0)) continue;
            const built = advanceTransition({
              key,
              kind: "producer_state_advance_return",
              turn: ctx.turn,
              now: ctx.now,
              corp,
              countryId,
              amountAnchor,
              corpRate,
              treasuryCurrency,
              treasuryRate,
              fundedTreasury,
              resetTarget: ledger.context?.resetTreasuryTargets?.get(countryId),
            });
            if (!(built.treasuryLocal > 0)) continue;
            const result = await settleTransition(db, built.transition);
            if (result.status === "rejected" || result.status === "partial") {
              if (result.status === "partial") refreshCash.add(id);
              Sentry.captureMessage("State operating advance return did not settle", {
                level: "warning",
                extra: { key, status: result.status, error: result.error },
              });
              continue;
            }
            if (result.status === "applied") {
              recordReturnedCash(id, built.corpLocal);
              await witness(
                db,
                ledger,
                corp,
                countryId,
                -built.corpLocal,
                built.treasuryLocal,
                ctx.now
              );
              returnedLocal.set(id, built.corpLocal);
            } else refreshCash.add(id);
          }
        }
      })
    );
  }
  if (batchedWitnesses.length > 0) {
    const docs = batchedWitnesses.map(({ key, index, entry }) => ({
      ...finalizeLedgerEntry(entry),
      _id: new ObjectId(
        createHash("sha256").update(`${key}:witness:${index}`).digest("hex").slice(0, 24)
      ),
    }));
    const existing = checkExistingWitnesses
      ? await ledgerEntriesCollection(db)
          .find({ _id: { $in: docs.map((entry) => entry._id) } }, { projection: { _id: 1 } })
          .toArray()
      : [];
    const done = new Set(existing.map((entry) => entry._id.toHexString()));
    const missing = checkExistingWitnesses
      ? docs.filter((entry) => !done.has(entry._id.toHexString()))
      : docs;
    if (missing.length > 0) {
      try {
        await ledgerEntriesCollection(db).insertMany(missing, { ordered: false });
      } catch (error) {
        const after = await ledgerEntriesCollection(db)
          .find({ _id: { $in: docs.map((entry) => entry._id) } }, { projection: { _id: 1 } })
          .toArray();
        if (after.length !== docs.length) throw error;
      }
    }
  }
  if (closingCash && refreshCash.size > 0) {
    const refreshed = await loadStateCorps(db, [...refreshCash], true);
    for (const corp of refreshed)
      closingCash.set(
        corp._id.toHexString(),
        (corp.liquidCapital ?? 0) + (corp.pendingOperatingCash ?? 0)
      );
  }
  return returnedLocal;
}
