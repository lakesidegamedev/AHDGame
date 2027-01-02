import {
  couponBatchKey,
  OPEN_CLAIM,
  sovereignCouponClaimStore,
} from "@/lib/banking/sovereignCouponPrefetch";

import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";

import type { FederalBudget, FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import type { Corporation } from "@/lib/db/types/corporation";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";

import type { BankingTransition, TransitionLeg } from "@/lib/banking/rules/boundary";

import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
import { claimAtFiscalScale } from "@/lib/budget/rules/fiscalScale";
import {
  planSovereignCouponInstallment,
  sovereignCouponHasPlayerHolder,
  sovereignCouponSettlementOrder,
} from "@/lib/banking/rules/sovereignCoupons";
import { checkBalancedTransfer } from "@/lib/banking/rules/invariants";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "./npcBulkLoanService";
import { couponCashWitness, payoutTransition } from "@/lib/banking/sovereignCouponPayout";
import {
  fundedCouponPayeeWitness,
  type CouponCashWitnessContext,
} from "@/lib/banking/fundedCouponPayeeWitness";

function filterValueKey(value: unknown): string {
  if (value === null) return "n";
  if (value === undefined) return "u";
  if (typeof value === "object" && value !== null && "$exists" in value) {
    return `e${(value as { $exists?: unknown }).$exists ? 1 : 0}`;
  }
  const text = String(value);
  return `s${text.length}:${text}`;
}

function corporateGuardKey(filter: Record<string, unknown> | undefined): string {
  if (!filter) return "";
  const liquid = "liquidCurrencyCode" in filter ? filterValueKey(filter.liquidCurrencyCode) : "";
  const country = "countryId" in filter ? filterValueKey(filter.countryId) : "";
  const status = "bankCharter.status" in filter ? filterValueKey(filter["bankCharter.status"]) : "";
  const currency =
    "bankCharter.currency" in filter ? filterValueKey(filter["bankCharter.currency"]) : "";
  return `${liquid}|${country}|${status}|${currency}`;
}

export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, writeErrors } = error as { code?: unknown; writeErrors?: unknown };
  if (code === 11000) return true;
  return (
    Array.isArray(writeErrors) &&
    writeErrors.length > 0 &&
    writeErrors.every((row) => (row as { code?: unknown })?.code === 11000)
  );
}

export /**
 * One balanced receipt for many claims in one currency. It is the per-claim
 * receipts added together: one Treasury debit for the sum of the claims, and
 * one credit per payee holding the sum of that payee's per-claim credits, each
 * valued at the frozen quotes it summed. The debit is valued at the anchor sum
 * of the credits, so the receipt nets exactly. Each claim keeps its own frozen
 * quote on its record, and leaves the queue only after the receipt lands.
 */
