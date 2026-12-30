import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getDefenseAppropriation } from "@/lib/db/collections/defenseAppropriation";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { convertLocal } from "@/lib/internationalOrganizations/organizationFund";
import {
  loadTreasuryCashContext,
  resolveTreasuryCashOptions,
  witnessTreasuryCash,
} from "@/lib/nationalization/treasuryLedger";
import { cashCreditLegTarget, cashDebitLegTarget } from "@/lib/resetFinance/treasuryTarget";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";

export type GovernmentTransferResult =
  { ok: true; debitedLocal: number; creditedLocal: number } | { ok: false; error: string };

/**
 * Move cash from one government to another, converting between their currencies.
 * `amountLocal` is in the payer's currency. A payer that cannot cover it is
 * refused: this is a choice to give, not an obligation that may become debt.
 * Run inside a transaction so both sides land together.
 */
export async function transferBetweenGovernments(
  db: Db,
  input: {
    from: CountryId;
    to: CountryId;
    amountLocal: number;
    destination: "treasury" | "defence";
    key: string;
    turn: number;
  }
): Promise<GovernmentTransferResult> {
  const { from, to, amountLocal: amount } = input;
  const preset = await loadWorldPreset(db);
  const [payer, recipient] = [
    await ensureFederalBudget(db, from, preset),
    await ensureFederalBudget(db, to, preset),
  ];
  if (!payer || !recipient) return { ok: false, error: "One of the two budgets is missing." };
  const toDefence = input.destination === "defence";
  // Seeds the account on a budget that has never opened one, so the credit adds to a real balance.
  if (toDefence) await getDefenseAppropriation(db, to);

  const now = new Date();
  const refused = {
    ok: false as const,
    error: "Your treasury does not hold enough cash for this transfer.",
  };
  const context = await loadTreasuryCashContext(db, input.turn);

  if (context?.treasuryCashLedgerEnabled) {
    const payerCurrency = resolveCountryCurrencyCode(payer) ?? COUNTRY_CURRENCY_MAP[from] ?? "USD";
    const recipientCurrency =
      resolveCountryCurrencyCode(recipient) ?? COUNTRY_CURRENCY_MAP[to] ?? "USD";
    const rateOf = (countryId: CountryId, currencyCode: typeof payerCurrency) =>
      treasuryAnchorValuation({
        countryId,
        currencyCode,
        preset: context.preset,
        observedRate: context.rates.get(currencyCode),
      }).anchorRate;
    const payerRate = rateOf(from, payerCurrency);
    const recipientRate = rateOf(to, recipientCurrency);
    const credited = (amount / payerRate) * recipientRate;
    const source = cashDebitLegTarget(
      context.resetTreasuryTargets,
      from,
      { _id: payer._id },
      amount
    );
    const destination = toDefence
      ? {
          collection: "federalBudget",
          filter: { _id: recipient._id },
          path: "defenseAppropriation.balance",
        }
      : cashCreditLegTarget(context.resetTreasuryTargets, to, { _id: recipient._id }, true);
    const settled = await settleTransition(db, {
      key: `government-transfer:${input.key}`,
      kind: "government_transfer",
      turn: input.turn,
      currency: payerCurrency,
      legs: [
        {
          kind: "debit",
          amount,
          valuation: { currencyCode: payerCurrency, localPerAnchor: payerRate },
          collection: source.collection,
          filter: source.filter,
          path: source.path,
          note: "Fund the transfer from payer Treasury cash",
        },
        {
          kind: "credit",
          amount: credited,
          valuation: { currencyCode: recipientCurrency, localPerAnchor: recipientRate },
          collection: destination.collection,
          filter: destination.filter,
          path: destination.path,
          note: "Deliver the transfer to the recipient government",
        },
      ],
      projections: [
        {
          collection: "federalBudget",
          filter: { _id: payer._id },
          update: { $inc: { treasuryBalance: -amount } },
          note: "Keep payer signed fiscal position as a noncash projection",
        },
        ...(toDefence
          ? []
          : [
              {
                collection: "federalBudget",
                filter: { _id: recipient._id },
                update: { $inc: { treasuryBalance: credited } },
                note: "Keep recipient signed fiscal position as a noncash projection",
              },
            ]),
      ],
      event: {
        kind: "monetary.executed",
        command: "government.transfer",
        amount,
        meta: { sourceCurrency: payerCurrency, destinationCurrency: recipientCurrency },
      },
    });
    if (settled.status === "rejected") return refused;
    if (settled.status !== "applied" && settled.status !== "replayed")
      throw new Error(settled.error ?? "Government transfer is incomplete");
    return { ok: true, debitedLocal: amount, creditedLocal: credited };
  }

  const credited = convertLocal(from, to, amount, preset);
  const budgets = federalBudgetCollection(db);
  const paid = await budgets.updateOne(
    { countryId: from, treasuryBalance: { $gte: amount } },
    { $inc: { treasuryBalance: -amount }, $set: { updatedAt: now } }
  );
  if (paid.modifiedCount !== 1) return refused;
  const received = await budgets.updateOne(
    { countryId: to },
    {
      $inc: toDefence
        ? { "defenseAppropriation.balance": credited }
        : { treasuryBalance: credited },
      $set: { updatedAt: now },
    }
  );
  if (received.matchedCount !== 1) throw new Error(`Transfer to ${to} matched no budget`);
  const ledger = await resolveTreasuryCashOptions(db);
  const site = "budget/governmentTransfer";
  await witnessTreasuryCash(db, ledger, {
    flow: "crisis_aid",
    account: { kind: "government", countryId: from },
    amount: -amount,
    now,
    site,
  });
  if (!toDefence)
    await witnessTreasuryCash(db, ledger, {
      flow: "crisis_aid",
      account: { kind: "government", countryId: to },
      amount: credited,
      now,
      site,
    });
  return { ok: true, debitedLocal: amount, creditedLocal: credited };
}
