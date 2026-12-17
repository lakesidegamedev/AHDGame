import type { Db, ObjectId } from "mongodb";
import type { Corporation, BankCharter, Character } from "@/lib/db/types";
import type { BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { NAMED_LOAN_SERVICE_FIELDS } from "@/lib/banking/settlementHistory";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export type PreloadedLoanBorrowers = {
  characters: ReadonlyMap<string, Character>;
  corporations: ReadonlyMap<string, Corporation>;
};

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
  }[],
  onDepositorsLoaded?: (depositors: readonly PreloadedDepositor[]) => void
): Promise<{
  bankKeysByBank: Map<string, string[]>;
  borrowerKeysByBank: Map<string, string[]>;
  depositorsByBankKey: Map<string, PreloadedDepositor[]>;
  namedLoansByBank: Map<string, BankLoan[]>;
  loanBorrowers: PreloadedLoanBorrowers;
}> {
  const bankKeysByBank = new Map<string, string[]>();
  const borrowerKeysByBank = new Map<string, string[]>();
  const depositorsByBankKey = new Map<string, PreloadedDepositor[]>();
  const namedLoansByBank = new Map<string, BankLoan[]>();
  const bankIdsByCurrency = new Map<string, string[]>();
  for (const { corp, charter } of depositTakers) {
    const currency = charter.currency as CurrencyCode;
    const bankId = corp._id.toString();
    bankKeysByBank.set(bankId, [`corporations:${bankId}`]);
    borrowerKeysByBank.set(bankId, []);
    depositorsByBankKey.set(`${currency}:${bankId}`, []);
    bankIdsByCurrency.set(currency, [...(bankIdsByCurrency.get(currency) ?? []), bankId]);
  }
  const loanBorrowers: PreloadedLoanBorrowers = { characters: new Map(), corporations: new Map() };
  if (!depositTakers.length)
    return {
      bankKeysByBank,
      borrowerKeysByBank,
      depositorsByBankKey,
      namedLoansByBank,
      loanBorrowers,
    };
  const [depositors, loans] = await Promise.all([
    charactersCollection(db)
      .find(
        {
          $or: [...bankIdsByCurrency].map(([currency, ids]) => ({
            [`currencyBalances.savingsHolder.${currency}`]: { $in: ids },
          })),
        },
        {
          batchSize: 2_000,
          projection: {
            _id: 1,
            name: 1,
            "currencyBalances.savingsHolder": 1,
            "currencyBalances.savings": 1,
          },
        }
      )
      .toArray()
      .then((rows) => {
        onDepositorsLoaded?.(rows);
        return rows;
      }),
    bankLoansCollection<BankLoan>(db)
      .find(
        {
          bankCorporationId: { $in: depositTakers.map((row) => row.corp._id) },
          borrowerType: { $in: ["character", "corporation"] },
          status: { $in: ["current", "arrears"] },
          lastProcessedTurn: { $ne: turn },
        },
        { projection: NAMED_LOAN_SERVICE_FIELDS, batchSize: 4_000 }
      )
      .toArray(),
  ]);
  for (const depositor of depositors) {
    const holders = (depositor.currencyBalances?.savingsHolder ?? {}) as Record<string, unknown>;
    for (const [currency, bankIdRaw] of Object.entries(holders)) {
      const bankId = String(bankIdRaw);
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
    const borrowerId = String(loan.borrowerId);
    const key = `${collection}:${borrowerId}`;
    borrowerKeysByBank.get(bankId)?.push(key);
    // A peer bank's charter and corporate cash share one document and journal revision.
    if (collection === "corporations" && bankKeysByBank.has(borrowerId))
      bankKeysByBank.get(bankId)?.push(key);
  }
  const banksByBorrower = new Map<string, Set<string>>();
  for (const loan of loans) {
    if (!loan.borrowerId) continue;
    const key = `${loan.borrowerType}:${loan.borrowerId}`;
    const banks = banksByBorrower.get(key) ?? new Set<string>();
    banks.add(String(loan.bankCorporationId));
    banksByBorrower.set(key, banks);
  }
  const characterIds = new Map<string, ObjectId>();
  const corporationIds = new Map<string, ObjectId>();
  const bankIds = new Set(depositTakers.map((row) => String(row.corp._id)));
  for (const loan of loans) {
    if (!loan.borrowerId) continue;
    const id = String(loan.borrowerId);
    if ((banksByBorrower.get(`${loan.borrowerType}:${id}`)?.size ?? 0) > 1) continue;
    if (loan.borrowerType === "character") characterIds.set(id, loan.borrowerId);
    if (loan.borrowerType === "corporation" && !bankIds.has(id))
      corporationIds.set(id, loan.borrowerId);
  }
  const [characters, corporations] = await Promise.all([
    characterIds.size
      ? charactersCollection(db)
          .find(
            { _id: { $in: [...characterIds.values()] } },
            { batchSize: 2_000, projection: { name: 1, "currencyBalances.personal": 1 } }
          )
          .toArray()
      : Promise.resolve([]),
    corporationIds.size
      ? corporationsCollection(db)
          .find(
            { _id: { $in: [...corporationIds.values()] } },
            {
              batchSize: 2_000,
              projection: { name: 1, liquidCapital: 1, liquidCurrencyCode: 1, countryId: 1 },
            }
          )
          .toArray()
      : Promise.resolve([]),
  ]);
  loanBorrowers.characters = new Map(characters.map((row) => [String(row._id), row]));
  loanBorrowers.corporations = new Map(corporations.map((row) => [String(row._id), row]));
  return {
    bankKeysByBank,
    borrowerKeysByBank,
    depositorsByBankKey,
    namedLoansByBank,
    loanBorrowers,
  };
}
