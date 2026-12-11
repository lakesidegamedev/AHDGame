/**
 * CEO-only arrears disclosure uses existing operating and tax settlement receipts.
 * loadArrearsView performs one indexed read for the displayed turn and never
 * exposes these private cash balances to other viewers.
 */
import { viewerRunsCorporation } from "@/lib/corporations/ceoActor";
import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { producerPayableReceiptKeys } from "@/lib/market/producerMarket/payablesRules";
import { summarizeArrears, type ArrearsReceipt } from "./rules/arrears";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

export async function loadArrearsView(args: {
  db: Db;
  corporation: Corporation;
  viewerUserId?: string | null;
  viewerCharacterId?: string | null;
  turn: number;
  rates: ReadonlyMap<CurrencyCode, number>;
}) {
  const { db, corporation, viewerUserId, viewerCharacterId, turn, rates } = args;
  if (!viewerRunsCorporation(corporation, viewerUserId, viewerCharacterId)) return undefined;
  const id = corporation._id.toString();
  const producerEpoch = corporation.producerPayables?.worldEpoch;
  const producerKeys = producerPayableReceiptKeys(id);
  const receipts = await bankMoneyMovesCollection<ArrearsReceipt & { _id: string }>(db)
    .find(
      {
        _id: {
          $in: [
            `corp-operating-arrears-settle:${id}:${turn}`,
            `corp-tax-arrears-settle:${id}:${turn}`,
            ...(producerEpoch ? [`producer-economy:${producerEpoch}:${turn}`] : []),
          ],
        },
        status: "applied",
      },
      {
        projection: {
          status: 1,
          currency: 1,
          "event.amount": 1,
          ...(producerEpoch
            ? {
                [`event.meta.${producerKeys.amount}`]: 1,
                [`event.meta.${producerKeys.currency}`]: 1,
              }
            : {}),
        },
      }
    )
    .toArray();
  return summarizeArrears({
    turn,
    currency: resolveCorpLiquidCurrencyCode(corporation) ?? "anchor",
    rates,
    operating: corporation.operatingCashArrearsByCurrency,
    producerCorporationId: id,
    producerPayables: corporation.producerPayables?.claims,
    taxAnchor: corporation.federalTaxArrearsAnchorByCountry,
    receipts,
  });
}
