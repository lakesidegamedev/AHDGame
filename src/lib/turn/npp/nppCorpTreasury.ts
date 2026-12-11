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
import { glutStaggerEligible } from "@/lib/turn/npp/cohort";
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
import { reserveBondUnitsForHolder } from "@/lib/bonds/bondHolderOps";
import { bondPoolCurrency, creditBondPool } from "@/lib/bonds/marketPool";
import { SOVEREIGN_BOND_HOLDER_CAP, sovereignBondCapError } from "@/lib/bonds/holderCap";
import { emitTx, emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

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
      { ceoType: "npp", suspended: { $ne: true } },
      {
        projection: {
          countryId: 1,
          countryOwnerId: 1,
          ownershipState: 1,
          liquidCapital: 1,
          liquidCurrencyCode: 1,
          earningsHistory: 1,
          name: 1,
          caretakerCeo: 1,
        },
      }
    )
    .toArray();
  if (nppCorps.length === 0) return 0;

  const eligibleCorps = nppCorps.filter((corp) => {
    const lastEarnings = corp.earningsHistory?.[corp.earningsHistory.length - 1] ?? 0;
    return (
      !isStateOwned(corp) &&
      corp.caretakerCeo?.mandate !== "passive" &&
      glutStaggerEligible(corp._id.toString(), turn) &&
      lastEarnings > 0 &&
      (corp.liquidCapital ?? 0) > 0 &&
      Boolean(resolveCorpLiquidCurrencyCode(corp))
    );
  });
  if (eligibleCorps.length === 0) return 0;
  const sectorsByCorp = new Map<string, readonly TreasurySector[]>();
  const missingSectors = [];
  for (const corp of eligibleCorps) {
    const id = corp._id.toHexString();
    const sectors = references?.sectorsByCorp?.(id);
    if (sectors === undefined) missingSectors.push(corp._id);
    else sectorsByCorp.set(id, sectors);
  }
  const [unloadedSectors, exchangeRates, liveBonds] = await Promise.all([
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
        publicFloat: { $gt: 0 },
        maturityTurn: { $gt: turn },
      })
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

  const bondsByCurrency = new Map<string, NppTreasuryBond[]>();
  const bondById = new Map<string, Bond>();
  for (const bond of liveBonds) {
    const currency = resolveBondCurrency(bond, bond.countryId);
    const row: NppTreasuryBond = {
      id: bond._id.toString(),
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
    bondById.set(row.id, bond);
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

  let total = 0;
  for (const result of purchasesByCurrency) {
    if (result.status === "rejected") throw result.reason;
    total += result.value;
  }
  return total;
}
