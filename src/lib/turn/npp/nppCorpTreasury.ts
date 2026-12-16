import { assertTransactionSupportAtBoot } from "@/lib/db/transactionSupport";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
/**
 * NPP corporate treasury.
 *
 * Player CEOs park idle liquid capital in high-coupon bonds; NPP caretakers
 * should too. Same primitives as the player corp buy path: home-currency paper
 * only, skip own issues, atomic debit then reserve, refund on a missed float.
 *
 * Loss-making corps keep the cash as runway. Surplus is cash above one
 * financial day of revenue; a quarter of that surplus is committed per turn
 * so a raid or plant build is still affordable tomorrow.
 */

import { withBondPoolLedgerSnapshot } from "@/lib/bonds/marketPoolLedger";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Bond, Corporation, CorporateSector, TxThresholds } from "@/lib/db/types";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { glutStaggerEligible, glutStaggerFilter } from "@/lib/turn/npp/cohort";
import {
  anchorToCorpCapital,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  atomicallyDebitCorpLiquidCapital,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { releaseBondUnitsForHolder, reserveBondUnitsForHolder } from "@/lib/bonds/bondHolderOps";
import type { AnyBulkWriteOperation } from "mongodb";
import {
  bondPoolCurrency,
  creditBondPool,
  debitBondPoolGated,
  refundBondPoolDebit,
} from "@/lib/bonds/marketPool";
import { SOVEREIGN_BOND_HOLDER_CAP, sovereignBondCapError } from "@/lib/bonds/holderCap";
import { emitTx, emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { operatorPermissionsFor } from "@/lib/turn/npp/operatorPermissions";
import { operatorMay } from "@/lib/corporations/rules/operatorPolicy";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import {
  pickNppBondLiquidation,
  type HeldTreasuryBond,
} from "@/lib/turn/npp/rules/nppTreasuryLiquidation";

/** Keep this many days of revenue as operating cash. Revenue is already daily. */
export const NPP_TREASURY_REVENUE_DAYS = 1;
/** Share of surplus committed to bonds in one turn. */
export const NPP_TREASURY_INVEST_FRACTION = 0.25;
/** Current yield (couponRate / marketPrice) below which cash stays put. */
export const NPP_TREASURY_MIN_YIELD_PCT = 1;

export type NppTreasuryBond = {
  id: string;
  issuerCorpId?: string | null;
  currencyCode: string;
  couponRate: number;
  marketPrice: number;
  publicFloat: number;
  issuerType?: Bond["issuerType"];
  totalIssued?: number;
  faceValue?: number;
  holders?: Bond["holders"];
};

export type NppTreasuryPick = {
  bondId: string;
  units: number;
  costLocal: number;
};

export function nppTreasurySurplus(cashLocal: number, dailyRevenueLocal: number): number {
  const buffer = Math.max(0, dailyRevenueLocal) * NPP_TREASURY_REVENUE_DAYS;
  return Math.max(0, cashLocal - buffer);
}

export function pickNppCorpBond(args: {
  corpId: string;
  cashLocal: number;
  dailyRevenueLocal: number;
  income: number;
  currencyCode: string;
  bonds: readonly NppTreasuryBond[];
}): NppTreasuryPick | null {
  if (!(args.income > 0)) return null;
  if (!(args.cashLocal > 0)) return null;
  const surplus = nppTreasurySurplus(args.cashLocal, args.dailyRevenueLocal);
  const invest = surplus * NPP_TREASURY_INVEST_FRACTION;
  if (!(invest > 0)) return null;

  let best: { bond: NppTreasuryBond; yieldPct: number } | null = null;
  for (const bond of args.bonds) {
    if (bond.currencyCode !== args.currencyCode) continue;
    if (bond.issuerCorpId && bond.issuerCorpId === args.corpId) continue;
    if (!(bond.publicFloat > 0)) continue;
    if (!(bond.marketPrice > 0) || !Number.isFinite(bond.marketPrice)) continue;
    if (!Number.isFinite(bond.couponRate)) continue;
    const yieldPct = bond.couponRate / bond.marketPrice;
    if (yieldPct < NPP_TREASURY_MIN_YIELD_PCT) continue;
    if (!best || yieldPct > best.yieldPct) best = { bond, yieldPct };
  }
  if (!best) return null;

  const unitCost = BOND_UNIT_FACE_VALUE * best.bond.marketPrice;
  if (!(unitCost > 0)) return null;
  let units = Math.floor(invest / unitCost);
  if (units <= 0) return null;
  units = Math.min(units, Math.floor(best.bond.publicFloat));
  if (units <= 0) return null;

  const capErr = sovereignBondCapError(
    {
      issuerType: best.bond.issuerType,
      totalIssued: best.bond.totalIssued,
      faceValue: best.bond.faceValue,
      holders: best.bond.holders,
    } as Bond,
    "corporationId",
    new ObjectId(args.corpId),
    units
  );
  if (capErr) {
    const faceValue = best.bond.faceValue || BOND_UNIT_FACE_VALUE;
    const totalUnits = (best.bond.totalIssued ?? 0) / faceValue;
    const capUnits = Math.floor(SOVEREIGN_BOND_HOLDER_CAP * totalUnits);
    const held =
      best.bond.holders?.find((h) => h.corporationId?.toString() === args.corpId)?.units ?? 0;
    units = Math.max(0, capUnits - held);
    if (units <= 0) return null;
    units = Math.min(units, Math.floor(best.bond.publicFloat));
    if (units <= 0) return null;
  }

  const costLocal = Math.round(units * unitCost * 100) / 100;
  if (!(costLocal > 0) || costLocal > args.cashLocal) return null;
  return { bondId: best.bond.id, units, costLocal };
}

function resolveBondCurrency(bond: Bond, fallbackCountry: string | undefined): CurrencyCode {
  if (bond.currencyCode) return bond.currencyCode as CurrencyCode;
  if (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP) {
    return COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP];
  }
  if (fallbackCountry && fallbackCountry in COUNTRY_CURRENCY_MAP) {
    return COUNTRY_CURRENCY_MAP[fallbackCountry as keyof typeof COUNTRY_CURRENCY_MAP];
  }
  return "USD";
}

type TreasurySector = Pick<
  CorporateSector,
  "stateId" | "countryId" | "revenue" | "realizedRevenue"
>;

interface TreasuryReferences {
  exchangeRates?: ReadonlyMap<CurrencyCode, number>;
  sectorsByCorp?: (corpId: string) => readonly TreasurySector[] | undefined;
  thresholds?: TxThresholds;
  ledgerShadow?: boolean;
}

export async function processNppCorpTreasury(
  db: Db,
  turn: number,
  now: Date,
  references?: TreasuryReferences
): Promise<number> {
  return withBondPoolLedgerSnapshot(db, turn, () => runNppCorpTreasury(db, turn, now, references));
}

async function runNppCorpTreasury(
  db: Db,
  turn: number,
  now: Date,
  references?: TreasuryReferences
): Promise<number> {
  const nppCorps = await corporationsCollection(db)
    .find(
      { ceoType: "npp", suspended: { $ne: true }, ...glutStaggerFilter(turn) },
      {
        projection: {
          countryId: 1,
          countryOwnerId: 1,
          ownershipState: 1,
          ceoType: 1,
          liquidCapital: 1,
          liquidCurrencyCode: 1,
          earningsHistory: 1,
          name: 1,
          caretakerCeo: 1,
          operatorPolicy: 1,
          groupDirection: 1,
          subsidiaryFormalizedAtTurn: 1,
        },
      }
    )
    .toArray();
  if (nppCorps.length === 0) return 0;

  const treasuryAllowedCorps = nppCorps.filter(
    (corp) =>
      !isStateOwned(corp) &&
      corp.caretakerCeo?.mandate !== "passive" &&
      glutStaggerEligible(corp._id.toString(), turn) &&
      operatorMay(operatorPermissionsFor(corp), "treasury") &&
      Boolean(resolveCorpLiquidCurrencyCode(corp))
  );
  if (treasuryAllowedCorps.length === 0) return 0;

  const eligibleCorps = treasuryAllowedCorps.filter((corp) => {
    const lastEarnings = corp.earningsHistory?.[corp.earningsHistory.length - 1] ?? 0;
    return (
      lastEarnings > 0 &&
      (corp.liquidCapital ?? 0) > 0 &&
      corp.groupDirection?.objective !== "profit"
    );
  });
  const sectorsByCorp = new Map<string, readonly TreasurySector[]>();
  const missingSectors = [];
  for (const corp of eligibleCorps) {
    const id = corp._id.toHexString();
    const sectors = references?.sectorsByCorp?.(id);
    if (sectors === undefined) missingSectors.push(corp._id);
    else sectorsByCorp.set(id, sectors);
  }
  const [unloadedSectors, exchangeRates, liveBonds, poolDocs] = await Promise.all([
    missingSectors.length
      ? corporateSectorsCollection(db)
          .find(
            { corporationId: { $in: missingSectors } },
            {
              projection: {
                corporationId: 1,
                countryId: 1,
                stateId: 1,
                revenue: 1,
                realizedRevenue: 1,
              },
            }
          )
          .toArray()
      : [],
    references?.exchangeRates ??
      exchangeRatesCollection(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray()
        .then(
          (rates) =>
            new Map(
              rates
                .filter(({ rate }) => rate > 0)
                .map(({ currencyCode, rate }) => [currencyCode, rate])
            )
        ),
    bondsCollection(db)
      .find({
        matured: { $ne: true },
        defaulted: { $ne: true },
        maturityTurn: { $gt: turn },
      })
      .toArray(),
    bondMarketPoolsCollection<{ _id: CurrencyCode; cashLocal?: number }>(db)
      .find({}, { projection: { _id: 1, cashLocal: 1 } })
      .toArray(),
  ]);
  const loadedSectors = new Map<string, TreasurySector[]>();
  for (const sector of unloadedSectors) {
    const key = sector.corporationId.toHexString();
    const list = loadedSectors.get(key);
    if (list) list.push(sector);
    else loadedSectors.set(key, [sector]);
  }
  if (liveBonds.length === 0) return 0;

  const poolCashByCurrency = new Map<CurrencyCode, number>(
    poolDocs.map((p) => [p._id, Math.max(0, p.cashLocal ?? 0)])
  );
  const holdingsByCorpId = new Map<string, HeldTreasuryBond[]>();
  const bondsByCurrency = new Map<string, NppTreasuryBond[]>();
  const bondById = new Map<string, Bond>();
  for (const bond of liveBonds) {
    const currency = resolveBondCurrency(bond, bond.countryId);
    const idStr = bond._id.toString();
    bondById.set(idStr, bond);
    for (const h of bond.holders ?? []) {
      if (!h.corporationId || !(h.units > 0)) continue;
      const cid = h.corporationId.toString();
      const list = holdingsByCorpId.get(cid) ?? [];
      list.push({
        bondId: idStr,
        currencyCode: currency,
        heldUnits: h.units,
        couponRate: bond.couponRate,
        marketPrice: bond.marketPrice,
        issuerName: bond.issuerName,
      });
      holdingsByCorpId.set(cid, list);
    }
    if (!(bond.publicFloat > 0)) continue;
    const row: NppTreasuryBond = {
      id: idStr,
      issuerCorpId: bond.corporationId?.toString() ?? null,
      currencyCode: currency,
      couponRate: bond.couponRate,
      marketPrice: bond.marketPrice,
      publicFloat: bond.publicFloat,
      issuerType: bond.issuerType,
      totalIssued: bond.totalIssued,
      faceValue: bond.faceValue,
      holders: bond.holders,
    };
    const list = bondsByCurrency.get(currency) ?? [];
    list.push(row);
    bondsByCurrency.set(currency, list);
  }

  // Liquidate held bonds for cash-short NPP corps before buying new bonds so
  // liquidity-squeezed firms recover runway instead of hoarding paper.
  const floorAnchor = getNppCashFloorAnchor(undefined, 1);
  let liquidated = 0;
  const liquidationCorpOps: AnyBulkWriteOperation<Corporation>[] = [];
  const liquidationTxEntries: TxInput[] = [];
  for (const corp of treasuryAllowedCorps) {
    const currencyCode = resolveCorpLiquidCurrencyCode(corp);
    if (!currencyCode) continue;
    const corpHoldings = holdingsByCorpId.get(corp._id.toString());
    if (!corpHoldings?.length) continue;
    const fx = exchangeRates.get(currencyCode) ?? 1;
    const cashFloorLocal = anchorToCorpCapital(floorAnchor, currencyCode, fx);
    const targetCashLocal = cashFloorLocal * 1.25;
    const poolCash = poolCashByCurrency.get(currencyCode) ?? 0;
    const picks = pickNppBondLiquidation({
      cashLocal: corp.liquidCapital ?? 0,
      targetCashLocal,
      currencyCode,
      poolCashLocal: poolCash,
      holdings: corpHoldings,
    });
    if (picks.length === 0) continue;
    const settled = await settleNppBondLiquidations(
      db,
      corp,
      picks,
      bondById,
      currencyCode,
      turn,
      now
    );
    if (settled.raisedLocal > 0) {
      poolCashByCurrency.set(currencyCode, Math.max(0, poolCash - settled.raisedLocal));
      corp.liquidCapital = (corp.liquidCapital ?? 0) + settled.raisedLocal;
      liquidationCorpOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update: { $inc: { liquidCapital: settled.raisedLocal }, $set: { updatedAt: now } },
        },
      });
      liquidationTxEntries.push(...settled.entries);
      liquidated += 1;
    }
  }
  if (liquidationCorpOps.length > 0) {
    await corporationsCollection(db).bulkWrite(liquidationCorpOps, { ordered: false });
    const thresholds = references?.thresholds ?? (await loadTxThresholds(db));
    await emitTxBulk(db, liquidationTxEntries, thresholds, { ratesByCurrency: exchangeRates });
  }

  // Bond float and holder caps only contend within a currency book. Preserve
  // corporation order inside each book, while allowing independent currencies
  // to settle concurrently instead of serializing every market behind USD.
  const corpsByCurrency = new Map<CurrencyCode, Corporation[]>();
  for (const corp of eligibleCorps) {
    const currencyCode = resolveCorpLiquidCurrencyCode(corp);
    if (!currencyCode) continue;
    const list = corpsByCurrency.get(currencyCode) ?? [];
    list.push(corp);
    corpsByCurrency.set(currencyCode, list);
  }

  const canBatch = Boolean(
    boundSession(db) || (db.client && (await assertTransactionSupportAtBoot()))
  );
  let thresholdsRead: Promise<TxThresholds> | undefined;
  const purchasesByCurrency = await Promise.allSettled(
    [...corpsByCurrency].map(async ([currencyCode, corps]) => {
      const settleCurrency = async (cashDb: Db) => {
        let currencyPurchases = 0;
        const poolCredits = new Map<CurrencyCode, number>();
        const entries: TxInput[] = [];
        const book = (bondsByCurrency.get(currencyCode) ?? []).map((row) => ({ ...row }));
        const rateOf = (currency: CurrencyCode) => {
          const rate = exchangeRates.get(currency);
          return rate && rate > 0 ? rate : undefined;
        };
        for (const corp of corps) {
          const corpFx = rateOf(currencyCode) ?? 1;
          const toCorpLocal = (amountAnchor: number) =>
            anchorToCorpCapital(amountAnchor, currencyCode, corpFx);
          let dailyRevenueLocal = 0;
          for (const s of sectorsByCorp.get(corp._id.toHexString()) ??
            loadedSectors.get(corp._id.toHexString()) ??
            []) {
            const hostCurrency = resolveSectorHostCurrencyCode(s, corp);
            const hostRate =
              (hostCurrency && rateOf(hostCurrency)) ??
              (hostCurrency === currencyCode ? corpFx : 1);
            dailyRevenueLocal += toCorpLocal(
              readCorpEconomicAnchor(s.realizedRevenue ?? s.revenue ?? 0, hostCurrency, hostRate)
            );
          }
          const lastEarnings = corp.earningsHistory?.[corp.earningsHistory.length - 1] ?? 0;
          const pick = pickNppCorpBond({
            corpId: corp._id.toString(),
            cashLocal: corp.liquidCapital ?? 0,
            dailyRevenueLocal,
            income: lastEarnings,
            currencyCode,
            bonds: book,
          });
          if (!pick) continue;

          const bond = bondById.get(pick.bondId);
          if (!bond) continue;
          const capErr = sovereignBondCapError(bond, "corporationId", corp._id, pick.units);
          if (capErr) continue;

          const debit = await atomicallyDebitCorpLiquidCapital(cashDb, corp._id, pick.costLocal);
          if (!debit.ok) continue;
          try {
            const reserved = await reserveBondUnitsForHolder(
              cashDb,
              bond._id,
              { field: "corporationId", id: corp._id },
              pick.units,
              now
            );
            if (!reserved) {
              await refundCorpLiquidCapital(cashDb, corp._id, pick.costLocal);
              continue;
            }
            const poolCurrency = bondPoolCurrency(bond);
            const entry: TxInput = {
              type: "bond_purchase",
              turn,
              createdAt: now,
              subjectType: "corporation",
              subjectId: corp._id,
              subjectName: corp.name,
              amount: -pick.costLocal,
              balanceAfter: debit.newBalance,
              currencyCode,
              counterpartyType: "system",
              counterpartyName: bond.issuerName ?? "Bond market",
              meta: {
                bondId: bond._id.toString(),
                units: pick.units,
                pricePerUnit: bond.marketPrice,
                nppTreasury: true,
              },
            };
            if (canBatch) {
              poolCredits.set(poolCurrency, (poolCredits.get(poolCurrency) ?? 0) + pick.costLocal);
              entries.push(entry);
            } else {
              await creditBondPool(cashDb, poolCurrency, pick.costLocal, "purchasesIn", now);
              await emitTx(cashDb, entry);
            }
            currencyPurchases += 1;
            const row = book.find((b) => b.id === pick.bondId);
            if (row) row.publicFloat = Math.max(0, row.publicFloat - pick.units);
          } catch (err) {
            if (!canBatch) await refundCorpLiquidCapital(cashDb, corp._id, pick.costLocal);
            throw err;
          }
        }
        if (entries.length) {
          const ledgerContext =
            references?.ledgerShadow === undefined || !references.exchangeRates
              ? undefined
              : references.ledgerShadow
                ? { turn, rates: references.exchangeRates }
                : null;
          for (const [poolCurrency, amount] of poolCredits)
            await creditBondPool(cashDb, poolCurrency, amount, "purchasesIn", now, {
              ledgerContext,
            });
          const thresholds =
            references?.thresholds ?? (await (thresholdsRead ??= loadTxThresholds(db)));
          await emitTxBulk(cashDb, entries, thresholds, { ratesByCurrency: exchangeRates });
        }
        return currencyPurchases;
      };
      return canBatch ? withSessionDb(db, settleCurrency) : settleCurrency(db);
    })
  );

  let total = liquidated;
  for (const result of purchasesByCurrency) {
    if (result.status === "rejected") throw result.reason;
    total += result.value;
  }
  return total;
}

