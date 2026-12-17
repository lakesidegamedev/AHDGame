import { runInLanes, KeyedQueue } from "@/lib/turn/settlementLanes";
/** Tax-first corporate cash settlement. Historical journals keep their original recovery path. */
import { createHash } from "node:crypto";
import { ObjectId, type Db, type Document, type AnyBulkWriteOperation } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorpSnapshot } from "./types";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import {
  loadTreasuryCashContext,
  type TreasuryCashContext,
} from "@/lib/nationalization/treasuryLedger";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { planCorporateTaxPriority } from "./rules/corporateTaxPriority";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { producerEconomyAccountsCollection } from "@/lib/db/repositories/producerEconomyAccounts";
const idFor = (value: string) =>
  new ObjectId(createHash("sha256").update(value).digest("hex").slice(0, 24));

export async function settleCorporateTaxPriority(
  db: Db,
  snapshots: readonly CorpSnapshot[],
  turn: number,
  now: Date,
  source: "operating" | "dividend" = "operating",
  preloadedContext?: TreasuryCashContext | null
) {
  if (!snapshots.length) return;
  const context =
    preloadedContext === undefined ? await loadTreasuryCashContext(db, turn) : preloadedContext;
  if (!context?.treasuryCashLedgerEnabled)
    throw new Error("Corporate withholding needs Treasury cash accounting");
  const unique = new Set(snapshots.map((row) => row.corpId.toHexString()));
  if (unique.size !== snapshots.length)
    throw new Error("Duplicate corporate tax settlement target");
  const updateSnapshot = (row: CorpSnapshot, cash: number, operatingReserve: number) => {
    row.operatingCashLedgerOwnedBySettlement = true;
    row.liquidCapital = cash;
    row.liquidCapitalAnchorAfterIncome = cash / row.operatingCashLocalPerAnchor!;
    row.operatingReserveBalanceLocal = operatingReserve;
  };
  const noCurrentTax = (row: CorpSnapshot) => {
    for (const amount of row.federalTaxByCountryAnchor?.values() ?? [])
      if (amount !== 0) return false;
    return true;
  };
  const inactive = new Map<string, CorpSnapshot>();
  for (const row of snapshots) {
    const rate = row.operatingCashLocalPerAnchor;
    if (
      row.operatingCashIncomeLocal === 0 &&
      (row.operatingCashAdjustmentLocal ?? 0) === 0 &&
      row.operatingCashCurrency &&
      rate !== undefined &&
      Number.isFinite(rate) &&
      rate > 0 &&
      noCurrentTax(row) &&
      !row.deferredProducerDistributions?.some((target) => target.amountAnchor !== 0)
    )
      inactive.set(row.corpId.toHexString(), row);
  }
  if (inactive.size) {
    // Pending cash and arrears can change after the sector snapshot.
    const live = await corporationsCollection(db)
      .find(
        { _id: { $in: [...inactive.values()].map((row) => row.corpId) } },
        { projection: taxCashProjection(inactive.values()) }
      )
      .toArray();
    const skipped = new Set<string>();
    for (const corp of live) {
      if (
        !Number.isFinite(corp.liquidCapital) ||
        (corp.pendingOperatingCash ?? 0) !== 0 ||
        Object.values(corp.operatingCashArrearsByCurrency ?? {}).some(
          (amount) => (amount ?? 0) !== 0
        ) ||
        Object.values(corp.federalTaxArrearsAnchorByCountry ?? {}).some(
          (amount) => (amount ?? 0) !== 0
        )
      )
        continue;
      const id = corp._id.toHexString();
      const row = inactive.get(id);
      if (!row) continue;
      updateSnapshot(row, corp.liquidCapital, corp.operatingReserveBalance ?? 0);
      skipped.add(id);
    }
    if (skipped.size) snapshots = snapshots.filter((row) => !skipped.has(row.corpId.toHexString()));
  }
  // Keep small cohorts in one transaction. Larger cohorts group credits for
  // the same Treasury before splitting them into bounded transactions.
  const byCountry = new Map<string, CorpSnapshot[]>();
  if (snapshots.length <= 512) byCountry.set("", [...snapshots]);
  else
    for (const row of snapshots) {
      const country =
        row.federalTaxByCountryAnchor?.keys().next().value ?? row.operatingCashCurrency ?? "";
      const rows = byCountry.get(country);
      if (rows) rows.push(row);
      else byCountry.set(country, [row]);
    }
  const batches: CorpSnapshot[][] = [];
  let largestCohort = 0;
  for (const rows of byCountry.values()) largestCohort = Math.max(largestCohort, rows.length);
  for (let offset = 0; offset < largestCohort; offset += 512)
    for (const rows of byCountry.values())
      if (offset < rows.length) batches.push(rows.slice(offset, offset + 512));
  const queue = new KeyedQueue();
  await runInLanes(batches, 4, async (rows) => {
    const targets = new Set<string>();
    for (const row of rows) {
      for (const [country, amount] of row.federalTaxByCountryAnchor ?? [])
        if (amount > 0) targets.add("treasury:" + country);
      for (const distribution of row.deferredProducerDistributions ?? [])
        if (distribution.amountAnchor > 0) targets.add("wallet:" + distribution.walletId);
    }
    // A prior tax arrear can add an unanticipated Treasury. Mongo retries
    // write conflicts in the transaction with the receipt and cash credits.
    const closing = await queue.run(targets, () =>
      settleCorporateTaxPriorityBatch(db, rows, turn, now, context, source)
    );
    for (const row of rows) {
      const balances = closing.get(row.corpId.toHexString());
      if (balances) updateSnapshot(row, balances.cash, balances.operatingReserve);
    }
  });
}

