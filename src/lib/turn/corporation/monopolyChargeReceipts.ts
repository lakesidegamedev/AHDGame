/** Pays the part of the monopoly charge that rivals did not receive into each Treasury. */
import { createHash } from "node:crypto";
import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import {
  monopolyChargeReceipts,
  type MonopolyChargeTotals,
} from "@/lib/corporations/rules/monopolyChargeReceipts";
import { marketPowerPressure } from "@/lib/corporations/rules/marketPowerApproval";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { accountId } from "@/lib/ledger/accounts";
import type { TreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";

const REASON = "monopoly_charge";

export async function settleMonopolyChargeReceipts(
  db: Db,
  totals: MonopolyChargeTotals,
  turn: number,
  now: Date,
  context: TreasuryCashContext
): Promise<Map<string, number>> {
  const receipts = monopolyChargeReceipts(totals);
  const resetTargets = context.resetTreasuryTargets ?? (await loadResetTreasuryCashTargets(db));
  const key = `monopoly-charge:${turn}`;
  return runRequiredTransaction(
    async (session) => {
      const credited = new Map<string, number>();
      const moves = bankMoneyMovesCollection<Document & { _id: string }>(db);
      if (await moves.findOne({ _id: key }, { session, projection: { _id: 1 } })) return credited;

      const budgets = await federalBudgetCollection(db)
        .find(
          { countryId: { $in: [...receipts.keys()] as CountryId[] } },
          { session, projection: { countryId: 1 } }
        )
        .toArray();
      const budgetOps: AnyBulkWriteOperation<Document>[] = [];
      const resetOps: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
      const ledger: Document[] = [];
      for (const { countryId } of budgets) {
        const anchor = receipts.get(countryId) ?? 0;
        const currency =
          context.treasuryCurrencies.get(countryId) ?? COUNTRY_CURRENCY_MAP[countryId as CountryId];
        if (!(anchor > 0) || !currency) continue;
        const amount =
          anchor *
          treasuryAnchorValuation({
            countryId,
            currencyCode: currency,
            preset: context.preset,
            observedRate: context.rates.get(currency),
          }).anchorRate;
        const resetTarget = resetTargets?.get(countryId);
        budgetOps.push({
          updateOne: {
            filter: { countryId },
            update: {
              $inc: {
                treasuryBalance: amount,
                ...(resetTarget ? {} : { treasuryCashLocal: amount }),
              },
              $set: { monopolyChargeReceiptsLocal: amount, updatedAt: now },
            },
          },
        });
        if (resetTarget)
          resetOps.push({
            updateOne: {
              filter: resetTarget.filter,
              update: { $inc: { cash: amount }, $set: { updatedAt: now } },
            },
          });
        // The charge left the companies as an operating deduction, so the
        // treasury's receipt draws on the same sink rather than on a new mint.
        const sink = accountId("sink", "corporate_operating_cost", currency);
        const entry = (suffix: string, primary: string, contra: string, txType: string) => ({
          _id: new ObjectId(
            createHash("sha256").update(`${key}:${countryId}:${suffix}`).digest("hex").slice(0, 24)
          ),
          turn,
          createdAt: now,
          txType,
          balanced: true,
          emitSite: `corporation/${REASON}`,
          legs: [
            {
              account: primary,
              amount,
              currencyCode: currency,
              anchorAmount: anchor,
              role: "primary",
            },
            {
              account: contra,
              amount: -amount,
              currencyCode: currency,
              anchorAmount: -anchor,
              role: "contra",
            },
          ],
        });
        const cash = `government_cash:${countryId}:${currency}`;
        ledger.push(
          entry("cash", cash, sink, "gov_tax_revenue"),
          entry("mirror", `government:${countryId}:${currency}`, cash, "gov_tax_revenue")
        );
        credited.set(countryId, amount);
      }
      for (const [countryId, pressure] of marketPowerPressure(totals))
        budgetOps.push({
          updateOne: {
            filter: { countryId },
            update: { $set: { marketPowerPressure: pressure } },
          },
        });
      budgetOps.push({
        updateMany: {
          filter: {
            countryId: { $nin: [...credited.keys()] },
            monopolyChargeReceiptsLocal: { $gt: 0 },
          },
          update: { $set: { monopolyChargeReceiptsLocal: 0 } },
        },
      });
      await federalBudgetCollection<Document>(db).bulkWrite(budgetOps, { session, ordered: false });
      if (resetOps.length) {
        const updated = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
          db
        ).bulkWrite(resetOps, { session, ordered: false });
        if (updated.matchedCount !== resetOps.length)
          throw new Error("Monopoly charge Treasury unavailable");
      }
      if (ledger.length)
        await ledgerEntriesCollection<Document>(db).insertMany(ledger, { session, ordered: false });
      await moves.insertOne(
        {
          _id: key,
          kind: REASON,
          turn,
          status: "applied",
          createdAt: now,
          completedAt: now,
          result: { creditedLocal: Object.fromEntries(credited) },
        },
        { session }
      );
      return credited;
    },
    { client: db.client, timeoutMS: 30_000 }
  );
}
