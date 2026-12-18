import { publishCorporateTurnHistory } from "./publishCorporateTurnHistory";
import type { Db, ObjectId } from "mongodb";
import type { Corporation, MarketCapHistory, CorporationHistory } from "@/lib/db/types";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { logWireEvent, wireHeadlineCorpCreditRating } from "@/lib/wireEvent";
import { createNotifications } from "@/lib/notifications";
import type { CorpSnapshot } from "./types";
import { ALL_EXCHANGES } from "@/lib/constants/exchangeRegistryTables";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import {
  resolveCorpLiquidCurrencyCode,
  type CorpCapitalCurrencyInfo,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { computeMarketIndex } from "./marketIndex";
import { mapCostBreakdown, type CostBreakdown } from "@/lib/corporations/rules/costBreakdown";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { bankBranchSnapshot } from "@/lib/banking/rules/branchSnapshot";
import type { Document } from "mongodb";
import { marketCapHistoryCollection } from "@/lib/db/repositories/marketCapHistory";

/**
 * Currency to DENOMINATE a corp's history rows in. Returns a `code` ONLY when
 * its FX rate is present AND usable (finite, > 0); otherwise ₳ (no code, rate 1).
 *
 * Guards the trap in #2973: a resolvable code whose rate is missing/0 from the
 * map would otherwise fall back to writing unconverted ₳ while still stamping
 * `currencyCode`, and readers (ChartsTab) then divide by the live rate and
 * under-report by the full FX factor. When we can't convert, we must not label.
 */
/**
 * The revenue and costs a turn records. Revenue is the full value of goods
 * sold: stores' goods resold are added to revenue and, as cost of goods, to
 * costs, so recorded income is unchanged. `convert` is the currency write.
 */
export function recordedRevenueAndCosts(
  s: Pick<CorpSnapshot, "revenue" | "totalCosts" | "storeGoods" | "costBreakdown">,
  convert: (anchor: number) => number
): {
  revenue: number;
  totalCosts: number;
  storeGoodsCost?: number;
  costBreakdown?: CostBreakdown;
} {
  const goods = s.storeGoods != null && s.storeGoods > 0 ? s.storeGoods : 0;
  return {
    revenue: convert(s.revenue + goods),
    totalCosts: convert(s.totalCosts + goods),
    ...(goods > 0 ? { storeGoodsCost: convert(goods) } : {}),
    ...(s.costBreakdown
      ? {
          costBreakdown: mapCostBreakdown(
            goods > 0 ? { ...s.costBreakdown, goodsResold: goods } : s.costBreakdown,
            convert
          ),
        }
      : {}),
  };
}

export function resolveSnapshotDenomination(
  corp: CorpCapitalCurrencyInfo,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>
): { code: CurrencyCode | undefined; rate: number } {
  const code = resolveCorpLiquidCurrencyCode(corp);
  const rawRate = code != null ? fxByCurrency.get(code) : undefined;
  const usable = rawRate != null && Number.isFinite(rawRate) && rawRate > 0;
  return { code: usable ? code : undefined, rate: usable ? rawRate : 1 };
}

/** The same universe the stock-exchange snapshot exposes as tradeable listings. */
export function isStockMarketCorporation(
  corp: Pick<Corporation, "isPrivate" | "hiddenFromExchange">
): boolean {
  return corp.isPrivate !== true && corp.hiddenFromExchange !== true;
}

function convertMapToLocalRecord(
  m: Map<string, number>,
  code: CurrencyCode | undefined,
  rate: number
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, vAnchor] of m) out[k] = Math.round(writeCorpEconomicLocal(vAnchor, code, rate));
  return out;
}

/**
 * Fold a corp's dividend-received-deduction tax (anchor, per home country) into
 * copies of its combined and domestic per-country tax maps, returning the total
 * folded amount. Pure and non-mutating: the input maps are shared with the tax
 * ledger emitter, which must not see the tax twice. Non-positive per-country
 * amounts are skipped.
 */
