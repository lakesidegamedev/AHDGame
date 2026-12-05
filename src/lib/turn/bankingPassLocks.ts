import type { Db, ObjectId } from "mongodb";
import type { Corporation, BankCharter } from "@/lib/db/types";
import type { BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getBankId } from "@/lib/centralBank/helpers";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";

export type PreloadedDepositor = {
  _id: ObjectId;
  name?: string;
  currencyBalances?: { savings?: Partial<Record<CurrencyCode, number>> };
};

/**
 * Lock keys AND preloaded depositor rows for each deposit taker's pass.
 * Reuses the single batched `characters` query that computes lock keys so
 * `processOneBank` does not scan `characters` once per bank.
 */
export async function loadBankPassLocksAndDepositors(
  db: Db,
  turn: number,
  depositTakers: readonly {
    corp: Pick<Corporation, "_id">;
    charter: Pick<BankCharter, "currency">;
  }[]
): Promise<{
  lockKeysByBank: Map<string, string[]>;
  depositorsByBankKey: Map<string, PreloadedDepositor[]>;
  namedLoansByBank: Map<string, BankLoan[]>;
}> {
  const keys = new Map<string, string[]>();
  const depositorsByBankKey = new Map<string, PreloadedDepositor[]>();
  const namedLoansByBank = new Map<string, BankLoan[]>();
  const bankIdsByCurrency = new Map<string, string[]>();
  for (const { corp, charter } of depositTakers) {
    const currency = charter.currency as CurrencyCode;
    const bankId = corp._id.toString();
    keys.set(bankId, [
      `corporations:${bankId}`,
      `centralBanks:${getBankId(getCountryIdForCurrency(currency))}`,
      `depositInsuranceFunds:${currency}`,
    ]);
    depositorsByBankKey.set(`${currency}:${bankId}`, []);
    bankIdsByCurrency.set(currency, [...(bankIdsByCurrency.get(currency) ?? []), bankId]);
  }
  if (!depositTakers.length) return { lockKeysByBank: keys, depositorsByBankKey, namedLoansByBank };
  const [depositors, loans] = await Promise.all([
    charactersCollection(db)
      .find(
        {
          $or: [...bankIdsByCurrency].map(([currency, ids]) => ({
            [`currencyBalances.savingsHolder.${currency}`]: { $in: ids },
          })),
        },
        {
          projection: {
            _id: 1,
            name: 1,
            "currencyBalances.savingsHolder": 1,
            "currencyBalances.savings": 1,
          },
        }
      )
      .toArray(),
    bankLoansCollection<BankLoan>(db)
      .find({
        bankCorporationId: { $in: depositTakers.map((row) => row.corp._id) },
        borrowerType: { $in: ["character", "corporation"] },
        status: { $in: ["current", "arrears"] },
        lastProcessedTurn: { $ne: turn },
      })
      .toArray(),
  ]);
  for (const depositor of depositors) {
    const holders = (depositor.currencyBalances?.savingsHolder ?? {}) as Record<string, unknown>;
    for (const [currency, bankIdRaw] of Object.entries(holders)) {
      const bankId = String(bankIdRaw);
      keys.get(bankId)?.push(`characters:${depositor._id.toString()}`);
      if (typeof bankIdRaw === "string")
        depositorsByBankKey.get(`${currency}:${bankId}`)?.push(depositor);
    }
  }
  for (const loan of loans) {
    const bankId = String(loan.bankCorporationId);
    const bankLoans = namedLoansByBank.get(bankId) ?? [];
    bankLoans.push(loan);
    namedLoansByBank.set(bankId, bankLoans);
    if (!loan.borrowerId) continue;
    const collection = loan.borrowerType === "character" ? "characters" : "corporations";
    keys.get(bankId)?.push(`${collection}:${String(loan.borrowerId)}`);
  }
  return { lockKeysByBank: keys, depositorsByBankKey, namedLoansByBank };
}
