import type { ObjectId, Db, Document } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { PlayerIncomeTaxAssessment as Assessment } from "@/lib/db/types/incomeTax";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { loadStockWithholdingContexts, stockSellerKey } from "./stockSaleWithholding";
import { resolvePriceIndex } from "@/lib/metricEngine/rules/priceLevel";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
import { playerIncomeTaxAssessmentsCollection } from "@/lib/db/repositories/playerIncomeTaxAssessments";
import { TAXABLE_PLAYER_INCOME_TYPES } from "./rules/incomeTaxTiers";

export type IncomePayoutEarnings = Pick<
  FinancialTxLogEntry,
  "subjectId" | "type" | "turn" | "amount" | "anchorAmount" | "currencyCode" | "meta"
>;

export interface IncomePayoutSellerRef {
  characterId: ObjectId;
  ownerCollection: "characters" | "imperialCharacters";
}

/** Preloads shared reference collections for a batch of income payout credits. */
export async function loadIncomePayoutReferenceContext(
  db: Db,
  credits: ReadonlyArray<IncomePayoutSellerRef>,
  turn?: number
) {
  const sellers = [
    ...new Map(
      credits.map((credit) => {
        const seller = { id: credit.characterId, collection: credit.ownerCollection };
        return [stockSellerKey(seller), seller];
      })
    ).values(),
  ];
  const [state, exchange, config, regularActors, imperialActors, medians, budgets, contexts] =
    await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { resetWorldId: 1, forexEnabled: 1, stockHoldingTaxStartTurn: 1 } }
      ),
      exchangeRatesCollection<Document>(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { treasuryCashLedgerEnabled: 1, ledgerShadow: 1, turnLengthMinutes: 1 } }
      ),
      charactersCollection(db)
        .find(
          {
            _id: {
              $in: sellers
                .filter((seller) => seller.collection === "characters")
                .map((seller) => seller.id),
            },
          },
          { projection: { name: 1, pendingStockTaxReceipts: 1 } }
        )
        .toArray(),
      imperialCharactersCollection<Character>(db)
        .find(
          {
            _id: {
              $in: sellers
                .filter((seller) => seller.collection === "imperialCharacters")
                .map((seller) => seller.id),
            },
          },
          { projection: { name: 1, pendingStockTaxReceipts: 1 } }
        )
        .toArray(),
      macroMetricsCollection<Document>(db)
        .find({}, { projection: { "economic.medianIncome.value": 1 } })
        .toArray(),
      federalBudgetCollection(db)
        .find({}, { projection: { countryId: 1, priceIndex: 1 } })
        .toArray(),
      turn === undefined
        ? Promise.resolve(undefined)
        : loadStockWithholdingContexts(db, sellers, turn, { income: true }),
    ]);
  const sellerIds = sellers.map((seller) => seller.id);
  const [earnings, debts] =
    turn === undefined
      ? [undefined, undefined]
      : await Promise.all([
          financialTxLogCollection(db)
            .find(
              {
                subjectType: "character",
                subjectId: { $in: sellerIds },
                type: { $in: [...TAXABLE_PLAYER_INCOME_TYPES] },
                amount: { $gt: 0 },
                turn: { $gte: Math.max(0, turn - 11), $lte: turn },
              },
              {
                projection: {
                  subjectId: 1,
                  type: 1,
                  turn: 1,
                  amount: 1,
                  currencyCode: 1,
                  anchorAmount: 1,
                  meta: 1,
                },
              }
            )
            .toArray(),
          playerIncomeTaxAssessmentsCollection<Assessment>(db)
            .find({
              worldId: state?.resetWorldId ?? "legacy",
              status: "unpaid",
              withheldAtSource: { $ne: true },
              turn: { $lte: turn },
              characterId: { $in: sellerIds },
            })
            .toArray(),
        ]);
  const actorsByKey = new Map<string, (typeof regularActors)[number]>([
    ...regularActors.map((actor) => [`characters:${actor._id.toHexString()}`, actor] as const),
    ...imperialActors.map(
      (actor) => [`imperialCharacters:${actor._id.toHexString()}`, actor] as const
    ),
  ]);
  const earningsByActor = earnings && indexIncomePayoutEarnings(earnings);
  const debtsByActor = debts && new Map<string, Assessment[]>();
  for (const debt of debts ?? []) {
    const key = `${debt.ownerCollection}:${debt.characterId.toHexString()}`;
    const rows = debtsByActor!.get(key) ?? [];
    rows.push(debt);
    debtsByActor!.set(key, rows);
  }
  return {
    state,
    rates: new Map<string, number>(exchange.map((row) => [row.currencyCode, row.rate])),
    config,
    regularActors,
    imperialActors,
    actorsByKey,
    medianByState: new Map(
      medians.map((row) => [
        String(row._id),
        row.economic?.medianIncome?.value as number | undefined,
      ])
    ),
    priceIndexByCountry: new Map(
      budgets.map((row) => [String(row.countryId), resolvePriceIndex(row.priceIndex)])
    ),
    contexts,
    earningsByActor,
    debtsByActor,
  };
}

export function indexIncomePayoutEarnings(earnings: readonly IncomePayoutEarnings[]) {
  const byActor = new Map<string, IncomePayoutEarnings[]>();
  for (const row of earnings) {
    if (!row.subjectId) continue;
    const id = row.subjectId.toHexString();
    const rows = byActor.get(id) ?? [];
    rows.push(row);
    byActor.set(id, rows);
  }
  return byActor;
}

export type IncomePayoutReferenceContext = Awaited<
  ReturnType<typeof loadIncomePayoutReferenceContext>
>;