async function settleNppBondLiquidations(
  db: Db,
  corp: Corporation,
  picks: readonly { bondId: string; units: number; proceedsLocal: number }[],
  bondById: ReadonlyMap<string, Bond>,
  currencyCode: CurrencyCode,
  turn: number,
  now: Date
): Promise<{ raisedLocal: number; entries: TxInput[] }> {
  let raisedLocal = 0;
  let runningBalance = corp.liquidCapital ?? 0;
  const entries: TxInput[] = [];
  for (const pick of picks) {
    const bond = bondById.get(pick.bondId);
    if (!bond) continue;
    const poolCurrency = bondPoolCurrency(bond);
    const debit = await debitBondPoolGated(db, poolCurrency, pick.proceedsLocal, "salesOut", now);
    if (!debit.ok) continue;
    const released = await releaseBondUnitsForHolder(
      db,
      bond._id,
      { field: "corporationId", id: corp._id },
      pick.units,
      now
    );
    if (!released) {
      await refundBondPoolDebit(db, poolCurrency, pick.proceedsLocal, "salesOut", now);
      continue;
    }
    runningBalance += pick.proceedsLocal;
    raisedLocal += pick.proceedsLocal;
    entries.push({
      type: "bond_sell",
      turn,
      createdAt: now,
      subjectType: "corporation",
      subjectId: corp._id,
      subjectName: corp.name,
      amount: pick.proceedsLocal,
      balanceAfter: runningBalance,
      currencyCode,
      counterpartyType: "system",
      counterpartyName: bond.issuerName ?? "Bond market",
      meta: {
        bondId: bond._id.toString(),
        units: pick.units,
        pricePerUnit: bond.marketPrice,
        nppTreasuryLiquidation: true,
      },
    });
  }
  return { raisedLocal, entries };
}