function batchPayoutTransition(
  claims: FundedSovereignCouponClaim[],
  budgetId: string,
  turn: number,
  witnessRate: number,
  witnessContext?: CouponCashWitnessContext,
  preparedSingles?: BankingTransition[],
  resetTarget?: ResetTreasuryCashTarget
): BankingTransition {
  const currencyCode = claims[0].currencyCode;
  const credits = new Map<
    string,
    {
      leg: TransitionLeg;
      currencyCode: string;
      amount: number;
      anchor: number;
      inc: Record<string, number>;
    }
  >();
  const couponsIn = new Map<string, number>();
  let amount = 0;
  for (const [index, claim] of claims.entries()) {
    amount += claim.amountLocal;
    const single =
      preparedSingles?.[index] ??
      payoutTransition(
        claim,
        budgetId,
        Math.max(turn, claim.dueTurn),
        undefined,
        undefined,
        resetTarget
      );
    for (const leg of single.legs) {
      if (leg.kind !== "credit" || !leg.valuation) continue;
      // A corporate credit's guard is part of its target: two claims frozen
      // under different payee currency guards keep separate legs.
      const guard = leg.collection === "corporations" ? `|${corporateGuardKey(leg.filter)}` : "";
      const target = `${leg.collection}|${String((leg.filter as { _id?: unknown })._id)}|${leg.path}|${leg.valuation.currencyCode}${guard}`;
      const row = credits.get(target) ?? {
        leg,
        currencyCode: leg.valuation.currencyCode,
        amount: 0,
        anchor: 0,
        inc: {},
      };
      row.amount += leg.amount;
      row.anchor += leg.amount / leg.valuation.localPerAnchor;
      for (const [incPath, incAmount] of Object.entries(leg.inc ?? {})) {
        row.inc[incPath] = (row.inc[incPath] ?? 0) + incAmount;
      }
      credits.set(target, row);
    }
    for (const holder of claim.holders) {
      if (holder.kind !== "publicFloat") continue;
      couponsIn.set(
        claim.currencyCode,
        (couponsIn.get(claim.currencyCode) ?? 0) + holder.amountLocal
      );
    }
  }
  let creditAnchor = 0;
  const creditLegs: TransitionLeg[] = [...credits.values()].map((row) => {
    creditAnchor += row.anchor;
    const hasInc = Object.keys(row.inc).length > 0;
    return {
      ...row.leg,
      amount: row.amount,
      ...(hasInc ? { inc: row.inc } : {}),
      valuation: { currencyCode: row.currencyCode, localPerAnchor: row.amount / row.anchor },
    };
  });
  return {
    key: couponBatchKey(budgetId, turn),
    kind: "sovereign_coupon_funded_batch_payout",
    turn,
    currency: currencyCode,
    legs: [
      {
        kind: "debit",
        amount,
        valuation: { currencyCode, localPerAnchor: amount / creditAnchor },
        collection: resetTarget ? resetTarget.collection : "federalBudget",
        filter: resetTarget
          ? { ...resetTarget.filter, cash: { $gte: amount } }
          : { _id: budgetId, treasuryCashLocal: { $gte: amount } },
        path: resetTarget ? resetTarget.path : "treasuryCashLocal",
        note: "Pay sovereign coupon claims from funded Treasury cash",
      },
      ...creditLegs,
    ],
    projections: [
      ...(witnessContext
        ? [fundedCouponPayeeWitness(couponBatchKey(budgetId, turn), turn, claims, witnessContext)]
        : []),
      couponCashWitness(
        couponBatchKey(budgetId, turn),
        claims[0].countryId,
        currencyCode,
        amount,
        witnessRate,
        turn
      ),
      ...[...couponsIn].map(([pool, inc]) => ({
        collection: "bondMarketPools",
        filter: { _id: pool },
        update: { $inc: { "lifetime.couponsIn": inc } },
        note: "Record funded public-float coupon receipts",
      })),
    ],
    event: {
      kind: "monetary.executed",
      command: "turn.sovereignCoupon.fundedBatchPayout",
      subjectType: "country",
      subjectId: claims[0].countryId,
      amount,
      meta: { claimIds: claims.map((claim) => claim.id).join(","), claims: claims.length },
    },
  };
}

