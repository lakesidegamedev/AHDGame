/**
 * Product advertising clearing pool.
 *
 * A funded advertising order used to settle as one journal transition with a
 * credit leg for every advertising seller in the world, so a turn wrote
 * orders x sellers guarded cash legs. Settlement now runs in two stages:
 *
 * 1. Each order debits its buyer exactly as before and credits one clearing
 *    pool account in the buyer's currency. The same transition inserts the
 *    order's frozen per-seller payables, keyed by the order's settlement key,
 *    and publishes the buyer's receipt. The payable carries only totals: the
 *    order's per-seller table (one allocation per advertising seller) is
 *    written once to `productAdvertisingAllocations` under the same key, so a
 *    journal record stays small enough that the receipt projection reading it
 *    back does not pay for the table again.
 * 2. Once per call, every owed payable is netted by seller, currency, frozen
 *    rate and denomination witness and paid in ONE transition: one debit per
 *    pool document and one credit per seller group. Its projection inserts
 *    one clearance receipt per payable, which is the only authority that a
 *    payable was paid. Sellers that cannot receive cash right now are
 *    deferred: their allocations become a residual payable and their money
 *    stays in the pool for a later clearing.
 *
 * Every seller still receives the exact frozen amount of every order. Nothing
 * is re-priced: each payable carries its order's buyer and seller valuations,
 * and the anchor-balanced check in the journal covers the whole batch.
 */
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BankingTransition, TransitionLeg } from "@/lib/banking/rules/boundary";
import { oid } from "@/lib/banking/rules/boundary";
import { netTolerance } from "@/lib/banking/rules/invariants";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import { productAdvertisingCashWitness } from "./productAdvertisingLedger";
import { loadExchangeRatesMap } from "@/lib/lineOfCredit/netWorth";
import {
  productAdvertisingDenominationWitness,
  type ProductAdvertisingDenominationWitness,
} from "@/lib/products/rules/productAdvertising";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { productAdvertisingPayablesCollection } from "@/lib/db/repositories/productAdvertisingPayables";
import { productAdvertisingClearingCollection } from "@/lib/db/repositories/productAdvertisingClearing";
import { productAdvertisingClearancesCollection } from "@/lib/db/repositories/productAdvertisingClearances";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { productAdvertisingAllocationsCollection } from "@/lib/db/repositories/productAdvertisingAllocations";

export type ProductAdvertisingFamily = "media" | "manufacturing";

export const ADVERTISING_FAMILY = {
  media: {
    journalPrefix: "media-product-advertising",
    kind: "media.product.advertising",
    command: "turn.mediaProductAdvertising",
    obligationsField: "mediaProductAdvertisingObligationsV1",
    receiptField: "mediaProductAdvertisingReceiptV1",
  },
  manufacturing: {
    journalPrefix: "manufacturing-product-advertising",
    kind: "manufacturing.product.advertising",
    command: "turn.manufacturingProductAdvertising",
    obligationsField: "manufacturingProductAdvertisingObligationsV2",
    receiptField: "manufacturingProductAdvertisingReceiptV2",
  },
} as const satisfies Record<
  ProductAdvertisingFamily,
  {
    journalPrefix: string;
    kind: string;
    command: string;
    obligationsField: string;
    receiptField: string;
  }
>;

/** Pool accounts: one document per (family, buyer currency). */
export const PRODUCT_ADVERTISING_CLEARING_COLLECTION = "productAdvertisingClearing";
/** Owed per-order seller payables, inserted by stage 1 and removed once cleared. */
export const PRODUCT_ADVERTISING_PAYABLES_COLLECTION = "productAdvertisingPayables";
/**
 * One document per stage-1 order holding its frozen per-seller table.
 *
 * The table is large (one allocation per advertising seller in the world) and
 * is read once per clearing, by the batch that pays it. Keeping it out of the
 * journal record is what lets the record stay small: the settle loop re-reads
 * that record for every projection it applies.
 */
export const PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION = "productAdvertisingAllocations";
/** Append-only clearance receipts, inserted by the stage 2 projection. */
const PRODUCT_ADVERTISING_CLEARANCES_COLLECTION = "productAdvertisingClearances";
/** Native cash balance field on a pool document. */
export const CLEARING_POOL_BALANCE_PATH = "cashLocal";

export interface ProductAdvertisingClearingPool {
  _id: string;
  family: ProductAdvertisingFamily;
  currencyCode: CurrencyCode;
  cashLocal: number;
}