export function foldDividendTaxIntoTaxMaps(
  taxByCountry: ReadonlyMap<string, number>,
  taxByCountryDomestic: ReadonlyMap<string, number>,
  divTaxByCountry: ReadonlyMap<string, number> | undefined
): {
  mergedTaxByCountry: Map<string, number>;
  mergedTaxByCountryDomestic: Map<string, number>;
  divTaxTotalAnchor: number;
} {
  const mergedTaxByCountry = new Map(taxByCountry);
  const mergedTaxByCountryDomestic = new Map(taxByCountryDomestic);
  let divTaxTotalAnchor = 0;
  if (divTaxByCountry) {
    for (const [cid, taxAnchor] of divTaxByCountry) {
      if (taxAnchor <= 0) continue;
      divTaxTotalAnchor += taxAnchor;
      mergedTaxByCountry.set(cid, (mergedTaxByCountry.get(cid) ?? 0) + taxAnchor);
      mergedTaxByCountryDomestic.set(cid, (mergedTaxByCountryDomestic.get(cid) ?? 0) + taxAnchor);
    }
  }
  return { mergedTaxByCountry, mergedTaxByCountryDomestic, divTaxTotalAnchor };
}

/**
 * Most recent string credit rating per corporation. Filtering on the rating
 * inside the grouped scan forces a FETCH of every history row (the whole
 * table on an aged world), so read each corporation's newest row through the
 * {corporationId, turn} DISTINCT_SCAN first and only walk history for the
 * corporations whose newest row carries no rating.
 */
export async function loadPriorCreditRatings(
  db: Db,
  corporationIds: ObjectId[],
  beforeTurn?: number,
  immediate: readonly Pick<CorporationHistory, "corporationId" | "creditRating">[] = []
): Promise<Map<string, string>> {
  const history = corporationHistoryCollection(db);
  const wanted = new Set(corporationIds.map((id) => id.toString()));
  const found = new Set<string>();
  const ratings = new Map<string, string>();
  const unrated: ObjectId[] = [];
  for (const row of immediate) {
    const id = row.corporationId.toString();
    if (!wanted.has(id) || found.has(id)) continue;
    found.add(id);
    if (typeof row.creditRating === "string") ratings.set(id, row.creditRating);
    else unrated.push(row.corporationId);
  }
  const missing = corporationIds.filter((id) => !found.has(id.toString()));
  const latestRows = missing.length
    ? await history
        .aggregate<{ _id: ObjectId; lastRating?: unknown }>([
          {
            $match: {
              corporationId: { $in: missing },
              ...(beforeTurn === undefined ? {} : { turn: { $lt: beforeTurn } }),
            },
          },
          { $sort: { corporationId: 1, turn: -1 } },
          { $group: { _id: "$corporationId", lastRating: { $first: "$creditRating" } } },
        ])
        .toArray()
    : [];
  for (const row of latestRows) {
    if (typeof row.lastRating === "string") ratings.set(row._id.toString(), row.lastRating);
    else unrated.push(row._id);
  }
  if (unrated.length === 0) return ratings;

  const olderRows = await history
    .aggregate<{ _id: ObjectId; lastRating: string }>([
      {
        $match: {
          corporationId: { $in: unrated },
          ...(beforeTurn === undefined ? {} : { turn: { $lt: beforeTurn } }),
          creditRating: { $exists: true, $type: "string" },
        },
      },
      { $sort: { corporationId: 1, turn: -1 } },
      { $group: { _id: "$corporationId", lastRating: { $first: "$creditRating" } } },
    ])
    .toArray();
  for (const row of olderRows) ratings.set(row._id.toString(), row.lastRating);
  return ratings;
}