const TAX_CASH_PROJECTION = {
  liquidCapital: 1,
  pendingOperatingCash: 1,
  operatingCashArrearsByCurrency: 1,
  federalTaxArrearsAnchorByCountry: 1,
} as const;

function taxCashProjection(rows: Iterable<CorpSnapshot>) {
  for (const row of rows) {
    if (
      (row.operatingReserveBalanceLocal ?? 0) > 0 ||
      (row.protectedOperatingLossLimitLocal ?? 0) > 0
    ) {
      return { ...TAX_CASH_PROJECTION, operatingReserveBalance: 1 };
    }
  }
  return TAX_CASH_PROJECTION;
}

async function settleCorporateTaxPriorityBatch(
  db: Db,
  rows: readonly CorpSnapshot[],
  turn: number,
  now: Date,
  context: TreasuryCashContext,
  source: "operating" | "dividend"
) {
  return runRequiredTransaction(
    async (session) => {
      const keys = rows.map(
        (row) =>
          `corporate-tax-priority:${turn}:${row.corpId}${source === "dividend" ? ":dividend" : ""}`
      );
      const prior = await bankMoneyMovesCollection<{ _id: string }>(db)
        .find({ _id: { $in: keys } }, { session, projection: { _id: 1 } })
        .toArray();
      const done = new Set(prior.map((row) => row._id));
      const corporations = await corporationsCollection(db)
        .find(
          { _id: { $in: rows.map((row) => row.corpId) } },
          {
            session,
            projection: taxCashProjection(rows),
          }
        )
        .toArray();
      const byId = new Map<string, (typeof corporations)[number]>();
      const closing = new Map<string, { cash: number; operatingReserve: number }>();
      for (const corp of corporations) {
        const id = corp._id.toHexString();
        byId.set(id, corp);
        closing.set(id, {
          cash: corp.liquidCapital,
          operatingReserve: corp.operatingReserveBalance ?? 0,
        });
      }
      const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
      const treasury = new Map<string, number>();
      const treasuryMirror = new Map<
        string,
        { amount: number; anchor: number; currency: CurrencyCode }
      >();
      const household = new Map<
        string,
        { amount: number; worldEpoch: string; currency: CurrencyCode }
      >();
      const receipts: Document[] = [];
      const ledger: Document[] = [];
      const treasuryValuations = new Map<string, number>();
      const treasuryPayers = new Map<string, string>();
      for (const [index, row] of rows.entries()) {
        const key = keys[index];
        if (done.has(key)) continue;
        const corp = byId.get(row.corpId.toHexString());
        const rate = row.operatingCashLocalPerAnchor;
        const currency = row.operatingCashCurrency;
        if (!corp || !currency || !rate || !Number.isFinite(row.operatingCashIncomeLocal))
          throw new Error("Corporate tax cash quote unavailable");
        const plan = planCorporateTaxPriority({
          cash: corp.liquidCapital,
          pending: corp.pendingOperatingCash ?? 0,
          netIncome: row.operatingCashIncomeLocal!,
          localPerAnchor: rate,
          currentTax: Object.fromEntries(row.federalTaxByCountryAnchor ?? []),
          priorTax: corp.federalTaxArrearsAnchorByCountry ?? {},
          priorOperating: 0,
          protectedOperatingFunds:
            source === "operating"
              ? Math.min(
                  row.protectedOperatingLossLimitLocal ?? 0,
                  corp.operatingReserveBalance ?? 0
                )
              : 0,
          priorOperatingByCurrency: Object.fromEntries(
            Object.entries(corp.operatingCashArrearsByCurrency ?? {})
              .filter(([, amount]) => amount > 0)
              .map(([code, amount]) => [
                code,
                {
                  amount: amount ?? 0,
                  localPerAnchor:
                    context.rates.get(code as CurrencyCode) ?? (code === currency ? rate : NaN),
                },
              ])
          ),
          distributionRequested: (row.deferredProducerDistributions ?? []).reduce(
            (sum, target) => sum + target.amountAnchor * rate,
            0
          ),
          ...(row.distributionAfterTax ? { distributionAfterTax: true } : {}),
        });
        closing.set(corp._id.toHexString(), {
          cash: plan.cash,
          operatingReserve: (corp.operatingReserveBalance ?? 0) - plan.protectedOperatingPaid,
        });
        const hasTax = (amounts: Readonly<Record<string, number | undefined>>) =>
          Object.values(amounts).some((amount) => (amount ?? 0) > 0);
        if (
          plan.gross === 0 &&
          plan.operatingPaid === 0 &&
          plan.protectedOperatingPaid === 0 &&
          plan.operatingUnpaid === 0 &&
          plan.priorOperatingPaid === 0 &&
          plan.distributionPaid === 0 &&
          !hasTax(plan.currentPaid) &&
          !hasTax(plan.currentUnpaid) &&
          !hasTax(plan.priorTaxPaid) &&
          (corp.pendingOperatingCash ?? 0) === 0 &&
          !hasTax(corp.federalTaxArrearsAnchorByCountry ?? {}) &&
          !hasTax(corp.operatingCashArrearsByCurrency ?? {}) &&
          (row.operatingCashAdjustmentLocal ?? 0) === 0
        )
          continue;
        const inc: Record<string, number> = {
          liquidCapital: plan.cash - corp.liquidCapital,
          pendingOperatingCash: -(corp.pendingOperatingCash ?? 0),
          ["operatingCashArrearsByCurrency." + currency]: plan.operatingUnpaid,
        };
        if (plan.protectedOperatingPaid > 0)
          inc.operatingReserveBalance = -plan.protectedOperatingPaid;
        for (const [code, amount] of Object.entries(plan.priorOperatingPaidByCurrency))
          inc["operatingCashArrearsByCurrency." + code] =
            (inc["operatingCashArrearsByCurrency." + code] ?? 0) - amount;
        const set: Record<string, unknown> = {
          updatedAt: now,
          ["operatingCashArrearsLastTurnByCurrency." + currency]: turn,
        };
        const countries = new Set([
          ...Object.keys(plan.currentUnpaid),
          ...Object.keys(plan.priorTaxPaid),
        ]);
        const change =
          plan.cash -
          corp.liquidCapital -
          (corp.pendingOperatingCash ?? 0) -
          plan.protectedOperatingPaid +
          (row.operatingCashAdjustmentLocal ?? 0);
        const legs: Document[] = [
          {
            account: `corporation:${corp._id}:${currency}`,
            amount: change,
            currencyCode: currency,
            anchorAmount: change / rate,
            role: "primary",
          },
        ];
        const adjustment = row.operatingCashAdjustmentLocal ?? 0;
        if (adjustment !== 0)
          legs.push({
            account: `${adjustment > 0 ? "mint" : "sink"}:advertising_settlement_cash:${currency}`,
            amount: -adjustment,
            currencyCode: currency,
            anchorAmount: -adjustment / rate,
            role: "contra",
          });
        for (const country of countries) {
          inc["federalTaxArrearsAnchorByCountry." + country] =
            (plan.currentUnpaid[country] ?? 0) - (plan.priorTaxPaid[country] ?? 0);
          set["federalTaxArrearsLastTurnByCountry." + country] = turn;
          const paid = (plan.currentPaid[country] ?? 0) + (plan.priorTaxPaid[country] ?? 0);
          if (!(paid > 0)) continue;
          const target =
            context.treasuryCurrencies.get(country) ??
            COUNTRY_CURRENCY_MAP[country as CountryId] ??
            currency;
          let targetRate = treasuryValuations.get(country);
          if (targetRate === undefined) {
            targetRate = treasuryAnchorValuation({
              countryId: country,
              currencyCode: target,
              preset: context.preset,
              observedRate: context.rates.get(target),
            }).anchorRate;
            treasuryValuations.set(country, targetRate);
          }
          if (!treasuryPayers.has(country)) treasuryPayers.set(country, key);
          treasury.set(country, (treasury.get(country) ?? 0) + paid * targetRate);
          const mirror = treasuryMirror.get(country) ?? {
            amount: 0,
            anchor: 0,
            currency: target,
          };
          if (mirror.currency !== target) throw new Error("Treasury currency changed in batch");
          mirror.amount += paid * targetRate;
          mirror.anchor += paid;
          treasuryMirror.set(country, mirror);
          legs.push({
            account: `government_cash:${country}:${target}`,
            amount: paid * targetRate,
            currencyCode: target,
            anchorAmount: paid,
            role: "primary",
          });
        }
        const requestedDistribution = (row.deferredProducerDistributions ?? []).reduce(
          (sum, target) => sum + target.amountAnchor,
          0
        );
        for (const target of row.deferredProducerDistributions ?? []) {
          if (!(plan.distributionPaid > 0) || !(requestedDistribution > 0)) continue;
          const anchorAmount =
            ((plan.distributionPaid / rate) * target.amountAnchor) / requestedDistribution;
          const amount = anchorAmount * target.localPerAnchor;
          const previous = household.get(target.walletId);
          if (
            previous &&
            (previous.worldEpoch !== target.worldEpoch || previous.currency !== target.currency)
          )
            throw new Error("Corporate distribution wallet changed");
          household.set(target.walletId, {
            amount: (previous?.amount ?? 0) + amount,
            worldEpoch: target.worldEpoch,
            currency: target.currency,
          });
          legs.push({
            account: `economy_wallet:${target.walletId}:${target.currency}`,
            amount,
            currencyCode: target.currency,
            anchorAmount,
            role: "primary",
          });
        }
        if (plan.gross > 0)
          legs.push({
            account: `mint:corporate_${source}_income:` + currency,
            amount: -plan.gross,
            currencyCode: currency,
            anchorAmount: -plan.gross / rate,
            role: "contra",
          });
        const costs = plan.operatingPaid + plan.priorOperatingPaid + plan.protectedOperatingPaid;
        if (costs > 0)
          legs.push({
            account: "sink:corporate_operating_cost:" + currency,
            amount: costs,
            currencyCode: currency,
            anchorAmount: costs / rate,
            role: "contra",
          });
        corpOps.push({
          updateOne: { filter: { _id: corp._id }, update: { $inc: inc, $set: set } },
        });
        receipts.push({
          _id: key,
          kind: "corporate_tax_priority",
          turn,
          status: "applied",
          createdAt: now,
          completedAt: now,
          result: {
            currentPaid: plan.currentPaid,
            currentUnpaid: plan.currentUnpaid,
            priorTaxPaid: plan.priorTaxPaid,
            priorOperatingPaid: plan.priorOperatingPaid,
            cash: plan.cash,
            ...(plan.protectedOperatingPaid > 0 && {
              protectedOperatingPaid: plan.protectedOperatingPaid,
            }),
          },
        });
        ledger.push({
          _id: idFor(key + ":ledger"),
          turn,
          createdAt: now,
          txType: "corp_tax_paid",
          legs,
          balanced: true,
          emitSite: "corporation/corporateTaxPriority",
        });
      }
      for (const [country, mirror] of treasuryMirror) {
        ledger.push({
          _id: idFor(
            `corporate-tax-priority:${turn}:${source}:treasury-mirror:${country}:${treasuryPayers.get(country)}`
          ),
          turn,
          createdAt: now,
          txType: "gov_tax_revenue",
          emitSite: "corporation/corporateTaxPriority:treasuryMirror",
          balanced: true,
          legs: [
            {
              account: `government:${country}:${mirror.currency}`,
              amount: mirror.amount,
              currencyCode: mirror.currency,
              anchorAmount: mirror.anchor,
              role: "primary",
            },
            {
              account: `government_cash:${country}:${mirror.currency}`,
              amount: -mirror.amount,
              currencyCode: mirror.currency,
              anchorAmount: -mirror.anchor,
              role: "contra",
            },
          ],
        });
      }
      if (corpOps.length) {
        const updated = await corporationsCollection(db).bulkWrite(corpOps, {
          session,
          ordered: false,
        });
        if (updated.matchedCount !== corpOps.length)
          throw new Error("Corporate tax payer disappeared");
      }
      const treasuryOps: AnyBulkWriteOperation<Document>[] = [];
      const resetTreasuryOps: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
      for (const [countryId, amount] of treasury) {
        const resetTarget = context.resetTreasuryTargets?.get(countryId);
        if (resetTarget) {
          treasuryOps.push({
            updateOne: {
              filter: { countryId },
              update: {
                $inc: { treasuryBalance: amount },
                $set: { updatedAt: now },
              },
            },
          });
          resetTreasuryOps.push({
            updateOne: {
              filter: resetTarget.filter,
              update: {
                $inc: { cash: amount },
                $set: { updatedAt: now },
              },
            },
          });
        } else {
          treasuryOps.push({
            updateOne: {
              filter: { countryId },
              update: {
                $inc: { treasuryCashLocal: amount, treasuryBalance: amount },
                $set: { updatedAt: now },
              },
            },
          });
        }
      }
      if (household.size) {
        const operations = [...household].map(([id, target]) => ({
          updateOne: {
            filter: {
              _id: id as never,
              worldEpoch: target.worldEpoch,
              currency: target.currency,
            },
            update: { $inc: { cash: target.amount } },
          },
        }));
        const updated = await producerEconomyAccountsCollection<Document>(db).bulkWrite(
          operations,
          { session, ordered: false }
        );
        if (updated.matchedCount !== operations.length)
          throw new Error("Corporate distribution recipient unavailable");
      }
      if (ledger.length)
        await ledgerEntriesCollection<Document>(db).insertMany(ledger, { session, ordered: false });
      if (receipts.length)
        await bankMoneyMovesCollection<Document>(db).bulkWrite(
          receipts.map((document) => ({ insertOne: { document } })),
          { session, ordered: false }
        );
      if (treasuryOps.length) {
        const updated = await federalBudgetCollection<Document>(db).bulkWrite(treasuryOps, {
          session,
          ordered: false,
        });
        if (updated.matchedCount !== treasuryOps.length)
          throw new Error("Corporate tax Treasury unavailable");
      }
      if (resetTreasuryOps.length) {
        const updated = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
          db
        ).bulkWrite(resetTreasuryOps, {
          session,
          ordered: false,
        });
        if (updated.matchedCount !== resetTreasuryOps.length)
          throw new Error("Corporate tax reset Treasury unavailable");
      }
      return closing;
    },
    { client: db.client, timeoutMS: 60000, maxCommitTimeMS: 10000 }
  ).catch((error: unknown) => {
    throw new TurnMustStopError("corporateTaxPriority", error);
  });
}