export interface ProductAdvertisingPayableAllocation {
  corporationId: string;
  amountLocal: number;
  currencyCode: string;
  localPerAnchor: number;
  denomination: ProductAdvertisingDenominationWitness;
}

export interface ProductAdvertisingPayable {
  /** The stage 1 settlement key of the order. */
  _id: string;
  clearingVersion: 1;
  family: ProductAdvertisingFamily;
  turn: number;
  buyerCorporationId: string;
  projectId: string;
  poolId: string;
  poolCurrencyCode: string;
  poolLocalPerAnchor: number;
  poolAmountLocal: number;
  /**
   * Absent on a stage-1 order, whose table is stored once under the same `_id`
   * in {@link PRODUCT_ADVERTISING_ALLOCATIONS_COLLECTION}. A residual payable
   * (sellers a clearing deferred) carries its own deferred table, because no
   * stage-1 move quoted it.
   */
  sellerAllocations?: ProductAdvertisingPayableAllocation[];
}

/** The per-seller table of one stage-1 order, keyed by the move that funds it. */
export interface ProductAdvertisingAllocationTable {
  /** The stage-1 settlement key of the order, which is also its payable `_id`. */
  _id: string;
  family: ProductAdvertisingFamily;
  turn: number;
  sellerAllocations: ProductAdvertisingPayableAllocation[];
}

/** A payable whose per-seller table is resolved and ready to be priced. */
export type ProductAdvertisingOwedPayable = ProductAdvertisingPayable & {
  sellerAllocations: ProductAdvertisingPayableAllocation[];
};

/**
 * Store each order's frozen per-seller table once, under the key of the move
 * that inserts its payable. Written before the move claims its key, so a
 * payable that exists always has its table, and a replay of the same order
 * rewrites an identical document.
 */
