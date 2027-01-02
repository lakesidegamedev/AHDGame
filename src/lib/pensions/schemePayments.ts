/** Database side of paying pensioners: sell fund units for cash, then pay households. */
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Document } from "mongodb";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { IndexFund, IndexFundPosition, IndexFundTransaction } from "@/lib/db/types/indexFund";
import type { PensionScheme } from "@/lib/db/types/pensionScheme";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { pensionSchemesCollection } from "@/lib/db/repositories/pensionSchemes";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
import { statesCollection } from "@/lib/db/repositories/states";
import { emitTx, type loadTxThresholds } from "@/lib/financialTxLog/emit";
import { insertFundTransaction } from "@/lib/indexFunds/fundQueries";
import { accountId } from "@/lib/ledger/accounts";
import { planSchemeUnitSales, splitPensionPayment } from "./rules/redemption";

interface PaymentContext {
  turn: number;
  now: Date;
  receiptRate: number;
  txThresholds: Awaited<ReturnType<typeof loadTxThresholds>>;
  turnLengthMinutes: number;
}

/** Household wallets of one country, with the people each one stands for. */
export interface PensionHouseholds {
  currency: CurrencyCode;
  localPerAnchor: number;
  wallets: { walletId: string; population: number }[];
}

/** One read per collection for every country with a paying scheme. */
export async function loadPensionHouseholds(
  db: Db,
  countryIds: readonly string[],
  rates: ReadonlyMap<string, number>
): Promise<Map<string, PensionHouseholds>> {
  const households = new Map<string, PensionHouseholds>();
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { worldEpochId: 1 } }
  );
  const worldEpoch = state?.worldEpochId;
  if (!worldEpoch || countryIds.length === 0) return households;
  const [wallets, states] = await Promise.all([
    producerEconomyAccountsCollection(db)
      .find(
        { kind: "households", worldEpoch, countryId: { $in: [...countryIds] } },
        { projection: { _id: 1, countryId: 1, stateId: 1, currency: 1 } }
      )
      .toArray(),
    statesCollection(db)
      .find({ countryId: { $in: [...countryIds] as never[] } }, { projection: { population: 1 } })
      .toArray(),
  ]);
  const populationByState = new Map(states.map((row) => [String(row._id), row.population ?? 0]));
  for (const wallet of wallets) {
    const currency = wallet.currency as CurrencyCode;
    const expected = COUNTRY_CURRENCY_MAP[wallet.countryId as keyof typeof COUNTRY_CURRENCY_MAP];
    const localPerAnchor = rates.get(currency);
    if (currency !== expected || !localPerAnchor || !(localPerAnchor > 0)) continue;
    const row = households.get(wallet.countryId) ?? { currency, localPerAnchor, wallets: [] };
    row.wallets.push({
      walletId: String(wallet._id),
      population: populationByState.get(wallet.stateId ?? "") ?? 0,
    });
    households.set(wallet.countryId, row);
  }
  return households;
}

