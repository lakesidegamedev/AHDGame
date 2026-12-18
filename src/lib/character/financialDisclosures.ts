import { ObjectId, type Db } from "mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";
import { getPublicShareQuote } from "@/lib/corporations/marketQuote";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadValuationFxRates,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  buildDisclosedShareTrades,
  resolveFinancialDisclosureDelayTurns,
  sortDisclosedHoldings,
  type CorporationMetaLookupEntry,
  type DisclosedHoldingItem,
  type DisclosureDelayConfigSource,
  type DisclosureSubjectKind,
  type PublicFinancialDisclosuresResult,
} from "./rules/financialDisclosures";

export type {
  DisclosedHoldingItem,
  DisclosedTradeItem,
  DisclosureSubjectKind,
  PublicFinancialDisclosuresResult,
} from "./rules/financialDisclosures";

export interface LoadFinancialDisclosuresOptions {
  subjectKind: DisclosureSubjectKind;
  subjectId: ObjectId;
  countryId?: string | null;
  currentTurn?: number;
  gameConfig?: DisclosureDelayConfigSource | null;
  overrideDelayTurns?: number;
  tradeLimit?: number;
}

const DEFAULT_TRADE_QUERY_LIMIT = 200;
const DEFAULT_DISCLOSED_TRADES_LIMIT = 50;

/**
 * Loads publicly disclosable corporate stock holdings and historical share
 * transactions for a player politician or non-player politician.
 */
export async function loadPublicFinancialDisclosures(
  db: Db,
  options: LoadFinancialDisclosuresOptions
): Promise<PublicFinancialDisclosuresResult> {
  const { subjectKind, subjectId, countryId, overrideDelayTurns, tradeLimit } = options;
  const subjectHex = subjectId.toString();

  const holdingFilter =
    subjectKind === "character"
      ? { "shareholders.characterId": subjectId }
      : { "shareholders.nppId": subjectId };

  const tradeFilter =
    subjectKind === "character"
      ? {
          $or: [
            { "from.characterId": subjectId },
            { "to.characterId": subjectId },
            { "from.imperialCharacterId": subjectId },
            { "to.imperialCharacterId": subjectId },
          ],
        }
      : null;

  const [
    corporationsWithShares,
    rawTradeRows,
    fxByCurrency,
    resolvedGameState,
    resolvedGameConfig,
  ] = await Promise.all([
    corporationsCollection(db)
      .find(holdingFilter, {
        projection: {
          _id: 1,
          sequentialId: 1,
          name: 1,
          tickerSymbol: 1,
          type: 1,
          sharePrice: 1,
          totalShares: 1,
          isPrivate: 1,
          isNationalized: 1,
          countryId: 1,
          liquidCurrencyCode: 1,
          shareholders: 1,
        },
      })
      .toArray(),
    tradeFilter
      ? shareTradeHistoryCollection(db)
          .find(tradeFilter, {
            projection: {
              _id: 1,
              corporationId: 1,
              kind: 1,
              turn: 1,
              createdAt: 1,
              shares: 1,
              pricePerShareAnchor: 1,
              totalAnchor: 1,
              corpCurrencyCode: 1,
              from: 1,
              to: 1,
              note: 1,
            },
          })
          .sort({ turn: -1, createdAt: -1 })
          .limit(DEFAULT_TRADE_QUERY_LIMIT)
          .toArray()
      : Promise.resolve([]),
    loadValuationFxRates(db),
    options.currentTurn != null
      ? Promise.resolve(null)
      : gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    options.gameConfig !== undefined
      ? Promise.resolve(options.gameConfig)
      : gameConfigCollection(db).findOne(
          { _id: "default" },
          {
            projection: {
              financialDisclosureDelayTurns: 1,
              financialDisclosureDelayTurnsByCountry: 1,
            },
          }
        ),
  ]);

  const currentTurn = options.currentTurn ?? resolvedGameState?.currentTurn ?? 0;
  const delayTurns = resolveFinancialDisclosureDelayTurns({
    countryId,
    gameConfig: resolvedGameConfig,
    overrideDelayTurns,
  });

  const holdingsList: DisclosedHoldingItem[] = [];
  const corpMetaById = new Map<string, CorporationMetaLookupEntry>();

  for (const corp of corporationsWithShares) {
    const corpIdStr = corp._id.toString();
    corpMetaById.set(corpIdStr, {
      sequentialId: corp.sequentialId,
      name: corp.name,
      tickerSymbol: corp.tickerSymbol ?? null,
    });

    const holder = (corp.shareholders ?? []).find((s) =>
      subjectKind === "character"
        ? s.characterId?.toString() === subjectHex ||
          s.imperialCharacterId?.toString() === subjectHex
        : s.nppId?.toString() === subjectHex
    );
    if (!holder || !Number.isFinite(holder.shares) || holder.shares <= 0) continue;

    const sharePriceLocal = getPublicShareQuote(corp);
    const fxRate = fxRateForCorpFromMap(corp, fxByCurrency);
    const valueAnchor = corpLiquidCapitalToAnchor(holder.shares * sharePriceLocal, corp, fxRate);
    const totalShares = corp.totalShares && corp.totalShares > 0 ? corp.totalShares : 0;
    const ownershipPercent =
      totalShares > 0 ? Math.round((holder.shares / totalShares) * 10000) / 100 : 0;

    holdingsList.push({
      corporationId: corpIdStr,
      sequentialId: corp.sequentialId,
      corporationName: corp.name,
      tickerSymbol: corp.tickerSymbol ?? null,
      sectorType: corp.type,
      shares: holder.shares,
      ownershipPercent,
      sharePriceLocal,
      currencyCode: (corp.liquidCurrencyCode as CurrencyCode | undefined) ?? null,
      valueAnchor: Math.round(valueAnchor * 100) / 100,
      isPrivate: Boolean(corp.isPrivate),
      isNationalized: Boolean(corp.isNationalized),
    });
  }

  const missingTradeCorpIds = [...new Set(rawTradeRows.map((r) => r.corporationId.toString()))]
    .filter((id) => !corpMetaById.has(id))
    .map((id) => new ObjectId(id));

  if (missingTradeCorpIds.length > 0) {
    const tradeCorps = await corporationsCollection(db)
      .find(
        { _id: { $in: missingTradeCorpIds } },
        { projection: { _id: 1, sequentialId: 1, name: 1, tickerSymbol: 1 } }
      )
      .toArray();
    for (const corp of tradeCorps) {
      corpMetaById.set(corp._id.toString(), {
        sequentialId: corp.sequentialId,
        name: corp.name,
        tickerSymbol: corp.tickerSymbol ?? null,
      });
    }
  }

  const { trades, pendingDelayedCount, disclosedThroughTurn } = buildDisclosedShareTrades({
    rows: rawTradeRows,
    characterId: subjectHex,
    currentTurn,
    delayTurns,
    corpMetaById,
    limit: tradeLimit ?? DEFAULT_DISCLOSED_TRADES_LIMIT,
  });

  const sortedHoldings = sortDisclosedHoldings(holdingsList);
  const totalDisclosedHoldingsValueAnchor =
    Math.round(sortedHoldings.reduce((sum, h) => sum + h.valueAnchor, 0) * 100) / 100;

  return {
    subjectKind,
    subjectId: subjectHex,
    currentTurn,
    disclosureDelayTurns: delayTurns,
    disclosedThroughTurn,
    pendingDelayedCount,
    totalDisclosedHoldingsValueAnchor,
    holdings: sortedHoldings,
    trades,
    tradeHistorySupported: subjectKind === "character",
  };
}
