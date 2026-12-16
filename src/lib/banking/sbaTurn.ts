import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CountryId } from "@/lib/constants/countries";
import { getBankId } from "@/lib/centralBank/helpers";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getMechanicalLawLevelsByCountry } from "@/lib/mechanicalLaws/levels";
import { smallBusinessLoanSubsidyPpForLevel } from "@/lib/mechanicalLaws/rules";
import { loadTreasuryCashContext } from "@/lib/nationalization/treasuryLedger";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import {
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { sbaPayment, sbaRates } from "./rules/sba";
import { sbaMarkets } from "./sbaOffer";

export async function serviceSba(db: Db, turn: number) {
  const query = {
    $or: [
      { sbaDue: { $gt: 0 } },
      {
        sbaLine: true,
        outstanding: { $gt: 0 },
        lastProcessedTurn: { $ne: turn },
        originatedTurn: { $lt: turn },
      },
    ],
  };
  const pending = await bankLoansCollection(db)
    .find(query, { projection: { sbaCountry: 1 } })
    .toArray();
  if (!pending.some((l) => l.sbaCountry)) return;
  await withSessionDb(db, async (tx) => {
    const rows = await bankLoansCollection(tx).find(query).toArray();
    const lines = rows.filter((l) => l.sbaLine && l.borrowerId && l.sbaCountry);
    const claims = rows.filter((l) => !l.sbaLine && l.sbaCountry && (l.sbaDue ?? 0) > 0);
    const ids = rows.map((l) => (l.sbaLine ? l._id : l.bankCorporationId));
    const companies = await corporationsCollection(tx)
      .find(
        { _id: { $in: ids } },
        {
          projection: {
            ceoType: 1,
            caretakerCeo: 1,
            liquidCapital: 1,
            liquidCurrencyCode: 1,
            countryId: 1,
            name: 1,
            "bankCharter.charteredTurn": 1,
            "bankCharter.status": 1,
            "bankCharter.currency": 1,
          },
        }
      )
      .toArray();
    const byId = new Map(companies.map((c) => [String(c._id), c]));
    const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
    const loanOps: AnyBulkWriteOperation<BankLoan>[] = [];
    const entries: TxInput[] = [];
    if (lines.length) {
      const markets = await sbaMarkets(tx, turn, [...new Set(lines.map((l) => l.currency))]);
      const policies = await getMechanicalLawLevelsByCountry(
        tx,
        lines.map((l) => l.sbaCountry as CountryId)
      );
      const fx = companies.some((c) => c.ceoType === "npp")
        ? await loadFxRatesByCurrency(tx)
        : undefined;
      const principal = new Map<string, number>();
      const interest = new Map<string, number>();
      for (const l of lines) {
        const c = byId.get(String(l._id));
        if (!c || resolveCorpLiquidCurrencyCode(c) !== l.currency) continue;
        const level = policies.get(l.sbaCountry as CountryId)?.smallBusinessLending ?? 0;
        const next = sbaRates(
          markets.get(l.currency)!,
          smallBusinessLoanSubsidyPpForLevel(level)
        ).line;
        const paid = sbaPayment(
          l.outstanding,
          l.unpaidInterest ?? 0,
          c.liquidCapital ?? 0,
          l.ratePercent,
          l.arrearsTurns ?? 0,
          true,
          c.ceoType === "npp" && !c.caretakerCeo
            ? 2 * getNppCashFloorAnchor(undefined, 1) * (fx?.get(l.currency) ?? Infinity)
            : Infinity
        );
        const { unpaidInterest, arrearsTurns, status } = paid;
        loanOps.push({
          updateOne: {
            filter: { _id: l._id },
            update: {
              $set: {
                outstanding: paid.outstanding,
                unpaidInterest,
                arrearsTurns,
                status,
                ratePercent: next,
                lastProcessedTurn: turn,
              },
              $inc: { sbaVersion: 1 },
            },
          },
        });
        if (!paid.interest && !paid.principal) continue;
        const key = getBankId(getCountryIdForCurrency(l.currency));
        principal.set(key, (principal.get(key) ?? 0) + paid.principal);
        interest.set(key, (interest.get(key) ?? 0) + paid.interest);
        corpOps.push({
          updateOne: {
            filter: { _id: c._id },
            update: {
              $inc: {
                liquidCapital: -paid.interest - paid.principal,
                [`bankLoanInterestPaidByTurn.${turn}`]: paid.interest,
              },
              $set: { [`bankLoanInterestCurrencyByTurn.${turn}`]: l.currency },
            },
          },
        });
        entries.push({
          type: "bank_loan_repayment",
          subjectType: "corporation",
          subjectId: c._id,
          subjectName: c.name,
          amount: -paid.interest - paid.principal,
          currencyCode: l.currency,
          turn,
          createdAt: new Date(),
          counterpartyName: "Central bank SBA interest",
          meta: { interest: paid.interest, principal: paid.principal },
        });
      }
      if (interest.size) {
        const result = await centralBanksCollection(tx).bulkWrite(
          [...interest].map(([_id, amount]) => ({
            updateOne: {
              filter: { _id },
              update: {
                $inc: {
                  sbaOutstanding: -(principal.get(_id) ?? 0),
                  reserveBalance: amount,
                  sbaInterestReceived: amount,
                },
              },
            },
          }))
        );
        if (result.matchedCount !== interest.size)
          throw new Error("Missing SBA currency authority");
      }
    }
    if (claims.length) {
      const cash = await loadTreasuryCashContext(tx, turn);
      const countries = claims.map((l) => l.sbaCountry as CountryId);
      const budgets = await federalBudgetCollection(tx)
        .find(
          { countryId: { $in: countries } },
          { projection: { countryId: 1, treasuryCashLocal: 1 } }
        )
        .toArray();
      const funded = cash?.treasuryCashLedgerEnabled;
      const debits = new Map<string, number>();
      for (const l of claims) {
        const bank = byId.get(String(l.bankCorporationId));
        const charter = bank?.bankCharter;
        const country = l.sbaCountry!;
        const budget = budgets.find((b) => b.countryId === country);
        if (
          !budget ||
          !bank ||
          !charter ||
          charter.status !== "active" ||
          charter.charteredTurn !== l.charteredTurn ||
          charter.currency !== l.currency
        )
          continue;
        const total = (debits.get(country) ?? 0) + l.sbaDue!;
        if (
          funded &&
          (cash.treasuryCurrencies.get(country) !== l.currency ||
            total >
              (cash.resetTreasuryTargets?.get(country)?.cashLocal ?? budget.treasuryCashLocal ?? 0))
        )
          continue;
        debits.set(country, total);
        const amount = l.sbaDue!;
        loanOps.push({
          updateOne: {
            filter: { _id: l._id },
            update: {
              $inc: { sbaPaid: amount },
              $set: { sbaDue: 0, sbaLastPaymentTurn: turn, sbaLastPayment: amount },
            },
          },
        });
        corpOps.push({
          updateOne: {
            filter: { _id: bank._id },
            update: {
              $inc: {
                "bankCharter.cashReserves": amount,
                "bankCharter.lastBankingLoanInterest": amount,
                "bankCharter.lastBankingIncome": amount,
              },
            },
          },
        });
        entries.push({
          type: "bank_loan_repayment",
          subjectType: "corporation",
          subjectId: bank._id,
          subjectName: bank.name,
          amount,
          currencyCode: l.currency,
          turn,
          createdAt: new Date(),
          counterpartyName: "SBA interest subsidy",
          meta: { country, loanId: String(l._id) },
        });
      }
      if (debits.size) {
        const resets = [...debits].flatMap(([country, amount]) => {
          const target = cash?.resetTreasuryTargets?.get(country);
          return funded && target
            ? [{ updateOne: { filter: target.filter, update: { $inc: { cash: -amount } } } }]
            : [];
        });
        if (resets.length) {
          const result = await resetNationalTreasuriesCollection<{ _id: string; cash: number }>(
            tx
          ).bulkWrite(resets);
          if (result.matchedCount !== resets.length) throw new Error("Missing funded SBA treasury");
        }
        await federalBudgetCollection(tx).bulkWrite(
          [...debits].map(([country, amount]) => ({
            updateOne: {
              filter: { countryId: country as CountryId },
              update: {
                $inc: {
                  treasuryBalance: -amount,
                  sbaInterestPaid: amount,
                  ...(funded && !cash.resetTreasuryTargets?.has(country)
                    ? { treasuryCashLocal: -amount }
                    : {}),
                },
              },
            },
          }))
        );
      }
    }
    if (corpOps.length) await corporationsCollection(tx).bulkWrite(corpOps);
    if (loanOps.length) await bankLoansCollection(tx).bulkWrite(loanOps);
    if (entries.length) await emitTxBulk(tx, entries, await loadTxThresholds(tx));
  });
}