/** Sells units at the quoted price for fund cash. Returns the cash the scheme gained. */
export async function sellSchemeUnitsForBenefits(
  db: Db,
  scheme: PensionScheme,
  benefitsDueAnchor: number,
  context: PaymentContext
): Promise<number> {
  if (scheme.assetsAnchor >= benefitsDueAnchor || scheme.pendingInvestment) return 0;
  const positions = await indexFundPositionsCollection<IndexFundPosition>(db)
    .find(
      { holderKind: "pension_scheme", pensionSchemeId: scheme._id, units: { $gte: 1 } },
      { projection: { fundId: 1, units: 1 } }
    )
    .toArray();
  if (positions.length === 0) return 0;
  const funds = await indexFundsCollection<IndexFund>(db)
    .find(
      { _id: { $in: positions.map((position) => position.fundId) } },
      { projection: { name: 1, slug: 1, anchorCurrencyCode: 1, quotedNav: 1, cashAnchor: 1 } }
    )
    .toArray();
  const fundById = new Map(funds.map((fund) => [fund._id.toString(), fund]));
  const positionByFund = new Map(positions.map((row) => [row.fundId.toString(), row]));
  const sales = planSchemeUnitSales({
    cashAnchor: scheme.assetsAnchor,
    benefitsDueAnchor,
    holdings: positions.flatMap((position) => {
      const fund = fundById.get(position.fundId.toString());
      return fund
        ? [
            {
              fundId: fund._id.toString(),
              units: position.units,
              navAnchor: fund.quotedNav,
              fundCashAnchor: fund.cashAnchor,
            },
          ]
        : [];
    }),
  });
  if (sales.length === 0) return 0;

  const paid = await indexFundsCollection<IndexFund>(db).bulkWrite(
    sales.map((sale) => ({
      updateOne: {
        filter: {
          _id: new ObjectId(sale.fundId),
          cashAnchor: { $gte: sale.proceedsAnchor },
          unitSupply: { $gte: sale.units },
        },
        update: {
          $inc: { cashAnchor: -sale.proceedsAnchor, unitSupply: -sale.units },
          $set: { updatedAt: context.now },
        },
      },
    }))
  );
  const debited = await indexFundPositionsCollection<IndexFundPosition>(db).bulkWrite(
    sales.map((sale) => ({
      updateOne: {
        filter: { _id: positionByFund.get(sale.fundId)!._id, units: { $gte: sale.units } },
        update: { $inc: { units: -sale.units }, $set: { updatedAt: context.now } },
      },
    }))
  );
  if (paid.matchedCount !== sales.length || debited.matchedCount !== sales.length)
    throw new Error("Pension fund holding changed before its sale settled");
  const proceeds = sales.reduce((sum, sale) => sum + sale.proceedsAnchor, 0);
  await pensionSchemesCollection<PensionScheme>(db).updateOne(
    { _id: scheme._id },
    { $inc: { assetsAnchor: proceeds }, $set: { updatedAt: context.now } }
  );
  for (const sale of sales) {
    const fund = fundById.get(sale.fundId)!;
    await insertFundTransaction(db, {
      fundId: fund._id,
      kind: "redemption",
      turn: context.turn,
      holderKind: "pension_scheme",
      pensionSchemeId: scheme._id,
      units: sale.units,
      navAnchor: sale.navAnchor,
      amountAnchor: sale.proceedsAnchor,
      note: `${scheme.unionName} pension scheme`,
      createdAt: context.now,
    } as Omit<IndexFundTransaction, "_id">);
    await emitTx(
      db,
      {
        type: "index_fund_redeem",
        turn: context.turn,
        createdAt: context.now,
        subjectType: "pension_scheme",
        subjectId: scheme._id,
        subjectName: `${scheme.unionName} pension scheme`,
        amount: sale.proceedsAnchor * context.receiptRate,
        anchorAmount: sale.proceedsAnchor,
        currencyCode: "USD",
        counterpartyType: "system",
        counterpartyName: fund.name,
        meta: {
          schemeId: scheme._id.toString(),
          fundId: sale.fundId,
          fundSlug: fund.slug,
          fundCurrency: fund.anchorCurrencyCode,
          units: sale.units,
          navAnchor: sale.navAnchor,
          source: "cron",
          receiptValuationRate: context.receiptRate,
          bookCurrency: "anchor",
        },
      },
      context.txThresholds,
      { turnLengthMinutes: context.turnLengthMinutes }
    );
  }
  return proceeds;
}

/** Credits a benefit payment to the households of the scheme's country. */
export async function payPensionHouseholds(
  db: Db,
  scheme: PensionScheme,
  paidAnchor: number,
  households: PensionHouseholds | undefined,
  context: PaymentContext
): Promise<void> {
  if (!households) return;
  const { currency, localPerAnchor } = households;
  const shares = splitPensionPayment(paidAnchor * localPerAnchor, households.wallets);
  if (shares.length === 0) return;
  const credited = await producerEconomyAccountsCollection(db).bulkWrite(
    shares.map((share) => ({
      updateOne: { filter: { _id: share.walletId }, update: { $inc: { cash: share.amount } } },
    })),
    { ordered: false }
  );
  if (credited.matchedCount !== shares.length)
    throw new Error("Pension household wallet unavailable");
  await ledgerEntriesCollection<Document>(db).insertOne({
    _id: new ObjectId(
      createHash("sha256")
        .update(`pension-households:${scheme._id}:${context.turn}`)
        .digest("hex")
        .slice(0, 24)
    ),
    turn: context.turn,
    createdAt: context.now,
    txType: "pension_benefit",
    balanced: true,
    emitSite: "pensions/households",
    legs: [
      ...shares.map((share) => ({
        account: accountId("economy_wallet", share.walletId, currency),
        amount: share.amount,
        currencyCode: currency,
        anchorAmount: share.amount / localPerAnchor,
        role: "primary",
      })),
      // The scheme's own receipt booked this money into the same sink.
      {
        account: accountId("sink", "pension_transfer", currency),
        amount: -paidAnchor * localPerAnchor,
        currencyCode: currency,
        anchorAmount: -paidAnchor,
        role: "contra",
      },
    ],
  });
}
