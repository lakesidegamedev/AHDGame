import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { isNamedLendingCharter } from "@/lib/banking/charterKinds";
import { charterMay } from "@/lib/banking/rules/capabilities";
import { loadBankingPolicy } from "@/lib/banking/policy";
import { loadAcquisitionStanding, originateLoan } from "@/lib/banking/lending";
import { quoteLoanOrigination } from "@/lib/banking/rules/loanFees";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import type { CountryId } from "@/lib/constants/countries";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import {
  effectiveLboMaxDebtToEbitda,
  evaluateLeveragedBuyout,
  LBO_MAX_DEBT_TO_EBITDA,
  LBO_MIN_BUYER_EQUITY_SHARE,
  LBO_MIN_INTEREST_COVERAGE,
  type LboRejection,
} from "@/lib/corporations/rules/leveragedBuyout";

function refusalMessage(reason: LboRejection, takeoverPremiumOffsetPp = 0): string {
  switch (reason) {
    case "invalid_purchase_price":
      return "There is nothing left to buy, so no loan is needed.";
    case "insufficient_equity_share":
      return `Your company must pay at least ${LBO_MIN_BUYER_EQUITY_SHARE * 100}% of the price from its own cash.`;
    case "leverage_cap_exceeded": {
      const maxLeverage =
        takeoverPremiumOffsetPp === 0
          ? LBO_MAX_DEBT_TO_EBITDA
          : effectiveLboMaxDebtToEbitda(takeoverPremiumOffsetPp);
      return `The two companies together would owe more than ${maxLeverage} times what they earn in a year.`;
    }
    case "insufficient_interest_coverage":
      return `The two companies together must earn at least ${LBO_MIN_INTEREST_COVERAGE} times their yearly interest.`;
  }
}

export interface TakeoverLender {
  id: string;
  name: string;
}

/** Banks that can fund a takeover on the spot, in the buyer's treasury currency. */
export async function loadTakeoverLenders(
  db: Db,
  buyer: Pick<Corporation, "_id" | "countryId" | "liquidCurrencyCode">,
  targetId: ObjectId
): Promise<TakeoverLender[]> {
  const policy = await loadBankingPolicy(db);
  if (!policy.privateBanking) return [];
  const currency = resolveCorpLiquidCurrencyCode(buyer);
  const banks = await corporationsCollection(db)
    .find(
      {
        _id: { $nin: [buyer._id, targetId] },
        "bankCharter.status": "active",
        "bankCharter.currency": currency,
        "bankCharter.requireApproval": { $ne: true },
      },
      { projection: { name: 1, bankCharter: 1 } }
    )
    .sort({ name: 1 })
    .toArray();
  return banks
    .filter(
      ({ bankCharter }) =>
        isNamedLendingCharter(bankCharter) && charterMay(bankCharter, "namedCorporationLending")
    )
    .map((bank) => ({ id: bank._id.toHexString(), name: bank.name }));
}

/**
 * Borrow toward a takeover inside the takeover's own transaction, judged on
 * what both companies earn and owe. Any refusal must fail that transaction, so
 * a loan never outlives the deal it was made for.
 */
export async function financeTakeover(
  db: Db,
  input: {
    buyer: Corporation;
    targetId: ObjectId;
    /** Whole price in the buyer's treasury currency. */
    price: number;
    bankCorporationId: ObjectId;
    principal: number;
    termTurns: number;
    turn: number;
    /** Preloaded target-country takeover premium offset (pp); avoids an extra budget read. */
    takeoverPremiumOffsetPp?: number;
  }
): Promise<{ ok: true; liquidCapital: number; loanId: ObjectId } | { ok: false; error: string }> {
  const { buyer, targetId } = input;
  if (input.bankCorporationId.equals(targetId))
    return { ok: false, error: "The company you are buying cannot lend you the price." };
  const currency = resolveCorpLiquidCurrencyCode(buyer) as CurrencyCode;
  const [standing, targetDoc] = await Promise.all([
    loadAcquisitionStanding(db, buyer._id, targetId, currency, input.turn),
    input.takeoverPremiumOffsetPp === undefined
      ? corporationsCollection(db).findOne({ _id: targetId }, { projection: { countryId: 1 } })
      : Promise.resolve(null),
  ]);
  if (!standing) return { ok: false, error: "The target company is unavailable." };
  let takeoverPremiumOffsetPp = input.takeoverPremiumOffsetPp;
  if (takeoverPremiumOffsetPp === undefined) {
    const budgetCol = federalBudgetCollection(db);
    const targetCountry = (targetDoc?.countryId ?? buyer.countryId) as CountryId;
    const budget =
      typeof budgetCol?.findOne === "function"
        ? await budgetCol.findOne(
            { _id: getNationalBudgetId(targetCountry) },
            { projection: { lawLevers: 1 } }
          )
        : null;
    takeoverPremiumOffsetPp = lawLever(budget?.lawLevers, "takeoverPremiumOffsetPp");
  }
  const originated = await originateLoan(
    db,
    input.bankCorporationId,
    { type: "corporation", id: buyer._id },
    input.principal,
    input.termTurns,
    { acquisitionTargetId: targetId }
  );
  if (!originated.ok) return { ok: false, error: `The bank refused: ${originated.error}` };
  if (originated.pending)
    return { ok: false, error: "This bank approves loans by hand. Choose one that lends at once." };
  const { loan } = originated;
  const { proceeds } = quoteLoanOrigination(input.principal, currency, loan.originationFee ?? 0);
  const decision = evaluateLeveragedBuyout({
    purchasePrice: input.price,
    buyerEquityCash: Math.max(0, input.price - proceeds),
    buyerAnnualEbitda: standing.buyer.incomePerTurn * TURNS_PER_YEAR,
    targetAnnualEbitda: standing.target.incomePerTurn * TURNS_PER_YEAR,
    existingBuyerDebt: standing.buyer.debt,
    existingTargetDebt: standing.target.debt,
    annualInterestRate: loan.ratePercent / 100,
    takeoverPremiumOffsetPp,
  });
  const [reason] = decision.rejectionReasons;
  if (reason) return { ok: false, error: refusalMessage(reason, takeoverPremiumOffsetPp) };
  const funded = await corporationsCollection(db).findOne(
    { _id: buyer._id },
    { projection: { liquidCapital: 1 } }
  );
  if (!funded) return { ok: false, error: "Your company is unavailable." };
  return { ok: true, liquidCapital: funded.liquidCapital ?? 0, loanId: loan._id };
}
