import type { ObjectId, Db, Document } from "mongodb";
import type { Character } from "@/lib/db/types";
import { loadStockWithholdingContexts, stockSellerKey } from "./stockSaleWithholding";
import { resolvePriceIndex } from "@/lib/metricEngine/rules/priceLevel";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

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
  return {
    state,
    rates: new Map<string, number>(exchange.map((row) => [row.currencyCode, row.rate])),
    config,
    regularActors,
    imperialActors,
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
  };
}

export type IncomePayoutReferenceContext = Awaited<
  ReturnType<typeof loadIncomePayoutReferenceContext>
>;
