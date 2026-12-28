import { ObjectId, type Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import type { Character } from "@/lib/db/types";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import type { ConversionQuoteContext } from "@/lib/currency/euro/quotes";
import type { IncomeCredit } from "@/lib/budget/incomePayout";
import { executeCouponFxWave } from "@/lib/currency/marketMakerCouponWave";
import type { PartialTxEntry } from "./bondTurnLedger";
import { KeyedQueue, runInLanes } from "./settlementLanes";

type Payments = Map<string, Map<CurrencyCode, number>>;

export function bondIncomePayees(regular: Payments, imperial: Payments) {
  return new Map(
    (
      [
        ["characters", regular],
        ["imperialCharacters", imperial],
      ] as const
    ).flatMap(([ownerCollection, amounts]) =>
      [...amounts.keys()].map(
        (id) =>
          [`${ownerCollection}:${id}`, { ownerCollection, characterId: new ObjectId(id) }] as const
      )
    )
  );
}

export function bondIncomeCredits(
  txBondEntries: PartialTxEntry[],
  charPayments: Payments,
  imperialPayments: Payments,
  forexEnabled: boolean
): IncomeCredit[] {
  const couponAmounts = new Map<string, number>();
  for (const row of txBondEntries)
    if (row.type === "bond_coupon" && row.subjectType === "character" && row.subjectId) {
      const key =
        (row.isImperial ? "imperialCharacters:" : "characters:") +
        row.subjectId.toString() +
        ":" +
        row.currencyCode;
      couponAmounts.set(key, (couponAmounts.get(key) ?? 0) + row.amount);
      row.meta = { ...row.meta, incomeTaxAtSource: true };
    }
  const payoutCredits: IncomeCredit[] = [];
  for (const [ownerCollection, payments] of [
    ["characters", charPayments],
    ["imperialCharacters", imperialPayments],
  ] as const)
    for (const [id, amounts] of payments)
      for (const [currency, gross] of amounts) {
        const income = Math.min(
          gross,
          couponAmounts.get(ownerCollection + ":" + id + ":" + currency) ?? 0
        );
        payoutCredits.push({
          characterId: new ObjectId(id),
          ownerCollection,
          currency,
          gross,
          income,
          destination: forexEnabled ? "currencyBalances.personal." + currency : "cashOnHand",
          arrearsExempt: gross - income,
        });
      }
  return payoutCredits;
}

export async function convertBondIncome(
  db: Db,
  turn: number,
  payments: Payments,
  characters: ReadonlyMap<string, Pick<Character, "_id" | "countryId">>,
  quoteContext: ConversionQuoteContext | undefined,
  preset?: string
) {
  type Trade = Parameters<typeof executeCouponFxWave>[1][number];
  const rounds: Map<string, Trade[]>[] = [];
  for (const [id, amounts] of payments) {
    const char = characters.get(id);
    if (!char) continue;
    const toCurrency = getHomeCurrency(char, preset);
    let index = 0;
    for (const [fromCurrency, amount] of amounts) {
      if (fromCurrency === toCurrency || amount <= 0) continue;
      const round = (rounds[index] ??= new Map());
      index++;
      const pair = `${fromCurrency}:${toCurrency}`;
      const rows = round.get(pair) ?? [];
      rows.push({
        characterId: char._id,
        countryId: char.countryId as CountryId,
        fromCurrency,
        toCurrency,
        amount,
        turn,
        quoteContext,
        source: "auto_coupon",
        commandId: `bond-coupon:${turn}:${id}:${fromCurrency}`,
      });
      round.set(pair, rows);
    }
  }
  const locks = new KeyedQueue();
  const settleRound = (round: Map<string, Trade[]>) =>
    runInLanes([...round.values()], 8, async (wave) => {
      const { fromCurrency, toCurrency } = wave[0]!;
      await locks.run([`fx:${fromCurrency}`, `fx:${toCurrency}`], () =>
        executeCouponFxWave(db, wave)
      );
    });
  for (const round of rounds) await settleRound(round);
}
