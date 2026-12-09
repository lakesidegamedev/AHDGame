import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { afterCommit } from "@/lib/db/sessionDb";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
/**
 * NPP bond-buy command core (V3 full-agency finance).
 *
 * Lets an autonomous NPP buy bond units from the public float, mirroring the
 * player buy path's money math (cost = units × face × marketPrice, in the bond's
 * LOCAL currency) and using the shared `reserveBondUnitsForHolder` atomic
 * float→holder move with the `nppId` holder variant.
 *
 * Scope constraint: NPPs only buy bonds denominated in their OWN home currency
 * (sovereign paper of their country / shared bloc), so there's no FX leg — the
 * cost in bond-local equals NPP funds units. Keeps the first finance core simple
 * and correct; cross-currency bond buys can come later.
 *
 * Atomicity: deduct funds first (guarded findOneAndUpdate), then reserve units.
 * If the float was taken between read and reserve, the funds are refunded — no
 * partial state. The bondTurn coupon phase pays the nppId holder.
 */

import type { Db, Filter, ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { NPP } from "@/lib/db/types/npp";
import { reserveBondUnitsForHolder } from "@/lib/bonds/bondHolderOps";
import {
  advanceBondPoolSnapshot,
  bondPoolCurrency,
  creditBondPool,
  loadBondQuote,
  type BondPoolQuoteSnapshot,
} from "@/lib/bonds/marketPool";
import {
  COUNTRY_CURRENCY_MAP,
  getSeedCurrencyCode,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import { nppHomeFxRate, localToAnchor } from "./nppEconomicAccount";
import { emitTx, type TxInput } from "@/lib/financialTxLog/emit";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { nppsCollection } from "@/lib/db/repositories/npps";

export type NppBondBuyResult =
  | {
      ok: true;
      bondId: string;
      units: number;
      cost: number;
      costAnchor: number;
      investmentCashAnchor: number;
    }
  | { ok: false; reason: string };

export type NppBondBuySnapshot = Pick<
  Bond,
  | "_id"
  | "maturityTurn"
  | "publicFloat"
  | "currencyCode"
  | "countryId"
  | "marketPrice"
  | "issuerType"
  | "defaulted"
  | "issuerName"
>;

export interface NppBondBuyOptions {
  pools?: Map<CurrencyCode, BondPoolQuoteSnapshot>;
  ledgerSink?: TxInput[];
}

async function buyBondInTransaction(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  bondId: ObjectId,
  units: number,
  currentTurn: number,
  /** Pre-loaded home FX rate (local per ₳); loaded on demand when omitted. */
  homeRate?: number,
  /** Candidate from the turn sweep. The reservation still checks live float atomically. */
  bondSnapshot?: NppBondBuySnapshot,
  preset?: string,
  options?: NppBondBuyOptions
): Promise<NppBondBuyResult> {
  if (!Number.isSafeInteger(units) || units <= 0) {
    return { ok: false, reason: "Units must be a positive integer." };
  }

  const bond =
    bondSnapshot?._id.equals(bondId) === true
      ? bondSnapshot
      : await bondsCollection(db).findOne({ _id: bondId });
  if (!bond) return { ok: false, reason: "Bond not found." };
  if (bond.maturityTurn <= currentTurn) return { ok: false, reason: "Bond has matured." };
  if ((bond.publicFloat ?? 0) < units) {
    return { ok: false, reason: `Only ${bond.publicFloat ?? 0} units available.` };
  }

  const homeCountry = npp.countryId ?? "US";
  const homeCurrency = preset
    ? getSeedCurrencyCode(homeCountry, preset)
    : (COUNTRY_CURRENCY_MAP[homeCountry] ?? "USD");
  if (bond.currencyCode && bond.currencyCode !== homeCurrency) {
    return { ok: false, reason: "NPPs only buy bonds in their home currency." };
  }

  // NPPs trade through the same live market quote as players. Using the mid
  // here would silently waive the dealer ask spread and make away-agent cash
  // diverge from an equivalent player purchase.
  const quote = await loadBondQuote(
    db,
    bond,
    options?.pools ? { pools: options.pools } : undefined
  );
  const pricePerUnit = quote.askPerUnit;
  const cost = Math.round(units * pricePerUnit * 100) / 100;
  // Bond price is LOCAL; the economic account is ₳ — convert at the FX boundary.
  const rate = homeRate ?? (await nppHomeFxRate(db, npp.countryId, undefined, preset));
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(cost) || cost <= 0)
    return { ok: false, reason: "Bond currency quote is unavailable." };
  const costAnchor = localToAnchor(cost, rate);
  const now = new Date();

  // The sweep snapshot removes a read, so the reservation must reject a bond
  // whose price or quote inputs changed since selection. Its failed guard
  // follows the existing refund path below.
  const guardFilter: Filter<Bond> | undefined = bondSnapshot
    ? {
        marketPrice: bond.marketPrice,
        maturityTurn: bond.maturityTurn,
        defaulted: bond.defaulted,
        currencyCode: bond.currencyCode === undefined ? { $exists: false } : bond.currencyCode,
        countryId: bond.countryId === undefined ? { $exists: false } : bond.countryId,
        issuerType: bond.issuerType === undefined ? { $exists: false } : bond.issuerType,
      }
    : undefined;

  // Deduct from the personal forex account first (atomic guard), then reserve
  // units. NOT campaign `funds` — investing is real-economy, not political.
  const deducted = await nppsCollection(db).findOneAndUpdate(
    { _id: npp._id, nppInvestmentCashAnchor: { $gte: costAnchor } },
    { $inc: { nppInvestmentCashAnchor: -costAnchor }, $set: { updatedAt: now } },
    // Only the balance is read back; an NPP document is ~28 KB.
    { returnDocument: "after", projection: { nppInvestmentCashAnchor: 1 } }
  );
  if (!deducted) {
    return { ok: false, reason: "Insufficient investment capital for bond purchase." };
  }

  const reserved = await reserveBondUnitsForHolder(
    db,
    bondId,
    { field: "nppId", id: npp._id },
    units,
    now,
    { avgCostPerUnit: Math.round(pricePerUnit * 100) / 100, guardFilter }
  );
  if (!reserved) {
    // Float was taken between read and reserve — refund and bail, no partial state.
    await nppsCollection(db).updateOne(
      { _id: npp._id },
      { $inc: { nppInvestmentCashAnchor: costAnchor }, $set: { updatedAt: new Date() } }
    );
    return { ok: false, reason: "Bond units no longer available; purchase refunded." };
  }

  await creditBondPool(db, bondPoolCurrency(bond), cost, "purchasesIn", now);

  // NPP investment cash is a first-class financial subject. Keep this row
  // separate from character/corporation activity so the shadow ledger can
  // audit the same settlement that the player route records.
  const txEntry: TxInput = {
    type: "bond_purchase",
    turn: currentTurn,
    createdAt: now,
    subjectType: "npp",
    subjectId: npp._id,
    subjectName: `NPP ${npp._id.toString()}`,
    // The financial transaction is denominated in the bond's home currency;
    // the NPP wallet's authoritative balance remains anchor-denominated.
    amount: -cost,
    balanceAfter: (deducted.nppInvestmentCashAnchor ?? 0) * rate,
    currencyCode: bondPoolCurrency(bond),
    anchorAmount: -costAnchor,
    counterpartyType: "system",
    counterpartyName: bond.issuerName ?? "Bond market",
    meta: {
      bondId: bondId.toString(),
      units,
      pricePerUnit,
      bondCurrency: bondPoolCurrency(bond),
      bondAmount: -cost,
      accountBalanceUnit: "anchor",
    },
  };
  if (options?.ledgerSink) {
    await afterCommit(db, () => {
      options.ledgerSink!.push(txEntry);
    });
  } else {
    await emitTx(db, txEntry);
  }
  if (options?.pools) {
    const poolCurrency = bondPoolCurrency(bond);
    await afterCommit(db, () => {
      advanceBondPoolSnapshot(options.pools, poolCurrency, cost);
    });
  }

  return {
    ok: true,
    bondId: bondId.toString(),
    units,
    cost,
    costAnchor,
    investmentCashAnchor: deducted.nppInvestmentCashAnchor ?? 0,
  };
}

export async function nppBuyBond(
  db: Db,
  npp: Pick<NPP, "_id" | "countryId">,
  bondId: ObjectId,
  units: number,
  currentTurn: number,
  homeRate?: number,
  bondSnapshot?: NppBondBuySnapshot,
  preset?: string,
  options?: NppBondBuyOptions
): Promise<NppBondBuyResult> {
  return withAtomicResult(db, (tx) =>
    withTurnValueSettlement(
      tx,
      "npp-bond-purchase",
      currentTurn,
      async (inner) => {
        const result = await buyBondInTransaction(
          inner,
          npp,
          bondId,
          units,
          currentTurn,
          homeRate,
          bondSnapshot,
          preset,
          options
        );
        if (result.ok && bondSnapshot)
          await afterCommit(inner, () => {
            bondSnapshot.publicFloat -= result.units;
          });
        return result;
      },
      { sourceKey: `${currentTurn}:${npp._id}` }
    )
  );
}