export async function snapshotMarketCap(
  db: Db,
  turn: number,
  corporations: Corporation[],
  corpSnapshots: CorpSnapshot[],
  corpById: Map<string, Corporation>,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  now: Date,
  // Injectable [0,1) source, same pattern as decideNppAction
  // (src/lib/npp/actionAi.ts) - defaults to Math.random so any future test
  // spying on it keeps working; the turn-path caller passes a seeded stream
  // (see turnPhaseRegistry.ts / turn/corporation/index.ts) per the "never
  // Math.random() in turn paths" doctrine (src/lib/events/substrate/rng.ts).
  rng: () => number = Math.random,
  // Net dividend income (local ccy, per-turn) received from holdings. Reporting only; cash already credited in Phase 3c. Persisted for the Financials P&L line.
  dividendIncomeReceivedByCorpId?: Map<string, number>,
  // 50% dividend-received-deduction federal tax each corp owes this turn, keyed corpId -> countryId -> anchor. Folded into this row's tax fields because the Phase-3c writer ran before the row was inserted, so its update no-op'd. Home-country domestic federal tax, so it lands in federal/combined plus the domestic split.
  dividendTaxPaidByCountry?: Map<string, Map<string, number>>,
  defer?: (label: string, fn: () => Promise<void>) => void
): Promise<void> {
  let globalCap = 0;
  // Per-exchange accumulation - keyed by apiKey (e.g. "nyse", "ftse", "nikkei")
  const exchangeCaps: Record<string, number> = {};
  for (const ex of ALL_EXCHANGES) exchangeCaps[ex.apiKey] = 0;

  const bySector: Partial<Record<OperatingSectorType, number>> = {};

  const snapshotByCorpId = new Map(corpSnapshots.map((s) => [s.corpId.toString(), s]));

  // Resolve each corp's home currency and rate once: normalize per-corp
  // sharePrice to ₳ for cross-corp aggregation, and re-denominate ₳ turn
  // outputs to local currency for history rows.
  const currencyByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
  for (const corp of corporations) {
    currencyByCorpId.set(corp._id.toString(), resolveSnapshotDenomination(corp, fxByCurrency));
  }

  for (const corp of corporations) {
    const snapshot = snapshotByCorpId.get(corp._id.toString());
    const sharePrice = snapshot?.actualSharePrice ?? corp.sharePrice ?? 0.1;
    const totalShares = snapshot?.totalShares ?? corp.totalShares ?? 10_000_000;
    // Post-Task-18A, sharePrice is in the corp's home currency. Normalize to ₳
    // so cross-corp sums (globalCap, per-exchange, by-sector) don't mix units.
    // Pre-Task-18A, sharePrice is still ₳ and this is a passthrough.
    const fx = currencyByCorpId.get(corp._id.toString());
    const sharePriceAnchor = readCorpEconomicAnchor(sharePrice, fx?.code, fx?.rate ?? 1);
    const capAnchor = sharePriceAnchor * totalShares;
    // Per-corp histories include every enterprise. Stock-market aggregates do not: private
    // and hidden corporations have no tradeable listing and must not move the market chart.
    if (isStockMarketCorporation(corp)) {
      globalCap += capAnchor;

      // No `?? "US"`: a corp with no countryId must not be counted toward NYSE's
      // market cap.
      const apiKey = corp.countryId ? getExchangeApiKey(corp.countryId) : undefined;
      if (apiKey && exchangeCaps[apiKey] !== undefined) {
        exchangeCaps[apiKey] += capAnchor;
      }

      const lane = corp.type;
      bySector[lane] = (bySector[lane] ?? 0) + capAnchor;
    }
  }

  const spreadDrawCount =
    (globalCap > 0 ? 4 : 0) + Object.values(exchangeCaps).filter((cap) => cap > 0).length * 4;
  const spreadDraws = Array.from({ length: spreadDrawCount }, () => rng());
  let spreadDrawIndex = 0;
  const marketRng = () => spreadDraws[spreadDrawIndex++]!;
  const publishMarketCap = async () => {
    // Market capitalization is a balance-sheet total, but the chart is an index:
    // removing a listed corporation must not look like a price crash. Read the
    // latest prior cap row and the latest prior history for corporations that
    // still survive. One grouped query gives us the prior survivor universe
    // without a query per corporation.
    const indexCorpIds = corporations.map((corp) => corp._id);
    const snapshotIds = corpSnapshots.map((snapshot) => snapshot.corpId);
    const priorIds = [
      ...new Map([...indexCorpIds, ...snapshotIds].map((id) => [id.toString(), id])).values(),
    ];
    const history = corporationHistoryCollection(db);
    const hasFind = typeof history.find === "function";
    const immediateRows =
      hasFind && priorIds.length
        ? history
            .find(
              { corporationId: { $in: priorIds }, turn: turn - 1 },
              {
                projection: {
                  corporationId: 1,
                  marketCap: 1,
                  currencyCode: 1,
                  fxRateAtWrite: 1,
                  creditRating: 1,
                },
              }
            )
            .toArray()
        : Promise.resolve([]);
    const [previousMarketCapRow, previousSurvivorRows, prevRatingByCorp] = await Promise.all([
      marketCapHistoryCollection(db).findOne(
        { turn: { $lt: turn } },
        {
          projection: {
            globalMarketCap: 1,
            globalMarketIndex: 1,
            globalMarketIndexDivisor: 1,
            exchangeCaps: 1,
            nyseMarketCap: 1,
            ftseMarketCap: 1,
            nyseHigh: 1,
            ftseHigh: 1,
          },
          sort: { turn: -1 },
        }
      ),
      indexCorpIds.length > 0
        ? (async () => {
            type PriorCap = {
              _id: ObjectId;
              marketCap: number;
              currencyCode?: CurrencyCode;
              fxRateAtWrite?: number;
            };
            const indexIds = new Set(indexCorpIds.map((id) => id.toString()));
            const immediate = (await immediateRows).filter((row) =>
              indexIds.has(row.corporationId.toString())
            );
            const found = new Set(immediate.map((row) => row.corporationId.toString()));
            const missing = indexCorpIds.filter((id) => !found.has(id.toString()));
            const older = missing.length
              ? await history
                  .aggregate<PriorCap>([
                    {
                      $match: {
                        corporationId: { $in: missing },
                        turn: hasFind ? { $lt: turn - 1 } : { $lt: turn },
                      },
                    },
                    { $sort: { corporationId: 1, turn: -1 } },
                    {
                      $group: {
                        _id: "$corporationId",
                        marketCap: { $first: "$marketCap" },
                        currencyCode: { $first: "$currencyCode" },
                        fxRateAtWrite: { $first: "$fxRateAtWrite" },
                      },
                    },
                  ])
                  .toArray()
              : [];
            return [
              ...immediate.map((row) => ({
                _id: row.corporationId,
                marketCap: row.marketCap,
                currencyCode: row.currencyCode,
                fxRateAtWrite: row.fxRateAtWrite,
              })),
              ...older,
            ];
          })()
        : Promise.resolve([]),
      snapshotIds.length > 0
        ? immediateRows.then((rows) => loadPriorCreditRatings(db, snapshotIds, turn, rows))
        : new Map<string, string>(),
    ]);

    const previousSurvivorCapsByExchange: Record<string, number> = {};
    const previousSurvivorHistoryByExchange: Record<string, boolean> = {};
    for (const ex of ALL_EXCHANGES) previousSurvivorCapsByExchange[ex.apiKey] = 0;
    for (const ex of ALL_EXCHANGES) previousSurvivorHistoryByExchange[ex.apiKey] = false;
    let previousSurvivorGlobalCap = 0;
    let previousSurvivorHistoryAvailable = false;
    for (const row of previousSurvivorRows) {
      const corp = corpById.get(row._id.toString());
      if (!corp || !isStockMarketCorporation(corp)) continue;
      const capAnchor = readCorpEconomicAnchor(
        row.marketCap,
        row.currencyCode,
        row.fxRateAtWrite ?? 1
      );
      if (!(capAnchor > 0)) continue;
      previousSurvivorHistoryAvailable = true;
      previousSurvivorGlobalCap += capAnchor;
      const apiKey = corp.countryId ? getExchangeApiKey(corp.countryId) : undefined;
      if (apiKey && previousSurvivorCapsByExchange[apiKey] !== undefined) {
        previousSurvivorCapsByExchange[apiKey] += capAnchor;
        previousSurvivorHistoryByExchange[apiKey] = true;
      }
    }

    const globalIndex = computeMarketIndex({
      currentMarketCap: globalCap,
      previousMarketCap: previousMarketCapRow?.globalMarketCap,
      previousSurvivorMarketCap: previousSurvivorHistoryAvailable
        ? previousSurvivorGlobalCap
        : undefined,
      previousIndex: previousMarketCapRow?.globalMarketIndex,
      previousDivisor: previousMarketCapRow?.globalMarketIndexDivisor,
    });

    function previousExchangeCap(apiKey: string): {
      marketCap?: number;
      marketIndex?: number;
      marketIndexDivisor?: number;
    } {
      const stored = previousMarketCapRow?.exchangeCaps?.[apiKey];
      if (stored) {
        return {
          marketCap: stored.marketCap,
          marketIndex: stored.marketIndex,
          marketIndexDivisor: stored.marketIndexDivisor,
        };
      }
      if (apiKey === "nyse") return { marketCap: previousMarketCapRow?.nyseMarketCap };
      if (apiKey === "ftse") return { marketCap: previousMarketCapRow?.ftseMarketCap };
      return {};
    }

    const exchangeIndexes = new Map<string, ReturnType<typeof computeMarketIndex>>();
    for (const [apiKey, cap] of Object.entries(exchangeCaps)) {
      const previous = previousExchangeCap(apiKey);
      exchangeIndexes.set(
        apiKey,
        computeMarketIndex({
          currentMarketCap: cap,
          previousMarketCap: previous.marketCap,
          previousSurvivorMarketCap: previousSurvivorHistoryByExchange[apiKey]
            ? previousSurvivorCapsByExchange[apiKey]
            : undefined,
          previousIndex: previous.marketIndex,
          previousDivisor: previous.marketIndexDivisor,
        })
      );
    }

    // Simulate intra-turn price range for candlestick charting (0.3-1.5% spread).
    function candleSpread(close: number): { high: number; low: number } {
      if (close <= 0) return { high: close, low: close };
      const pct = 0.003 + marketRng() * 0.012;
      const range = close * pct;
      const upFrac = 0.2 + marketRng() * 0.6;
      return {
        high: Math.round(close + range * upFrac),
        low: Math.max(1, Math.round(close - range * (1 - upFrac))),
      };
    }

    const globalSpread = candleSpread(globalCap);
    const globalIndexSpread = candleSpread(globalIndex.index);

    // Build per-exchange candlestick data
    const exchangeCapsFormatted: NonNullable<MarketCapHistory["exchangeCaps"]> = {};
    for (const [key, cap] of Object.entries(exchangeCaps)) {
      const spread = candleSpread(cap);
      const index = exchangeIndexes.get(key)!;
      const indexSpread = candleSpread(index.index);
      exchangeCapsFormatted[key] = {
        marketCap: Math.round(cap),
        high: spread.high,
        low: spread.low,
        marketIndex: Math.round(index.index),
        marketIndexDivisor: index.divisor,
        removedMarketCap: Math.round(index.removedMarketCap),
        marketIndexHigh: indexSpread.high,
        marketIndexLow: indexSpread.low,
      };
    }

    // Legacy fields for backward compat (NYSE/FTSE)
    const nyseData = exchangeCapsFormatted.nyse ?? { marketCap: 0, high: 0, low: 0 };
    const ftseData = exchangeCapsFormatted.ftse ?? { marketCap: 0, high: 0, low: 0 };

    const snapshot: Omit<MarketCapHistory, "_id"> = {
      turn,
      listingUniverse: "public-only",
      globalMarketCap: Math.round(globalCap),
      globalHigh: globalSpread.high,
      globalLow: globalSpread.low,
      globalMarketIndex: Math.round(globalIndex.index),
      globalMarketIndexHigh: globalIndexSpread.high,
      globalMarketIndexLow: globalIndexSpread.low,
      globalMarketIndexDivisor: globalIndex.divisor,
      removedMarketCap: Math.round(globalIndex.removedMarketCap),
      // Legacy named fields (preserved for backward compat)
      nyseMarketCap: nyseData.marketCap,
      nyseHigh: nyseData.high,
      nyseLow: nyseData.low,
      ftseMarketCap: ftseData.marketCap,
      ftseHigh: ftseData.high,
      ftseLow: ftseData.low,
      // New format: per-exchange caps
      exchangeCaps: exchangeCapsFormatted,
      bySector: Object.fromEntries(
        Object.entries(bySector).map(([k, v]) => [k, Math.round(v)])
      ) as Partial<Record<OperatingSectorType, number>>,
      createdAt: now,
    };

    // Upsert by turn so that if the turn runs more than once (e.g. cron retry),
    // the snapshot is replaced rather than appended, preventing duplicate points in charts.
    await marketCapHistoryCollection<Document>(db).replaceOne({ turn }, snapshot, { upsert: true });

    for (const s of corpSnapshots) {
      const prev = prevRatingByCorp.get(s.corpId.toString());
      if (prev == null || prev === s.creditRating) continue;
      const c = corpById.get(s.corpId.toString());
      if (!c) continue;
      void logWireEvent(
        "corp_credit_rating",
        wireHeadlineCorpCreditRating(c.name, prev, s.creditRating),
        { href: `/corporation/${c.sequentialId ?? c._id}` }
      );
      void createNotifications([
        {
          userId: c.userId,
          type: "corp_credit_rating_change",
          ...creditRatingCopy(c.name, prev, s.creditRating),
          metadata: {
            corporationId: s.corpId.toString(),
            priorRating: prev,
            newRating: s.creditRating,
          },
        },
      ]);
    }
  };
  // Per-corporation history snapshots
  if (corpSnapshots.length > 0) {
    // Per-corp history fields are denominated in the corp's home currency.
    // CorpSnapshot fields are mostly ₳-valued (revenue, income, tax, bond flows,
    // sectorNPV) - convert each to local via the corp's rate. liquidCapital is
    // already local (computed that way in sectorCalculations).
    //
    // sharePrice is now LOCAL in the snapshot (Task 18A re-denominated
    // finalPrices from anchor to corp currency before setting actualSharePrice).
    // Use it directly; marketCap = local × shares stays in local.
    const corpHistoryDocs: Omit<CorporationHistory, "_id">[] = corpSnapshots.map((s) => {
      const id = s.corpId.toString();
      const fx = currencyByCorpId.get(id);
      // resolveSnapshotDenomination omits `code` when the rate isn't usable, so stamping directly is safe. When code is set the rate is real, and it doubles as the write-time rate readers need to reconvert this row correctly instead of drifting with the FX rate at read time.
      const code = fx?.code;
      const rate = fx?.rate ?? 1;
      const localPrice = s.actualSharePrice;
      const sourceCorp = corpById.get(id);

      // Fold in this turn's dividend-received-deduction tax. It's a home-country DOMESTIC federal tax, so it augments federalTaxPaid, the combined corporateTaxPaid, and both the combined + domestic per-country maps, keeping combined = domestic + foreign consistent. The helper builds fresh maps so the shared snapshot (also read by the tax-ledger emitter) is never mutated, which would double-count the tax there.
      const { mergedTaxByCountry, mergedTaxByCountryDomestic, divTaxTotalAnchor } =
        foldDividendTaxIntoTaxMaps(
          s.taxPaidByCountry,
          s.taxPaidByCountryDomestic,
          dividendTaxPaidByCountry?.get(id)
        );

      const bankBranch = bankBranchSnapshot(sourceCorp?.bankCharter);

      return {
        corporationId: s.corpId,
        turn,
        ...(code ? { currencyCode: code, fxRateAtWrite: rate } : {}),
        sharePrice: localPrice,
        totalShares: s.totalShares,
        // Snapshot the shareholder register so a future split / reverse split
        // is auditable (can reconstruct pre-split holdings). Stored as a deep
        // copy so later in-memory mutations of `corp.shareholders` don't
        // retroactively change the snapshot.
        ...(sourceCorp?.shareholders
          ? { shareholders: sourceCorp.shareholders.map((h) => ({ ...h })) }
          : {}),
        ...(sourceCorp?.publicFloat != null ? { publicFloat: sourceCorp.publicFloat } : {}),
        // Brand loyalty / quality time series (brandLoyaltyEnabled). corpById is
        // updated in-memory after the loyalty rollup, so these are current-turn.
        ...(sourceCorp?.brandLoyalty != null ? { brandLoyalty: sourceCorp.brandLoyalty } : {}),
        ...(sourceCorp?.averageQuality != null
          ? { averageQuality: sourceCorp.averageQuality }
          : {}),
        ...(sourceCorp?.qualityPillars ? { qualityPillars: { ...sourceCorp.qualityPillars } } : {}),
        // Deposit ceiling history for deposit-taking banks: the charter keeps
        // only current values.
        ...(bankBranch ? { bankBranch } : {}),
        marketCap: Math.round(localPrice * s.totalShares),
        liquidCapital: Math.round(s.liquidCapital),
        // SOE backing fields converted from ₳-anchor to the row's local denomination. Absent unless the backing fold set it (SOE with a shortfall this turn).
        ...(s.soeBacking
          ? {
              soeBacking: {
                shortfall: Math.round(
                  writeCorpEconomicLocal(s.soeBacking.shortfallAnchor, code, rate)
                ),
                realizedLoss: Math.round(
                  writeCorpEconomicLocal(s.soeBacking.realizedLossAnchor, code, rate)
                ),
                realizedSource: s.soeBacking.realizedSource,
                covered: Math.round(writeCorpEconomicLocal(s.soeBacking.coveredAnchor, code, rate)),
                cipHeld: Math.round(writeCorpEconomicLocal(s.soeBacking.cipHeldAnchor, code, rate)),
                residual: Math.round(
                  writeCorpEconomicLocal(s.soeBacking.residualAnchor, code, rate)
                ),
              },
            }
          : {}),
        // Snapshot the market-making buyback escrow (already in local currency) so
        // trace_corp / forensics can chart true net cash (liquidCapital + escrow) and
        // detect escrow going negative - the driver behind "the merger only gave me a
        // fraction of the target's cash" reports (takeover transfers the net, not gross).
        shareEscrowBalance: Math.round(s.escrowBalanceAfter),
        ...recordedRevenueAndCosts(s, (anchor) =>
          Math.round(writeCorpEconomicLocal(anchor, code, rate))
        ),
        ...(s.headcount != null ? { headcount: Math.round(s.headcount) } : {}),
        income: Math.round(writeCorpEconomicLocal(s.income, code, rate)),
        ...(s.settledImfInterestPaid != null
          ? { settledImfInterestPaid: writeCorpEconomicLocal(s.settledImfInterestPaid, code, rate) }
          : {}),
        ...(s.settledImfInterestReceived != null
          ? {
              settledImfInterestReceived: writeCorpEconomicLocal(
                s.settledImfInterestReceived,
                code,
                rate
              ),
            }
          : {}),
        ...(s.settledImfPrincipalPaid != null
          ? {
              settledImfPrincipalPaid: writeCorpEconomicLocal(
                s.settledImfPrincipalPaid,
                code,
                rate
              ),
            }
          : {}),
        ...(s.settledImfPrincipalReceived != null
          ? {
              settledImfPrincipalReceived: writeCorpEconomicLocal(
                s.settledImfPrincipalReceived,
                code,
                rate
              ),
            }
          : {}),
        ...(s.imfSettlementUnavailable ? { imfSettlementUnavailable: true } : {}),
        dividendPaidPerTurn: Math.round(writeCorpEconomicLocal(s.dividendPaidPerTurn, code, rate)),
        incomePreDividends: Math.round(writeCorpEconomicLocal(s.incomePreDividends, code, rate)),
        // Persisted so recomputeSharePricesAfterBondTurn can rebuild the
        // share-price formula's inputs without re-deriving from sectors/bonds.
        sectorNPV: Math.round(writeCorpEconomicLocal(s.sectorNPV, code, rate)),
        // Base-price real output (anchor, not FX-converted): only its trend is read.
        ...(s.realOutputAnchor != null
          ? { realOutputAnchor: Math.round(s.realOutputAnchor * 100) / 100 }
          : {}),
        perTurnBondCouponIncome: Math.round(
          writeCorpEconomicLocal(s.perTurnBondCouponIncome, code, rate)
        ),
        perTurnBondInterestExpense: Math.round(
          writeCorpEconomicLocal(s.perTurnBondInterestExpense, code, rate)
        ),
        perTurnBondDragOnNetIncome: Math.round(
          writeCorpEconomicLocal(s.perTurnBondDragOnNetIncome, code, rate)
        ),
        corporateTaxPaid: Math.round(
          writeCorpEconomicLocal(s.federalTaxPaid + s.stateTaxPaid + divTaxTotalAnchor, code, rate)
        ),
        ...(divTaxTotalAnchor > 0
          ? {
              dividendReceivedTax: Math.round(
                writeCorpEconomicLocal(divTaxTotalAnchor, code, rate)
              ),
            }
          : {}),
        ...(s.sectorFxSpreadAnchor
          ? {
              sectorFxSpread: Math.round(
                writeCorpEconomicLocal(s.sectorFxSpreadAnchor, code, rate)
              ),
            }
          : {}),
        federalTaxPaid: Math.round(
          writeCorpEconomicLocal(s.federalTaxPaid + divTaxTotalAnchor, code, rate)
        ),
        stateTaxPaid: Math.round(writeCorpEconomicLocal(s.stateTaxPaid, code, rate)),
        // Omit the breakdown fields entirely when empty so single-jurisdiction corps
        // don't carry a noisy `{}` key in every history doc.
        ...(mergedTaxByCountry.size > 0
          ? { taxPaidByCountry: convertMapToLocalRecord(mergedTaxByCountry, code, rate) }
          : {}),
        ...(s.taxPaidByState.size > 0
          ? { taxPaidByState: convertMapToLocalRecord(s.taxPaidByState, code, rate) }
          : {}),
        // Domestic/foreign split of the same totals. Charts read these when present
        // and fall back to the combined taxPaidByCountry / taxPaidByState for pre-migration rows.
        ...(mergedTaxByCountryDomestic.size > 0
          ? {
              taxPaidByCountryDomestic: convertMapToLocalRecord(
                mergedTaxByCountryDomestic,
                code,
                rate
              ),
            }
          : {}),
        ...(s.taxPaidByCountryForeign.size > 0
          ? {
              taxPaidByCountryForeign: convertMapToLocalRecord(
                s.taxPaidByCountryForeign,
                code,
                rate
              ),
            }
          : {}),
        ...(s.taxPaidByStateDomestic.size > 0
          ? {
              taxPaidByStateDomestic: convertMapToLocalRecord(s.taxPaidByStateDomestic, code, rate),
            }
          : {}),
        ...(s.taxPaidByStateForeign.size > 0
          ? { taxPaidByStateForeign: convertMapToLocalRecord(s.taxPaidByStateForeign, code, rate) }
          : {}),
        marketingStrength: Math.round(s.marketingStrength * 100) / 100,
        logisticsStrength: s.logisticsStrength,
        rdScore: s.rdScore,
        dividendRate: s.dividendRate,
        creditComposite: s.creditComposite,
        creditRating: s.creditRating,
        marginDiagnostic: s.marginDiagnostic,
        ...(dividendIncomeReceivedByCorpId?.get(s.corpId.toString())
          ? { dividendIncomeReceived: dividendIncomeReceivedByCorpId.get(s.corpId.toString()) }
          : {}),
        ...(s.sectorRevenueByTypeState?.length
          ? { sectorRevenueByTypeState: s.sectorRevenueByTypeState }
          : {}),
        createdAt: now,
      };
    });
    await publishCorporateTurnHistory(db, corpHistoryDocs);
  }
  if (defer) defer("marketCapSnapshot", publishMarketCap);
  else await publishMarketCap();
}

/** Which way a rating moved, in words: "AAA → AA" alone did not say. */
export function creditRatingCopy(
  name: string,
  prior: string,
  next: string
): { title: string; message: string } {
  const scale = ["AAA", "AA", "A", "BBB", "BB", "B", "CCC"];
  const up = scale.indexOf(next) < scale.indexOf(prior);
  return up
    ? {
        title: `${name} upgraded to ${next}`,
        message: `Lenders now rate ${name} ${next}, up from ${prior}. New bonds should cost less.`,
      }
    : {
        title: `${name} downgraded to ${next}`,
        message: `Lenders now rate ${name} ${next}, down from ${prior}. New bonds will cost more.`,
      };
}
