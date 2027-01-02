/**
 * Private-bank loans fund character cash or corporation treasuries from the
 * bank vault. originateLoan checks income, existing instalments in the loan
 * currency, charter eligibility and bank lending capacity before disbursement.
 */
import { crossBorderLendingRefusal } from "@/lib/trade/queries/fullEmbargoPairs";
import { afterCommit, unboundDb, withSessionDb } from "@/lib/db/sessionDb";
import { ObjectId, type Db } from "mongodb";
import type { BankLoan } from "@/lib/db/types/bank";
import type { Character } from "@/lib/db/types/character";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporationHistory } from "@/lib/db/types/corporationHistory";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { isBlockedBorrower, type ResolveFundConstituents } from "@/lib/banking/blacklist";
import { getActiveLoanDefaultPenaltyUntil } from "@/lib/banking/loanRecourseActions";
import { borrowerCreditFlag, type BorrowerPenaltyFields } from "@/lib/banking/rules/loanRecourse";
import { classifyBorrowerCreditTier } from "@/lib/banking/rules/riskTierPolicy";
import {
  CHARACTER_LOAN_SPREAD_PP,
  CORP_INCOME_AVERAGING_TURNS,
  convertFaceBetweenCurrencies,
  namedLoanPaymentDue,
  remainingLoanTurns,
} from "@/lib/banking/rules/lendingMath";
import {
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import { getGameStateCore } from "@/lib/gameState";
import { estimatePerTurnCurrencyIncomeHomeFace } from "@/lib/lineOfCredit/currencyIncomeEstimate";
import { emitTx } from "@/lib/financialTxLog/emit";
import { isNamedLendingCharter } from "./charterKinds";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { emitBankingAuditEvent } from "@/lib/banking/auditEvents";
import { loadBankingSnapshot } from "@/lib/banking/snapshot";
import { decideBankCommand } from "@/lib/banking/rules/decide";
import type { BorrowerSnapshot } from "@/lib/banking/rules/boundary";
import { reviveObjectIds, settleTransition } from "@/lib/banking/settlementJournal";
import { quoteLoanOrigination } from "@/lib/banking/rules/loanFees";
import { loadCorporateUnderwritingMetrics } from "@/lib/banking/corporateUnderwritingLoader";
import { preDebtServiceCorpIncome } from "@/lib/banking/rules/corporateUnderwriting";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";

import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { leveragedBuyoutDebtRoom } from "@/lib/corporations/rules/leveragedBuyout";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { relatedSbaLender, SBA_STRESS_TERM } from "./rules/sba";
import { loadSbaOffer } from "./sbaOffer";
export { CHARACTER_LOAN_SPREAD_PP };

export {
  NPC_LOAN_BOOK_RATE_REFERENCE_PERCENT,
  NPC_LOAN_BOOK_RATE_SENSITIVITY,
  NPC_LOAN_BOOK_VOLUME_FACTOR_MIN,
  NPC_LOAN_BOOK_VOLUME_FACTOR_MAX,
  NPC_LOAN_BOOK_DEFAULT_BASE_PERCENT,
  NPC_LOAN_BOOK_DEFAULT_RATE_REFERENCE_PERCENT,
  NPC_LOAN_BOOK_DEFAULT_SENSITIVITY,
  NPC_LOAN_BOOK_DEFAULT_MIN_PERCENT,
  NPC_LOAN_BOOK_DEFAULT_MAX_PERCENT,
  computeNpcLoanBook,
  applyLoanPayment,
  markLoanDefaulted,
  namedLoanHeadroom,
  type NpcLoanBook,
} from "@/lib/banking/rules/loans";

export type LoanBorrower = {
  type: "corporation" | "character";
  id: ObjectId;
};

export type LoanCreditDestination = "personalCash" | "corporationLiquidCapital";

export type OriginateLoanResult =
  | {
      ok: true;
      loan: BankLoan;
      /** True when the bank requires approval: the loan is `pending`, no money moved. */
      pending?: boolean;
      creditedTo: { kind: "character" | "corporation"; name: string };
    }
  | { ok: false; error: string };

export type BorrowerFacingLoan = {
  id: string;
  bankCorporationId: string;
  bankName: string;
  bankSequentialId: number | null;
  currency: CurrencyCode;
  borrowerType: "character" | "corporation";
  borrowerId: string | null;
  borrowerName: string;
  creditedTo: LoanCreditDestination;
  principal: number;
  originationFee?: number;
  outstanding: number;
  unpaidInterest?: number;
  arrearsTurns?: number;
  ratePercent: number;
  originatedTurn: number;
  requestedTurn?: number;
  termTurns: number;
  status: BankLoan["status"];
};

export async function buildFundConstituentResolver(
  db: Db,
  fundIds: readonly string[] | undefined
): Promise<ResolveFundConstituents> {
  if (!fundIds || fundIds.length === 0) {
    return () => [];
  }

  const funds = await indexFundsCollection(db)
    .find({ slug: { $in: [...fundIds] } })
    .project({ slug: 1, targetConstituents: 1 })
    .toArray();

  const bySlug = new Map<string, string[]>();
  for (const fund of funds) {
    const constituents = fund.targetConstituents ?? [];
    bySlug.set(
      fund.slug,
      constituents.map((c: { corporationId: ObjectId }) => c.corporationId.toString())
    );
  }

  return (fundId: string) => bySlug.get(fundId) ?? [];
}

export async function averageCorpIncomePerTurn(
  db: Db,
  corporationId: ObjectId,
  currentTurn: number
): Promise<number> {
  const byId = await averageCorpIncomePerTurnByIds(db, [corporationId], currentTurn);
  return byId.get(corporationId.toString()) ?? 0;
}

/** Batch average per-turn corporate income for multiple corporations in one query. */
export async function averageCorpIncomePerTurnByIds(
  db: Db,
  corporationIds: readonly ObjectId[],
  currentTurn: number
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (corporationIds.length === 0) return result;
  const windowStart = Math.max(1, currentTurn - CORP_INCOME_AVERAGING_TURNS + 1);
  const rows = await corporationHistoryCollection<
    Pick<
      CorporationHistory,
      | "corporationId"
      | "income"
      | "dividendPaidPerTurn"
      | "settledBondCouponIncome"
      | "perTurnBondCouponIncome"
    >
  >(db)
    .find({
      corporationId: { $in: [...corporationIds] },
      turn: { $gte: windowStart, $lte: currentTurn },
    })
    .project({
      corporationId: 1,
      income: 1,
      dividendPaidPerTurn: 1,
      settledBondCouponIncome: 1,
      perTurnBondCouponIncome: 1,
    })
    .toArray();
  const totals = new Map<string, { sum: number; count: number }>();
  for (const row of rows) {
    const key =
      row.corporationId?.toString() ??
      (corporationIds.length === 1 ? corporationIds[0].toString() : undefined);
    if (!key) continue;
    const entry = totals.get(key) ?? { sum: 0, count: 0 };
    entry.sum += preDebtServiceCorpIncome(row);
    entry.count += 1;
    totals.set(key, entry);
  }
  for (const id of corporationIds) {
    const entry = totals.get(id.toString());
    result.set(id.toString(), entry && entry.count > 0 ? Math.max(0, entry.sum / entry.count) : 0);
  }
  return result;
}

export async function committedNamedLoanPaymentPerTurn(
  db: Db,
  borrower: LoanBorrower,
  currentTurn: number,
  currency: CurrencyCode,
  excludeLoanId?: ObjectId
): Promise<number> {
  const filter: Record<string, unknown> = {
    borrowerType: borrower.type,
    borrowerId: borrower.id,
    status: { $in: ["pending", "current", "arrears"] },
  };
  if (excludeLoanId) {
    filter._id = { $ne: excludeLoanId };
  }
  const loans = await bankLoansCollection<
    Pick<
      BankLoan,
      | "outstanding"
      | "ratePercent"
      | "originatedTurn"
      | "termTurns"
      | "currency"
      | "status"
      | "sbaLine"
    >
  >(db)
    .find(filter)
    .project({
      sbaLine: 1,
      outstanding: 1,
      ratePercent: 1,
      originatedTurn: 1,
      termTurns: 1,
      currency: 1,
      status: 1,
    })
    .toArray();
  const rates = loans.some((loan) => loan.currency !== currency)
    ? await loadFxRatesByCurrency(db)
    : new Map<CurrencyCode, number>();
  let sum = 0;
  for (const loan of loans) {
    const remaining = loan.sbaLine
      ? SBA_STRESS_TERM
      : loan.status === "pending"
        ? Math.max(1, loan.termTurns)
        : remainingLoanTurns(loan.originatedTurn, loan.termTurns, currentTurn);
    const payment = namedLoanPaymentDue(loan.outstanding, loan.ratePercent, remaining);
    if (
      loan.currency !== currency &&
      (!((rates.get(loan.currency) ?? 0) > 0) || !((rates.get(currency) ?? 0) > 0))
    ) {
      return Number.POSITIVE_INFINITY;
    }
    sum += convertFaceBetweenCurrencies(
      payment,
      loan.currency,
      currency,
      rates.get(loan.currency) ?? 0,
      rates.get(currency) ?? 0
    );
  }
  return sum;
}

export async function characterIncomeInLoanCurrency(
  db: Db,
  character: Character,
  loanCurrency: CurrencyCode
): Promise<number> {
  const byCurrency = await characterIncomeByLoanCurrencies(db, character, [loanCurrency]);
  return byCurrency[loanCurrency] ?? 0;
}

/** Batch-compute character per-turn income across multiple loan currencies with one gameState/FX read. */
export async function characterIncomeByLoanCurrencies(
  db: Db,
  character: Character,
  loanCurrencies: readonly CurrencyCode[]
): Promise<Partial<Record<CurrencyCode, number>>> {
  if (loanCurrencies.length === 0) return {};
  const gameState = await getGameStateCore(db);
  const rates = await loadFxRatesByCurrency(db);
  const rateMap: Partial<Record<CurrencyCode, number>> = {};
  for (const [code, rate] of rates) rateMap[code] = rate;
  const homeFace = await estimatePerTurnCurrencyIncomeHomeFace(
    db,
    character,
    rateMap,
    gameState ?? undefined
  );
  const home = getHomeCurrency(character, gameState?.preset);
  const homeRate = rates.get(home) ?? 0;
  const out: Partial<Record<CurrencyCode, number>> = {};
  for (const loanCurrency of loanCurrencies) {
    out[loanCurrency] = convertFaceBetweenCurrencies(
      homeFace,
      home,
      loanCurrency,
      homeRate,
      rates.get(loanCurrency) ?? 0
    );
  }
  return out;
}

interface CompanyStanding {
  incomePerTurn: number;
  committedPaymentPerTurn: number;
  debt: number;
}

async function loadCompanyStanding(
  db: Db,
  corporationId: ObjectId,
  currency: CurrencyCode,
  currentTurn: number
): Promise<CompanyStanding | null> {
  const corp = await corporationsCollection(db).findOne({ _id: corporationId });
  if (!corp) return null;
  const own = resolveCorpLiquidCurrencyCode(corp) ?? currency;
  const [localIncome, committed, rates] = await Promise.all([
    averageCorpIncomePerTurn(db, corporationId, currentTurn),
    committedNamedLoanPaymentPerTurn(
      db,
      { type: "corporation", id: corporationId },
      currentTurn,
      currency
    ),
    loadFxRatesByCurrency(db),
  ]);
  const incomePerTurn = convertFaceBetweenCurrencies(
    localIncome,
    own,
    currency,
    rates.get(own) ?? 0,
    rates.get(currency) ?? 0
  );
  const metrics = await loadCorporateUnderwritingMetrics(
    db,
    corp,
    currency,
    currentTurn,
    incomePerTurn
  );
  return {
    incomePerTurn,
    committedPaymentPerTurn: committed + metrics.otherDebtServicePerTurn,
    debt: metrics.existingTotalDebt,
  };
}

/** What a buyer and its target each earn and owe, in the loan currency. */
export async function loadAcquisitionStanding(
  db: Db,
  buyerId: ObjectId,
  targetId: ObjectId,
  currency: CurrencyCode,
  currentTurn: number
): Promise<{ buyer: CompanyStanding; target: CompanyStanding } | null> {
  const [buyer, target] = await Promise.all([
    loadCompanyStanding(db, buyerId, currency, currentTurn),
    loadCompanyStanding(db, targetId, currency, currentTurn),
  ]);
  return buyer && target ? { buyer, target } : null;
}

/**
 * The borrower as the rules see one: income in the loan currency, instalments
 * already committed, blacklist standing, currency match. Loaded once here so
 * the decision is a pure function of the snapshot and this record.
 */
export async function loadBorrowerSnapshot(
  db: Db,
  charter: NonNullable<Corporation["bankCharter"]>,
  currency: CurrencyCode,
  borrower: LoanBorrower,
  currentTurn: number,
  options: {
    excludeLoanId?: ObjectId;
    lender?: Corporation;
    /** Judge the borrower together with the company this loan buys. */
    acquisitionTargetId?: ObjectId;
  } = {}
): Promise<
  | { snapshot: BorrowerSnapshot; name: string; countryId?: string; updatedAt?: Date }
  | { error: string }
> {
  const resolveFunds = await buildFundConstituentResolver(db, charter.blacklist?.indexFundIds);
  if (borrower.type === "character") {
    const character = await charactersCollection(db).findOne({ _id: borrower.id });
    if (!character) return { error: "Borrower character not found" };
    return {
      name: character.name ?? "Borrower",
      countryId: character.countryId,
      updatedAt: character.updatedAt,
      snapshot: {
        type: "character",
        id: borrower.id.toString(),
        incomePerTurn: await characterIncomeInLoanCurrency(db, character, currency),
        committedPaymentPerTurn: await committedNamedLoanPaymentPerTurn(
          db,
          borrower,
          currentTurn,
          currency,
          options.excludeLoanId
        ),
        blocked: isBlockedBorrower(charter, { characterId: borrower.id.toString() }, resolveFunds),
        currencyMatches: true,
        creditTier: classifyBorrowerCreditTier(
          borrowerCreditFlag(character as BorrowerPenaltyFields, currentTurn)
        ),
      },
    };
  }
  const corp = await corporationsCollection(db).findOne({ _id: borrower.id });
  if (!corp) return { error: "Borrower corporation not found" };
  if (options.acquisitionTargetId) {
    const standing = await loadAcquisitionStanding(
      db,
      borrower.id,
      options.acquisitionTargetId,
      currency,
      currentTurn
    );
    if (!standing) return { error: "Target corporation not found" };
    const { buyer, target } = standing;
    const incomePerTurn = buyer.incomePerTurn + target.incomePerTurn;
    return {
      name: corp.name ?? "Borrower",
      countryId: corp.countryId,
      updatedAt: corp.updatedAt,
      snapshot: {
        type: "corporation",
        id: borrower.id.toString(),
        incomePerTurn,
        committedPaymentPerTurn: buyer.committedPaymentPerTurn + target.committedPaymentPerTurn,
        blocked: isBlockedBorrower(
          charter,
          { corporationId: borrower.id.toString() },
          resolveFunds
        ),
        currencyMatches: resolveCorpLiquidCurrencyCode(corp) === currency,
        ...(corp.creditRatingSnapshot ? { creditRating: corp.creditRatingSnapshot } : {}),
        creditTier: classifyBorrowerCreditTier(
          borrowerCreditFlag(corp as BorrowerPenaltyFields, currentTurn)
        ),
        equityCap: leveragedBuyoutDebtRoom(
          incomePerTurn * TURNS_PER_YEAR,
          buyer.debt + target.debt
        ),
      },
    };
  }
  const [incomePerTurn, namedLoanCommitted] = await Promise.all([
    averageCorpIncomePerTurn(db, borrower.id, currentTurn),
    committedNamedLoanPaymentPerTurn(db, borrower, currentTurn, currency, options.excludeLoanId),
  ]);
  const underwriting = await loadCorporateUnderwritingMetrics(
    db,
    corp,
    currency,
    currentTurn,
    incomePerTurn,
    options.excludeLoanId
  );
  const sba =
    options.lender && relatedSbaLender(corp, options.lender)
      ? undefined
      : await loadSbaOffer(db, corp, currency, currentTurn);
  const smallBusinessRateSubsidyPp = sba?.relief;
  const smallBusinessCreditMultiplier = sba?.multiplier;
  return {
    name: corp.name ?? "Borrower",
    countryId: corp.countryId,
    updatedAt: corp.updatedAt,
    snapshot: {
      type: "corporation",
      id: borrower.id.toString(),
      incomePerTurn,
      committedPaymentPerTurn: namedLoanCommitted + underwriting.otherDebtServicePerTurn,
      blocked: isBlockedBorrower(charter, { corporationId: borrower.id.toString() }, resolveFunds),
      currencyMatches: resolveCorpLiquidCurrencyCode(corp) === currency,
      ...(corp.creditRatingSnapshot ? { creditRating: corp.creditRatingSnapshot } : {}),
      creditTier: classifyBorrowerCreditTier(
        borrowerCreditFlag(corp as BorrowerPenaltyFields, currentTurn)
      ),
      equityCap: underwriting.equityCap,
      ...(sba ? { sba } : {}),
      ...(smallBusinessRateSubsidyPp ? { smallBusinessRateSubsidyPp } : {}),
      ...(smallBusinessCreditMultiplier && smallBusinessCreditMultiplier > 1
        ? { smallBusinessCreditMultiplier }
        : {}),
    },
  };
}

class LoanSettlementRejected extends Error {
  constructor(
    message: string,
    readonly report: (error: string) => OriginateLoanResult
  ) {
    super(message);
  }
}

/** Admit and settle a named loan against the borrower's aggregate commitments. */
export async function originateLoan(
  db: Db,
  bankCorporationId: ObjectId,
  borrower: LoanBorrower,
  principal: number,
  termTurns: number,
  options: { acquisitionTargetId?: ObjectId } = {}
): Promise<OriginateLoanResult> {
  const loanId = new ObjectId();
  try {
    return await withSessionDb(db, (transactionDb) =>
      originateLoanInTransaction(
        transactionDb,
        bankCorporationId,
        borrower,
        principal,
        termTurns,
        loanId,
        options
      )
    );
  } catch (error) {
    if (error instanceof LoanSettlementRejected) return error.report(error.message);
    throw error;
  }
}

async function originateLoanInTransaction(
  db: Db,
  bankCorporationId: ObjectId,
  borrower: LoanBorrower,
  principal: number,
  termTurns: number,
  loanId: ObjectId,
  options: { acquisitionTargetId?: ObjectId }
): Promise<OriginateLoanResult> {
  const loaded = await loadBankingSnapshot(db, bankCorporationId);
  if (!loaded) return { ok: false, error: "Bank corporation not found" };
  const { snapshot, corporation: bankCorp } = loaded;
  const turn = snapshot.turn;

  const reportRejection = (error: string): OriginateLoanResult => {
    emitBankingAuditEvent(
      {
        kind: "loan.originated",
        command: "bank.loan.originate",
        turn,
        outcome: "rejected",
        reason: error,
        currency: snapshot.currency,
        bankId: bankCorporationId.toString(),
        amount: principal,
        meta: { borrowerType: borrower.type, termTurns },
      },
      unboundDb(db)
    );
    return { ok: false, error };
  };

  const reject = async (error: string): Promise<OriginateLoanResult> => {
    await afterCommit(db, () => reportRejection(error));
    return { ok: false, error };
  };

  if (!snapshot.policy.privateBanking) return reject("Private banking is not enabled");
  if (!Number.isFinite(principal) || principal <= 0) {
    return reject("Principal must be a positive number");
  }
  if (
    !Number.isFinite(termTurns) ||
    termTurns < 4 ||
    termTurns > 120 ||
    !Number.isInteger(termTurns)
  ) {
    return reject("termTurns must be an integer from 4 to 120");
  }
  if (borrower.type === "corporation" && borrower.id.equals(bankCorporationId)) {
    return reject("A bank cannot lend to itself");
  }
  const charter = bankCorp.bankCharter;
  if (!isNamedLendingCharter(charter)) return reject("Corporation has no active bank charter");
  if (borrower.type === "character" && !charterMay(charter, "namedCharacterLending")) {
    return reject("An investment charter lends to corporations, not to individuals");
  }

  const currency = snapshot.currency as CurrencyCode;
  const loadedBorrower = await loadBorrowerSnapshot(db, charter, currency, borrower, turn, {
    lender: bankCorp,
    ...options,
  });
  if ("error" in loadedBorrower) return reject(loadedBorrower.error);
  const sanctioned = await crossBorderLendingRefusal(
    db,
    bankCorp.countryId,
    loadedBorrower.countryId,
    turn
  );
  if (sanctioned) return reject(sanctioned);
  if (loadedBorrower.snapshot.blocked) return reject("Borrower is on the bank's blacklist");
  const penaltyUntil = await getActiveLoanDefaultPenaltyUntil(db, borrower.type, borrower.id, turn);
  if (penaltyUntil !== null) {
    return reject(
      `Borrower has an active loan default penalty until turn ${penaltyUntil}. Settle the defaulted loan to clear it.`
    );
  }
  if (!loadedBorrower.snapshot.currencyMatches) {
    const corp = await corporationsCollection(db).findOne(
      { _id: borrower.id },
      { projection: { liquidCurrencyCode: 1, countryId: 1 } }
    );
    const corpCurrency = corp ? resolveCorpLiquidCurrencyCode(corp) : undefined;
    return reject(
      `Loan currency ${currency} does not match corporation treasury currency ${corpCurrency ?? "unknown"}`
    );
  }

  const decision = decideBankCommand(
    snapshot,
    {
      type: "originate_named_loan",
      loanId: loanId.toHexString(),
      borrower: loadedBorrower.snapshot,
      principal,
      termTurns,
    },
    { commandId: loanId.toHexString() }
  );
  if (!decision.allowed) return reject(decision.message);

  // Every lender writes the same borrower document before publishing its loan.
  // A concurrent admission invalidates this snapshot and Mongo retries the decision.
  const updatedAt = new Date(Math.max(Date.now(), (loadedBorrower.updatedAt?.getTime() ?? 0) + 1));
  const target = { _id: borrower.id };
  const update = { $set: { updatedAt } };
  const locked =
    borrower.type === "character"
      ? await charactersCollection(db).updateOne(target, update)
      : await corporationsCollection(db).updateOne(target, update);
  if (locked.matchedCount !== 1) return reject("Borrower is no longer available");

  const settled = await settleTransition(db, decision.transition);
  if (settled.status === "rejected" || settled.status === "partial" || settled.error) {
    throw new LoanSettlementRejected(
      settled.status === "partial" && settled.appliedLegs.length === 0
        ? "Failed to update bank loan book"
        : (settled.error ?? "Failed to write loan document"),
      reportRejection
    );
  }

  const loan = reviveObjectIds(decision.transition.projections[0].insert) as unknown as BankLoan;
  const pending = loan.status === "pending";

  if (!pending) {
    // The ledger row for the proceeds. The bank is the counterparty: this is
    // a transfer from its vault, which is what the guarded debit just did.
    await emitTx(db, {
      type: "bank_loan_origination",
      turn,
      createdAt: new Date(),
      ...(borrower.type === "character"
        ? {
            subjectType: "character" as const,
            subjectId: borrower.id,
            subjectName: loadedBorrower.name,
          }
        : {
            subjectType: "corporation" as const,
            subjectId: borrower.id,
            subjectName: loadedBorrower.name,
          }),
      amount: quoteLoanOrigination(principal, currency, loan.originationFee ?? 0).proceeds,
      currencyCode: currency,
      counterpartyType: "corporation",
      counterpartyId: bankCorporationId,
      counterpartyName: bankCorp.name,
      meta: {
        loanId: loanId.toString(),
        principal,
        originationFee: loan.originationFee ?? 0,
        bankCorporationId: bankCorporationId.toString(),
        ratePercent: loan.ratePercent,
        termTurns: loan.termTurns,
        settlementId: decision.transition.key,
      },
    });
  }

  await afterCommit(db, () =>
    emitBankingAuditEvent(
      {
        ...decision.transition.event,
        turn,
        outcome: "ok",
        currency,
        bankId: bankCorporationId.toString(),
        settlementId: decision.transition.key,
      },
      unboundDb(db)
    )
  );

  return {
    ok: true,
    loan,
    ...(pending ? { pending: true } : {}),
    creditedTo: { kind: borrower.type, name: loadedBorrower.name },
  };
}

/**
 * Open named loans where this character (or a corporation they lead) is the
 * borrower. The lending bank's console is the only other loan list, so without
 * this the borrower has no confirmation that proceeds landed.
 */
export async function listBorrowerFacingLoans(
  db: Db,
  params: {
    characterId: ObjectId;
    characterName: string;
    corporations: ReadonlyArray<{ id: ObjectId; name: string }>;
  }
): Promise<BorrowerFacingLoan[]> {
  const corpIds = params.corporations.map((c) => c.id);
  const borrowerClause: Array<Record<string, unknown>> = [
    { borrowerType: "character", borrowerId: params.characterId },
  ];
  if (corpIds.length > 0) {
    borrowerClause.push({ borrowerType: "corporation", borrowerId: { $in: corpIds } });
  }

  const loans = await bankLoansCollection(db)
    .find({
      status: { $in: ["pending", "current", "arrears", "defaulted"] },
      sbaLine: { $ne: true },
      $or: borrowerClause,
    })
    .sort({ originatedTurn: -1 })
    .limit(50)
    .toArray();

  if (loans.length === 0) return [];

  const bankIds = [...new Set(loans.map((loan) => loan.bankCorporationId.toString()))].map(
    (id) => new ObjectId(id)
  );
  const banks = await corporationsCollection<Pick<Corporation, "_id" | "name" | "sequentialId">>(db)
    .find({ _id: { $in: bankIds } })
    .project({ _id: 1, name: 1, sequentialId: 1 })
    .toArray();
  const bankById = new Map(banks.map((bank) => [bank._id.toString(), bank]));
  const corpNameById = new Map(params.corporations.map((corp) => [corp.id.toString(), corp.name]));

  return loans.map((loan) => {
    const bank = bankById.get(loan.bankCorporationId.toString());
    const isCharacter = loan.borrowerType === "character";
    return {
      id: loan._id.toString(),
      bankCorporationId: loan.bankCorporationId.toString(),
      bankName: bank?.name ?? "Private bank",
      bankSequentialId: bank?.sequentialId ?? null,
      currency: loan.currency,
      borrowerType: isCharacter ? "character" : "corporation",
      borrowerId: loan.borrowerId?.toString() ?? null,
      borrowerName: isCharacter
        ? params.characterName
        : (corpNameById.get(loan.borrowerId?.toString() ?? "") ?? "Corporation"),
      creditedTo: isCharacter ? "personalCash" : "corporationLiquidCapital",
      principal: loan.principal,
      ...(loan.originationFee === undefined ? {} : { originationFee: loan.originationFee }),
      outstanding: loan.outstanding,
      ...(loan.unpaidInterest ? { unpaidInterest: loan.unpaidInterest } : {}),
      ...(loan.arrearsTurns ? { arrearsTurns: loan.arrearsTurns } : {}),
      ratePercent: loan.ratePercent,
      originatedTurn: loan.originatedTurn,
      ...(loan.requestedTurn === undefined ? {} : { requestedTurn: loan.requestedTurn }),
      termTurns: loan.termTurns,
      status: loan.status,
    };
  });
}