export async function loadCouponTargetReadiness(
  db: Db,
  claims: FundedSovereignCouponClaim[],
  knownPoolCurrencies?: readonly string[]
): Promise<Set<string>> {
  // The pool upsert is a side effect that must not depend on which claims the
  // cash bound let this pass load, so a caller that pre-filtered passes the
  // currency set read from every open claim.
  const poolCurrencies = new Set<string>([
    ...(knownPoolCurrencies ?? []),
    ...claims.flatMap((claim) =>
      claim.holders.some((holder) => holder.kind === "publicFloat") ? [claim.currencyCode] : []
    ),
  ]);
  if (poolCurrencies.size > 0) {
    try {
      await bondMarketPoolsCollection<{ _id: string }>(db).bulkWrite(
        [...poolCurrencies].map((currencyCode) => ({
          updateOne: {
            filter: { _id: currencyCode },
            update: { $setOnInsert: { targetCashLocal: 0, createdAt: new Date() } },
            upsert: true,
          },
        })),
        { ordered: false }
      );
    } catch (error) {
      // Two Treasuries creating the same missing pool at once is the only way
      // this can race, and the loser's document is already the one it wanted.
      if (!isDuplicateKeyError(error)) throw error;
    }
  }
  const collections = new Map<string, Set<string>>();
  for (const claim of claims) {
    for (const holder of claim.holders) {
      if (!holder.id) continue;
      const collection = targetCollection(holder.kind);
      if (!collection) continue;
      const ids = collections.get(collection) ?? new Set<string>();
      ids.add(holder.id);
      collections.set(collection, ids);
    }
  }
  const toObjectIds = (name: string) =>
    [...(collections.get(name) ?? [])].map((id) => new ObjectId(id));
  const [characters, imperialCharacters, corporations, indexFunds, npps] = await Promise.all([
    collections.has("characters")
      ? charactersCollection<{ _id: ObjectId }>(db)
          .find({ _id: { $in: toObjectIds("characters") } }, { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
    collections.has("imperialCharacters")
      ? imperialCharactersCollection<{ _id: ObjectId }>(db)
          .find({ _id: { $in: toObjectIds("imperialCharacters") } }, { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
    collections.has("corporations")
      ? corporationsCollection<Corporation>(db)
          .find(
            { _id: { $in: toObjectIds("corporations") } },
            {
              projection: {
                _id: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                "bankCharter.status": 1,
                "bankCharter.currency": 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    collections.has("indexFunds")
      ? indexFundsCollection<{ _id: ObjectId }>(db)
          .find({ _id: { $in: toObjectIds("indexFunds") } }, { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
    collections.has("npps")
      ? nppsCollection<{ _id: ObjectId }>(db)
          .find({ _id: { $in: toObjectIds("npps") } }, { projection: { _id: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const foundIds = new Map<string, Set<string>>([
    ["characters", new Set(characters.map((row) => row._id.toHexString()))],
    ["imperialCharacters", new Set(imperialCharacters.map((row) => row._id.toHexString()))],
    ["corporations", new Set(corporations.map((row) => row._id.toHexString()))],
    ["indexFunds", new Set(indexFunds.map((row) => row._id.toHexString()))],
    ["npps", new Set(npps.map((row) => row._id.toHexString()))],
  ]);
  const corporationsById = new Map<string, Corporation>(
    corporations.map((corp) => [corp._id.toHexString(), corp])
  );
  const ready = new Set<string>();
  for (const claim of claims) {
    const hasAllTargets = claim.holders.every((holder) => {
      if (holder.kind === "publicFloat") return poolCurrencies.has(claim.currencyCode);
      if (!holder.id) return false;
      const collection = targetCollection(holder.kind);
      if (!collection || !foundIds.get(collection)?.has(holder.id)) return false;
      if (holder.kind === "character" || holder.kind === "imperial") {
        return Boolean(holder.personalBalancePath);
      }
      if (holder.kind !== "corporation") return true;
      const corp = corporationsById.get(holder.id);
      if (!corp) return false;
      if (holder.bankPropBook === true) {
        return (
          corp.bankCharter?.status === "active" &&
          corp.bankCharter?.currency === holder.payeeCurrencyCode
        );
      }
      return (
        resolveCorpLiquidCurrencyCode(corp) === holder.payeeCurrencyCode &&
        (holder.payeeCurrencyFieldPresent
          ? corp.liquidCurrencyCode === holder.payeeCurrencyFieldValue
          : corp.liquidCurrencyCode === undefined) &&
        (!holder.payeeCurrencyUsesCountryFallback ||
          String(corp.countryId ?? "") === holder.payeeCountryId)
      );
    });
    if (hasAllTargets) ready.add(claim.id);
  }
  return ready;
}

export function targetCollection(
  kind: FundedSovereignCouponClaim["holders"][number]["kind"]
): string | null {
  if (kind === "character") return "characters";
  if (kind === "imperial") return "imperialCharacters";
  if (kind === "corporation") return "corporations";
  if (kind === "fund") return "indexFunds";
  if (kind === "npp") return "npps";
  return null;
}

export type CouponWaveBudget = {
  budgetId: string;
  claims: FundedSovereignCouponClaim[];
  anchorRate: number;
  singles?: BankingTransition[];
  resetTarget?: ResetTreasuryCashTarget;
};

export function planSovereignCouponWaveBudget(
  budgetId: string,
  prepared: import("./fundedSovereignCoupons").PreparedSovereignCouponSettlement,
  cash: number,
  anchorRate: number,
  turn: number,
  fiscalScale?: number,
  witness?: CouponCashWitnessContext,
  resetTarget?: ResetTreasuryCashTarget
): (CouponWaveBudget & { poolCreditLocal: number }) | undefined {
  if (prepared.skipped || prepared.batches.length || prepared.priorMoves.length || !(cash > 0))
    return;
  if (prepared.claimProgressById && prepared.claimProgressById.size > 0) return;
  const byId = new Map(prepared.claims.map((claim) => [claim.id, claim]));
  for (const { record, saved } of prepared.fresh)
    if (saved?.settledTurn === undefined) {
      if ((saved?.paidLocal ?? 0) > 0) return;
      byId.set(record._id, saved?.claim ?? record.claim);
    }
  const claims = sovereignCouponSettlementOrder(
    [...byId.values()].sort((a, b) => a.dueTurn - b.dueTurn)
  );
  const payable =
    fiscalScale === undefined
      ? claims
      : claims.map((claim) => claimAtFiscalScale(claim, fiscalScale));
  const grouped: FundedSovereignCouponClaim[] = [];
  const singles: BankingTransition[] = [];
  let poolCredit = 0;
  let available = cash;
  let blockedOnPlayerArrears = false;
  for (const claim of payable) {
    if (!prepared.readyClaimIds.has(claim.id)) continue;
    const isPlayer = sovereignCouponHasPlayerHolder(claim);
    if (!isPlayer && blockedOnPlayerArrears) break;
    if (claim.amountLocal > available) {
      if (isPlayer) {
        if (
          available > 0 &&
          planSovereignCouponInstallment({
            claim,
            alreadyPaidLocal: 0,
            availableCashLocal: available,
            allowPartial: true,
          })
        ) {
          // Hand off to the per-budget lane so full claims and the partial
          // paydown settle in order without widening the wave transaction.
          return;
        }
        blockedOnPlayerArrears = true;
      }
      continue;
    }
    if (grouped.length && claim.currencyCode !== grouped[0]!.currencyCode) return;
    if (grouped.length >= 2000) continue;
    try {
      const single = payoutTransition(
        claim,
        budgetId,
        Math.max(turn, claim.dueTurn),
        undefined,
        undefined,
        resetTarget
      );
      if (checkBalancedTransfer(single.legs).length) return;
      for (const leg of single.legs) {
        if (leg.kind === "credit" && leg.collection === "bondMarketPools") poolCredit += leg.amount;
      }
      singles.push(single);
    } catch {
      return;
    }
    grouped.push(claim);
    available -= claim.amountLocal;
  }
  if (!grouped.length) return;
  const opening = witness?.bondPoolBalances.get(grouped[0]!.currencyCode);
  if (
    poolCredit > 0 &&
    (opening?.cashRemainderLocal || (opening?.cashLocal ?? 0) + poolCredit >= 2 ** 45)
  )
    return;
  return {
    budgetId,
    claims: grouped,
    anchorRate,
    singles,
    poolCreditLocal: poolCredit,
    ...(resetTarget ? { resetTarget } : {}),
  };
}

export async function settleSovereignCouponWave(
  db: Db,
  turn: number,
  budgets: CouponWaveBudget[],
  witness: CouponCashWitnessContext
): Promise<boolean> {
  if (!budgets.length || boundSession(db) || typeof db.client?.startSession !== "function")
    return false;
  const members = budgets.map(({ budgetId, claims, anchorRate, singles, resetTarget }) =>
    batchPayoutTransition(claims, budgetId, turn, anchorRate, witness, singles, resetTarget)
  );
  if (members.some(({ legs }) => checkBalancedTransfer(legs).length > 0)) return false;
  const sources: AnyBulkWriteOperation<FederalBudget>[] = [];
  const resetSources: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
  const targets = new Map<
    string,
    {
      collection: string;
      id: ObjectId | string;
      guards: Record<string, unknown>[];
      inc: Record<string, number>;
      cashPaths: Set<string>;
    }
  >();
  const entries: Array<Record<string, unknown>> = [];
  for (const member of members) {
    const [debit, ...credits] = member.legs;
    const debitPath = debit!.path!;
    const op = {
      updateOne: {
        filter: {
          ...debit!.filter,
          ...representedCashDelta(debitPath, -debit!.amount),
          pendingMoneyMoveReceipt: { $exists: false },
        },
        update: {
          $inc: { [debitPath]: -debit!.amount, moneyMoveRevision: 1 },
          $set: { updatedAt: new Date() },
        },
      },
    };
    if (debit!.collection === "resetNationalTreasuries") {
      resetSources.push(op as AnyBulkWriteOperation<ResetNationalTreasurySnapshot>);
    } else {
      sources.push(op as AnyBulkWriteOperation<FederalBudget>);
    }
    for (const credit of credits) {
      const id = credit.filter?._id;
      if ((!id || typeof id !== "string") && !(id instanceof ObjectId)) return false;
      const key = `${credit.collection}:${String(id)}`;
      const target = targets.get(key) ?? {
        collection: credit.collection!,
        id,
        guards: [],
        inc: {},
        cashPaths: new Set<string>(),
      };
      const path = credit.path!;
      target.inc[path] = (target.inc[path] ?? 0) + credit.amount;
      for (const [incPath, incAmount] of Object.entries(credit.inc ?? {})) {
        target.inc[incPath] = (target.inc[incPath] ?? 0) + incAmount;
      }
      target.cashPaths.add(path);
      target.guards.push(credit.filter!);
      targets.set(key, target);
    }
    for (const projection of member.projections) {
      if (projection.collection === "ledgerEntries" && projection.insert) {
        entries.push(projection.insert);
      } else if (projection.collection === "bondMarketPools") {
        const target = targets.get(`bondMarketPools:${String(projection.filter?._id)}`);
        if (!target) return false;
        const path = "lifetime.couponsIn";
        const amount = (projection.update?.$inc as Record<string, number>)[path]!;
        target.inc[path] = (target.inc[path] ?? 0) + amount;
      }
    }
  }
  type Payee = Document & { _id: ObjectId | string };
  const ops = new Map<string, AnyBulkWriteOperation<Payee>[]>();
  for (const { collection, id, guards, cashPaths, inc } of targets.values()) {
    if (collection === "bondMarketPools") {
      const opening = witness.bondPoolBalances.get(String(id));
      // Large pools may need two cash fields to preserve a sub-cent coupon.
      if (opening?.cashRemainderLocal || (opening?.cashLocal ?? 0) + inc.cashLocal! >= 2 ** 45)
        return false;
      guards.push({
        cashRemainderLocal: { $in: [null, 0] },
        cashLocal: { $lt: 2 ** 45 - inc.cashLocal! },
      });
    }
    for (const path of cashPaths) guards.push(representedCashDelta(path, inc[path]!));
    guards.push({
      pendingMoneyMoveReceipt: { $exists: false },
      pendingSettlementProjection: { $exists: false },
    });
    const rows = ops.get(collection) ?? [];
    rows.push({
      updateOne: {
        filter: { _id: id, $and: guards },
        update: { $inc: { ...inc, moneyMoveRevision: 1 }, $set: { updatedAt: new Date() } },
      },
    });
    ops.set(collection, rows);
  }
  try {
    await withSessionDb(db, async (tx) => {
      await requireFreshBankStageKeys(
        tx,
        members.map(({ key }) => key)
      );
      const claimIds = budgets.flatMap(({ claims }) => claims.map(({ id }) => id));
      const closed = await sovereignCouponClaimStore(tx).updateMany(
        { _id: { $in: claimIds }, ...OPEN_CLAIM },
        { $set: { settledTurn: turn } }
      );
      if (closed.matchedCount !== claimIds.length) throw new BankStageBatchGuardMiss();
      if (sources.length) {
        const debited = await federalBudgetCollection(tx).bulkWrite(sources);
        if (debited.matchedCount !== sources.length) throw new BankStageBatchGuardMiss();
      }
      if (resetSources.length) {
        const debited =
          await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(tx).bulkWrite(
            resetSources
          );
        if (debited.matchedCount !== resetSources.length) throw new BankStageBatchGuardMiss();
      }
      const credit = async (
        rows: AnyBulkWriteOperation<Payee>[] | undefined,
        write: (ops: AnyBulkWriteOperation<Payee>[]) => Promise<{ matchedCount: number }>
      ) => {
        if (rows?.length && (await write(rows)).matchedCount !== rows.length)
          throw new BankStageBatchGuardMiss();
      };
      await credit(ops.get("characters"), (rows) =>
        charactersCollection<Payee>(tx).bulkWrite(rows)
      );
      await credit(ops.get("imperialCharacters"), (rows) =>
        imperialCharactersCollection<Payee>(tx).bulkWrite(rows)
      );
      await credit(ops.get("corporations"), (rows) =>
        corporationsCollection<Payee>(tx).bulkWrite(rows)
      );
      await credit(ops.get("indexFunds"), (rows) =>
        indexFundsCollection<Payee>(tx).bulkWrite(rows)
      );
      await credit(ops.get("npps"), (rows) => nppsCollection<Payee>(tx).bulkWrite(rows));
      await credit(ops.get("bondMarketPools"), (rows) =>
        bondMarketPoolsCollection<Payee>(tx).bulkWrite(rows)
      );
      if (entries.length)
        await ledgerEntriesCollection<Record<string, unknown>>(tx).insertMany(entries);
      await insertBankStageAliases(
        tx,
        `sovereign-coupon-wave:${turn}:${budgets[0]!.budgetId}`,
        members
      );
    });
  } catch (error) {
    if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return false;
    throw error;
  }
  return true;
}