export async function recordProductAdvertisingAllocations(
  db: Db,
  family: ProductAdvertisingFamily,
  turn: number,
  entries: readonly {
    payableId: string;
    sellerAllocations: ProductAdvertisingPayableAllocation[];
  }[]
): Promise<void> {
  if (entries.length === 0) return;
  await productAdvertisingAllocationsCollection<ProductAdvertisingAllocationTable>(db).bulkWrite(
    entries.map((entry) => ({
      updateOne: {
        filter: { _id: entry.payableId },
        update: {
          $set: {
            family,
            turn,
            sellerAllocations: entry.sellerAllocations,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false }
  );
}

/** Drop tables of orders whose payable will never exist. */
export async function dropProductAdvertisingAllocations(
  db: Db,
  payableIds: readonly string[]
): Promise<void> {
  if (payableIds.length === 0) return;
  await productAdvertisingAllocationsCollection<ProductAdvertisingAllocationTable>(db).deleteMany({
    _id: { $in: [...payableIds] },
  });
}

/** Load the tables of payables that do not carry their own, in one read. */
export async function resolveProductAdvertisingPayables(
  db: Db,
  payables: readonly ProductAdvertisingPayable[]
): Promise<ProductAdvertisingOwedPayable[]> {
  const unresolved = payables.filter((payable) => !payable.sellerAllocations);
  const tables =
    unresolved.length === 0
      ? []
      : ((await productAdvertisingAllocationsCollection<ProductAdvertisingAllocationTable>(db)
          .find(
            { _id: { $in: unresolved.map((payable) => payable._id) } },
            { projection: { _id: 1, sellerAllocations: 1 } }
          )
          .toArray()) as ProductAdvertisingAllocationTable[]);
  const byId = new Map(tables.map((table) => [table._id, table.sellerAllocations]));
  return payables.map((payable) => {
    if (payable.sellerAllocations) return payable as ProductAdvertisingOwedPayable;
    const table = byId.get(payable._id);
    if (!table)
      throw new Error(
        `Advertising payable ${payable._id} has no frozen seller table; reconciliation is required`
      );
    return { ...payable, sellerAllocations: table };
  });
}

export function clearingPoolId(family: ProductAdvertisingFamily, currencyCode: string): string {
  return `${family}:${currencyCode}`;
}

function clearingTransitionKind(family: ProductAdvertisingFamily): string {
  return `${ADVERTISING_FAMILY[family].kind}.clearing`;
}

/** Raw-field guard that refuses cash when the account's denomination moved since the quote. */
export function denominationConditions(
  witness: ProductAdvertisingDenominationWitness | undefined
): Record<string, unknown>[] {
  const frozen = witness ?? productAdvertisingDenominationWitness({});
  const check = (
    field: "liquidCurrencyCode" | "countryId",
    present: boolean,
    value: string | null
  ) => {
    if (!present) return [{ [field]: { $exists: false } }];
    if (value === null) return [{ [field]: null }, { [field]: { $exists: true } }];
    return [{ [field]: value }];
  };
  return [
    ...check("liquidCurrencyCode", frozen.liquidCurrencyCodePresent, frozen.liquidCurrencyCode),
    ...check("countryId", frozen.countryIdPresent, frozen.countryId),
  ];
}

/** Create the pool account before any leg targets it. Idempotent. */
export async function ensureClearingPool(
  db: Db,
  family: ProductAdvertisingFamily,
  currencyCode: string
): Promise<string> {
  const _id = clearingPoolId(family, currencyCode);
  await productAdvertisingClearingCollection<ProductAdvertisingClearingPool>(db).updateOne(
    { _id },
    {
      $setOnInsert: {
        family,
        currencyCode: currencyCode as CurrencyCode,
        [CLEARING_POOL_BALANCE_PATH]: 0,
      },
    },
    { upsert: true }
  );
  return _id;
}

function denominationKey(witness: ProductAdvertisingDenominationWitness): string {
  return JSON.stringify([
    witness.liquidCurrencyCodePresent,
    witness.liquidCurrencyCode,
    witness.countryIdPresent,
    witness.countryId,
  ]);
}

/** Deterministic stage 2 key: the same owed set in the same turn is the same transition. */
function clearingSettlementKey(
  family: ProductAdvertisingFamily,
  turn: number,
  payableIds: readonly string[]
): string {
  const digest = createHash("sha256")
    .update([...payableIds].sort().join("\n"))
    .digest("hex")
    .slice(0, 32);
  return `${ADVERTISING_FAMILY[family].journalPrefix}-clearing:${turn}:${digest}`;
}

/**
 * Build the stage 2 transition for a set of owed payables.
 *
 * `poolBalances` lets a debit absorb floating point dust: the pool received
 * each order's amount as a separate `$inc`, so its balance can sit one ulp
 * below the batch sum. A shortfall within a quarter of the journal's own
 * balance tolerance is taken off that pool's debit; anything larger is left
 * for the debit guard to refuse.
 */
export function productAdvertisingClearingTransition(
  family: ProductAdvertisingFamily,
  turn: number,
  payables: readonly ProductAdvertisingOwedPayable[],
  poolBalances: ReadonlyMap<string, number> = new Map(),
  canPay: (allocation: ProductAdvertisingPayableAllocation) => boolean = () => true,
  witnessRates: Readonly<Partial<Record<CurrencyCode, number>>> = {}
): BankingTransition | null {
  const definition = ADVERTISING_FAMILY[family];
  // A seller that cannot receive cash right now (its denomination moved since
  // the quote, or it no longer exists) is deferred, not refused: its frozen
  // allocations move to a residual payable and their money stays in the pool.
  const plans = [...payables]
    .sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))
    .flatMap((payable) => {
      const paid = payable.sellerAllocations.filter((allocation) => canPay(allocation));
      if (paid.length === 0) return [];
      const deferred = payable.sellerAllocations.filter((allocation) => !canPay(allocation));
      const deferredPool =
        deferred.reduce((sum, seller) => sum + seller.amountLocal / seller.localPerAnchor, 0) *
        payable.poolLocalPerAnchor;
      const residual: ProductAdvertisingOwedPayable | null =
        deferred.length > 0
          ? {
              ...payable,
              _id: `${payable._id}~${turn}`,
              poolAmountLocal: deferredPool,
              sellerAllocations: deferred,
            }
          : null;
      return [
        {
          payable,
          paid,
          residual,
          poolAmountLocal: residual
            ? payable.poolAmountLocal - deferredPool
            : payable.poolAmountLocal,
        },
      ];
    });
  if (plans.length === 0) return null;
  const sorted = plans.map((plan) => plan.payable);
  const residuals = plans.flatMap((plan) => (plan.residual ? [plan.residual] : []));
  const key = clearingSettlementKey(
    family,
    turn,
    sorted.map((payable) => payable._id)
  );
  // One debit per pool document. Two debits on one balance would subtract
  // floating point amounts in sequence, and the second guard can miss by one
  // ulp. The leg's valuation is the pool's frozen anchor total over its local
  // total, so every order's own frozen buyer rate is carried through exactly.
  const debits = new Map<
    string,
    { poolId: string; currencyCode: string; amount: number; anchor: number }
  >();
  const credits = new Map<
    string,
    {
      corporationId: string;
      currencyCode: string;
      localPerAnchor: number;
      denomination: ProductAdvertisingDenominationWitness;
      amount: number;
    }
  >();
  for (const { payable, paid, poolAmountLocal } of plans) {
    const debit = debits.get(payable.poolId) ?? {
      poolId: payable.poolId,
      currencyCode: payable.poolCurrencyCode,
      amount: 0,
      anchor: 0,
    };
    debit.amount += poolAmountLocal;
    debit.anchor += poolAmountLocal / payable.poolLocalPerAnchor;
    debits.set(payable.poolId, debit);
    for (const seller of paid) {
      const creditKey = [
        seller.corporationId,
        seller.currencyCode,
        seller.localPerAnchor,
        denominationKey(seller.denomination),
      ].join("|");
      const credit = credits.get(creditKey) ?? {
        corporationId: seller.corporationId,
        currencyCode: seller.currencyCode,
        localPerAnchor: seller.localPerAnchor,
        denomination: seller.denomination,
        amount: 0,
      };
      credit.amount += seller.amountLocal;
      credits.set(creditKey, credit);
    }
  }
  const byKey = <T>(map: Map<string, T>) =>
    [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, value]) => value);
  const debitGroups = byKey(debits);
  const creditGroups = byKey(credits);

  const creditLegs: TransitionLeg[] = creditGroups.map((credit, index) => ({
    kind: "credit",
    amount: credit.amount,
    valuation: { currencyCode: credit.currencyCode, localPerAnchor: credit.localPerAnchor },
    collection: "corporations",
    filter: {
      _id: oid(credit.corporationId),
      $and: denominationConditions(credit.denomination),
    },
    path: "liquidCapital",
    note: `Clear title advertising payable ${index + 1}`,
  }));
  const debitLeg = (debit: (typeof debitGroups)[number]): TransitionLeg => ({
    kind: "debit",
    amount: debit.amount,
    valuation: { currencyCode: debit.currencyCode, localPerAnchor: debit.amount / debit.anchor },
    collection: PRODUCT_ADVERTISING_CLEARING_COLLECTION,
    filter: { _id: debit.poolId },
    path: CLEARING_POOL_BALANCE_PATH,
    note: "Pay owed title advertising from the clearing pool",
  });

  const tolerance = netTolerance([...debitGroups.map(debitLeg), ...creditLegs]);
  for (const debit of debitGroups) {
    const balance = poolBalances.get(debit.poolId);
    if (balance === undefined || !Number.isFinite(balance)) continue;
    const shortfall = debit.amount - balance;
    const rate = debit.amount / debit.anchor;
    if (shortfall > 0 && shortfall <= (rate * tolerance) / 4 && debit.amount > shortfall) {
      // Dust only: the leg keeps its anchor value (and so its balance check)
      // within the journal tolerance while its local amount matches the pool.
      debit.amount = balance;
      debit.anchor = balance / rate;
    }
  }

  const amountAnchor = debitGroups.reduce((sum, debit) => sum + debit.anchor, 0);
  return {
    key,
    kind: clearingTransitionKind(family),
    turn,
    currency: [...new Set(debitGroups.map((debit) => debit.currencyCode))].sort().join(","),
    // A seller whose denomination moved since the quote refuses its credit.
    // The pool keeps that money and recovery retries only the refused credit.
    retryCreditLegOnGuardFailure: true,
    legs: [...debitGroups.map(debitLeg), ...creditLegs],
    projections: [
      productAdvertisingCashWitness(key, turn, creditLegs, witnessRates),
      ...(residuals.length > 0
        ? [
            {
              collection: PRODUCT_ADVERTISING_PAYABLES_COLLECTION,
              inserts: residuals.map((payable) => ({ ...payable })),
              note: "Keep deferred title advertising allocations owed",
            },
          ]
        : []),
      {
        collection: PRODUCT_ADVERTISING_CLEARANCES_COLLECTION,
        inserts: sorted.map((payable) => ({
          _id: payable._id,
          clearingKey: key,
          family,
          turn,
        })),
        note: "Record every title advertising payable this clearing paid",
      },
    ],
    event: {
      kind: "monetary.executed",
      command: `${definition.command}.clearing`,
      subjectType: "productAdvertisingClearing",
      subjectId: key,
      amount: amountAnchor,
      meta: {
        payables: sorted.length,
        sellerGroups: creditGroups.length,
        deferredPayables: residuals.length,
      },
    },
  };
}

interface ClearingJournalRecord {
  _id: string;
  status?: string;
  legs?: Array<{
    kind: string;
    applied?: boolean;
    collection?: string;
    filter?: { _id?: unknown };
  }>;
  projections?: Array<{ projection?: { inserts?: Array<{ _id?: unknown }> } }>;
}

function objectIdHex(raw: unknown): string | null {
  if (raw instanceof ObjectId) return raw.toHexString();
  if (raw && typeof raw === "object" && "$oid" in raw) {
    const oidValue = (raw as { $oid?: unknown }).$oid;
    return typeof oidValue === "string" ? oidValue : null;
  }
  return typeof raw === "string" ? raw : null;
}

function paidSellerIds(record: ClearingJournalRecord | null): ObjectId[] {
  const ids = new Map<string, ObjectId>();
  for (const leg of record?.legs ?? []) {
    if (leg.kind !== "credit" || !leg.applied || leg.collection !== "corporations") continue;
    const hex = objectIdHex(leg.filter?._id);
    if (hex && ObjectId.isValid(hex)) ids.set(hex, new ObjectId(hex));
  }
  return [...ids.values()];
}

/** Matches the raw-field guard `denominationConditions` builds, evaluated on a read row. */
function denominationMatches(
  row: { liquidCurrencyCode?: unknown; countryId?: unknown },
  witness: ProductAdvertisingDenominationWitness
): boolean {
  const check = (value: unknown, present: boolean, frozen: string | null) => {
    if (!present) return value === undefined;
    if (frozen === null) return value === null;
    return value === frozen;
  };
  return (
    check(row.liquidCurrencyCode, witness.liquidCurrencyCodePresent, witness.liquidCurrencyCode) &&
    check(row.countryId, witness.countryIdPresent, witness.countryId)
  );
}

interface SellerAccountSnapshot {
  _id: ObjectId;
  liquidCapital?: unknown;
  liquidCurrencyCode?: unknown;
  countryId?: unknown;
}

const MAX_PAYABLES_PER_CLEARING_BATCH = 500;
const MAX_CREDIT_GROUPS_PER_CLEARING_BATCH = 3_500;

function creditGroupKey(allocation: ProductAdvertisingPayableAllocation): string {
  return [
    allocation.corporationId,
    allocation.currencyCode,
    allocation.localPerAnchor,
    denominationKey(allocation.denomination),
  ].join("|");
}

/**
 * Bound each clearing transition well below MongoDB's 16 MB BSON document limit.
 * Batching by distinct credit groups preserves single-batch netting on normal
 * turns while splitting multi-turn backlogs whose FX rates differ across turns.
 */
export function partitionClearingPayables(
  payables: readonly ProductAdvertisingOwedPayable[],
  maxPayables = MAX_PAYABLES_PER_CLEARING_BATCH,
  maxCreditGroups = MAX_CREDIT_GROUPS_PER_CLEARING_BATCH
): ProductAdvertisingOwedPayable[][] {
  const sorted = [...payables].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
  const batches: ProductAdvertisingOwedPayable[][] = [];
  let current: ProductAdvertisingOwedPayable[] = [];
  let groupKeys = new Set<string>();

  for (const payable of sorted) {
    const keys = payable.sellerAllocations.map(creditGroupKey);
    let added = 0;
    for (const key of keys) {
      if (!groupKeys.has(key)) added++;
    }
    if (
      current.length > 0 &&
      (current.length >= maxPayables || groupKeys.size + added > maxCreditGroups)
    ) {
      batches.push(current);
      current = [];
      groupKeys = new Set(keys);
    } else {
      for (const key of keys) groupKeys.add(key);
    }
    current.push(payable);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function sellerBalanceValue(row: SellerAccountSnapshot): number {
  if (row.liquidCapital == null) return 0;
  return typeof row.liquidCapital === "number" ? row.liquidCapital : NaN;
}

function allocationPrecisionKey(
  corporationId: string,
  currencyCode: string,
  localPerAnchor: number
): string {
  return `${corporationId}|${currencyCode}|${localPerAnchor}`;
}

async function loadClearingStateForBatch(
  db: Db,
  payables: readonly ProductAdvertisingOwedPayable[]
): Promise<{
  poolBalances: Map<string, number>;
  sellersById: Map<string, SellerAccountSnapshot>;
}> {
  const poolIds = [...new Set(payables.map((payable) => payable.poolId))];
  const sellerIds = [
    ...new Set(
      payables.flatMap((payable) =>
        payable.sellerAllocations.map((allocation) => allocation.corporationId)
      )
    ),
  ].filter((id) => ObjectId.isValid(id));

  const [pools, sellers] = await Promise.all([
    productAdvertisingClearingCollection<ProductAdvertisingClearingPool>(db)
      .find({ _id: { $in: poolIds } }, { projection: { _id: 1, [CLEARING_POOL_BALANCE_PATH]: 1 } })
      .toArray(),
    sellerIds.length === 0
      ? Promise.resolve([])
      : corporationsCollection<SellerAccountSnapshot>(db)
          .find(
            { _id: { $in: sellerIds.map((id) => new ObjectId(id)) } },
            { projection: { _id: 1, liquidCapital: 1, liquidCurrencyCode: 1, countryId: 1 } }
          )
          .toArray(),
  ]);

  return {
    poolBalances: new Map(pools.map((pool) => [pool._id, pool.cashLocal])),
    sellersById: new Map(sellers.map((row) => [row._id.toHexString(), row])),
  };
}

/**
 * Exclude any credit group (or pool debit) whose net delta cannot be represented
 * in float64 on top of the recipient's current balance. Excluded allocations stay
 * in the clearing pool via residual payables rather than rejecting the whole batch.
 */
function buildRepresentableClearingTransition(
  family: ProductAdvertisingFamily,
  turn: number,
  payables: readonly ProductAdvertisingOwedPayable[],
  poolBalances: ReadonlyMap<string, number>,
  sellersById: ReadonlyMap<string, SellerAccountSnapshot>,
  witnessRates: Readonly<Partial<Record<CurrencyCode, number>>>
): BankingTransition | null {
  const unrepresentableCredits = new Set<string>();
  const unrepresentablePools = new Set<string>();

  const canPay = (allocation: ProductAdvertisingPayableAllocation): boolean => {
    const row = sellersById.get(allocation.corporationId);
    if (!row || !denominationMatches(row, allocation.denomination)) return false;
    return !unrepresentableCredits.has(
      allocationPrecisionKey(
        allocation.corporationId,
        allocation.currencyCode,
        allocation.localPerAnchor
      )
    );
  };

  for (;;) {
    const eligiblePayables =
      unrepresentablePools.size === 0
        ? payables
        : payables.filter((payable) => !unrepresentablePools.has(payable.poolId));
    if (eligiblePayables.length === 0) return null;

    const transition = productAdvertisingClearingTransition(
      family,
      turn,
      eligiblePayables,
      poolBalances,
      canPay,
      witnessRates
    );
    if (!transition) return null;

    let excluded = false;
    for (const leg of transition.legs) {
      if (leg.amount <= 0) continue;
      if (leg.kind === "credit" && leg.collection === "corporations") {
        const hex = objectIdHex(leg.filter?._id);
        const row = hex ? sellersById.get(hex) : undefined;
        if (!hex || !row || !leg.valuation) continue;
        if (!cashDeltaIsRepresented(sellerBalanceValue(row), leg.amount)) {
          unrepresentableCredits.add(
            allocationPrecisionKey(hex, leg.valuation.currencyCode, leg.valuation.localPerAnchor)
          );
          excluded = true;
        }
      } else if (
        leg.kind === "debit" &&
        leg.collection === PRODUCT_ADVERTISING_CLEARING_COLLECTION
      ) {
        const poolId = typeof leg.filter?._id === "string" ? leg.filter._id : null;
        if (!poolId) continue;
        const poolBalance = poolBalances.get(poolId);
        if (poolBalance === undefined || !Number.isFinite(poolBalance)) continue;
        if (!cashDeltaIsRepresented(poolBalance, -leg.amount)) {
          unrepresentablePools.add(poolId);
          excluded = true;
        }
      }
    }
    if (!excluded) return transition;
  }
}

/**
 * Stage 2: pay every owed payable of one family exactly once.
 *
 * - A clearing a previous run claimed and did not finish (crash, or a seller
 *   whose guard refused between the eligibility read and its credit) is
 *   resumed from its own journal record. Its payables stay out of any new
 *   clearing until that record finishes, so no seller is paid twice.
 * - A payable whose clearance receipt exists was paid; it is removed.
 * - Remaining payables run in bounded chunks under Mongo's BSON limit, with
 *   denomination-moved or sub-ULP micro-credit sellers deferred to residuals.
 *
 * Returns the sellers whose cash moved, for the caller's snapshot refresh.
 */
export async function clearProductAdvertisingPayables(
  db: Db,
  family: ProductAdvertisingFamily,
  turn: number,
  exchangeRatesByCurrency?: ReadonlyMap<CurrencyCode, number>
): Promise<ObjectId[]> {
  const journal = bankMoneyMovesCollection<ClearingJournalRecord>(db);
  const payablesCollection = productAdvertisingPayablesCollection<ProductAdvertisingPayable>(db);
  const touched = new Map<string, ObjectId>();
  const touch = (ids: ObjectId[]) => ids.forEach((id) => touched.set(id.toHexString(), id));
  const recordOf = (key: string) =>
    journal.findOne({ _id: key }, { projection: { status: 1, legs: 1, projections: 1 } });

  const inFlight = new Set<string>();
  const unfinished = await journal
    .find({ status: "partial", kind: clearingTransitionKind(family) }, { projection: { _id: 1 } })
    .toArray();
  for (const row of unfinished) {
    await resumeSettlement(db, row._id);
    const record = await recordOf(row._id);
    touch(paidSellerIds(record));
    const anyLegApplied = (record?.legs ?? []).some((leg) => leg.applied);
    const settled =
      record?.status === "applied" || (record?.status === "rejected" && !anyLegApplied);
    if (settled) continue;
    for (const projection of record?.projections ?? []) {
      for (const insert of projection.projection?.inserts ?? []) {
        if (typeof insert._id === "string") inFlight.add(insert._id);
      }
    }
  }

  const owed = await payablesCollection.find({ family }).sort({ _id: 1 }).toArray();
  if (owed.length === 0) return [...touched.values()];
  const cleared = new Set(
    (
      await productAdvertisingClearancesCollection<{ _id: string }>(db)
        .find({ _id: { $in: owed.map((payable) => payable._id) } }, { projection: { _id: 1 } })
        .toArray()
    ).map((row) => row._id)
  );
  if (cleared.size > 0) await removePaidPayables(db, [...cleared]);
  const due = owed.filter((payable) => !cleared.has(payable._id) && !inFlight.has(payable._id));
  if (due.length === 0) return [...touched.values()];

  const payableTables = await resolveProductAdvertisingPayables(db, due);
  const witnessRates = exchangeRatesByCurrency
    ? Object.fromEntries(exchangeRatesByCurrency)
    : await loadExchangeRatesMap(db);
  const batches = partitionClearingPayables(payableTables);

  for (const batch of batches) {
    const { poolBalances, sellersById } = await loadClearingStateForBatch(db, batch);
    const transition = buildRepresentableClearingTransition(
      family,
      turn,
      batch,
      poolBalances,
      sellersById,
      witnessRates
    );
    if (!transition) continue;
    const result = await settleTransition(db, transition);
    const record =
      result.status === "applied" && result.appliedLegs.length === transition.legs.length
        ? ({
            _id: transition.key,
            status: "applied",
            legs: transition.legs.map((leg, index) => ({
              ...leg,
              applied: result.appliedLegs.includes(index),
            })),
          } as ClearingJournalRecord)
        : await recordOf(transition.key);
    touch(paidSellerIds(record));
    if (result.status === "applied" || record?.status === "applied") {
      const clearedIds = (transition.projections.at(-1)?.inserts ?? []).map((row) => row._id);
      await removePaidPayables(db, clearedIds as string[]);
    }
  }
  return [...touched.values()];
}

/** A paid payable and the seller table that priced it leave together. */
async function removePaidPayables(db: Db, payableIds: readonly string[]): Promise<void> {
  if (payableIds.length === 0) return;
  await Promise.all([
    productAdvertisingPayablesCollection<ProductAdvertisingPayable>(db).deleteMany({
      _id: { $in: [...payableIds] },
    }),
    dropProductAdvertisingAllocations(db, payableIds),
  ]);
}
