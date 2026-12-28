import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import type { MarketCapHistory } from "@/lib/db/types/marketCapHistory";
import type { MarketIndexIntraday } from "@/lib/db/types/marketIndexIntraday";
import type { MarketCapTick } from "@/lib/db/types/marketCapTick";
import type { ShareTradeKind } from "@/lib/db/types/shareTradeHistory";
import { EXCHANGE_API_KEYS } from "@/lib/constants/exchangeRegistryTables";
import { getCountryForExchange } from "@/lib/stockExchange/rules/exchangeRegistry";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { gameDateAnchorFromState } from "@/lib/utils/gameDate";
import { conditionalJson } from "@/lib/api/conditionalJson";
import {
  buildCandles,
  bucketCandles,
  chartBucketTurns,
  mergeQuarterCandles,
  type CandleInput,
} from "@/lib/stockExchange/rules/candles";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
import { clientIpFromRequest } from "@/lib/utils/network";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { marketCapTicksCollection } from "@/lib/db/repositories/marketCapTicks";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";
import { marketCapHistoryCollection } from "@/lib/db/repositories/marketCapHistory";
import { marketIndexIntradayCollection } from "@/lib/db/repositories/marketIndexIntraday";

// Game-calendar ranges plus older client ranges retained for compatibility.
const VALID_TURNS = new Set([4, 12, 24, 48, 168, 240, 480, 720, 8760, 0]);
// Ranges short enough to draw one candle per 15-minute market tick (at most
// 48 turns x 4 quarters = 192 candles, inside the chart's 250-candle budget).
const QUARTER_RANGE_MAX_TURNS = 48;
const QUARTER_SECONDS = 15 * 60;
const TURNOVER_KINDS: ShareTradeKind[] = [
  "market_buy",
  "market_sell",
  "limit_fill",
  "peer_fill",
  "listing_fill",
  "takeover_buyout",
];

const CANDLES_CACHE_TTL_MS = 15_000;
const MAX_CANDLES_CACHE_ENTRIES = 128;
const CANDLES_AGG_MAX_TIME_MS = 5_000;
const candlesCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<Record<string, unknown>> }>(
      MAX_CANDLES_CACHE_ENTRIES
    )
);

/** Raw listed capitalization in anchor units. No simulated high/low values. */
export async function GET(request: Request) {
  try {
    const authUser = await getAuthUser();
    const rateKey = authUser
      ? `stock-exchange-candles:user:${authUser.userId}`
      : `stock-exchange-candles:ip:${clientIpFromRequest(request)}`;
    const rateLimit = checkRateLimit(rateKey, 30, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { searchParams } = new URL(request.url);
    const exchange = searchParams.get("exchange")?.toLowerCase() ?? "global";
    const turns = Number(searchParams.get("turns") ?? 48);
    const sector = searchParams.get("sector") as OperatingSectorType | null;
    if (
      !EXCHANGE_API_KEYS.has(exchange) ||
      !VALID_TURNS.has(turns) ||
      (sector != null &&
        (exchange !== "global" || !Object.hasOwn(OPERATING_SECTOR_TYPE_LABELS, sector)))
    ) {
      return errorResponse(400, "Invalid exchange, game-calendar range or global sector.");
    }
    const venueCountry = getCountryForExchange(exchange);
    if (
      !authUser?.isAdmin &&
      venueCountry &&
      !(await getEnabledCountryIds()).includes(venueCountry as CountryId)
    ) {
      return NextResponse.json({ exchange, turns, bucketed: false, points: [] });
    }
    const db = await getDb();
    const collection = marketCapHistoryCollection(db);
    const [latest, gameState] = await Promise.all([
      collection.findOne({}, { sort: { turn: -1 }, projection: { turn: 1 } }),
      gameStateCollection(db).findOne(
        { _id: "current" },
        {
          projection: {
            currentTurn: 1,
            lastTurnProcessed: 1,
            startingYear: 1,
            preIterationTurns: 1,
            preIteration: 1,
          },
        }
      ),
    ]);
    if (!latest) return NextResponse.json({ exchange, turns, bucketed: false, points: [] });
    const lastTurn = Math.max(latest.turn, gameState?.currentTurn ?? latest.turn);
    const firstTurn = turns === 0 ? 1 : Math.max(1, lastTurn - turns + 1);
    const cacheKey = `${exchange}:${sector ?? ""}:${turns}:${lastTurn}`;
    const cacheNow = Date.now();
    const bucket = candlesCache.get(db);
    const cached = bucket.get(cacheKey);
    if (cached && cached.expiresAt > cacheNow) {
      return conditionalJson(request, await cached.promise);
    }
    bucket.prune((entry) => entry.expiresAt <= cacheNow);

    const payloadPromise = (async (): Promise<Record<string, unknown>> => {
      const [history, previous, intradayRows] = await Promise.all([
        collection
          .find({ turn: { $gte: firstTurn, $lte: lastTurn } })
          .project<MarketCapHistory>({
            turn: 1,
            createdAt: 1,
            globalMarketCap: 1,
            nyseMarketCap: 1,
            ftseMarketCap: 1,
            exchangeCaps: 1,
            bySector: 1,
            listingUniverse: 1,
            removedMarketCap: 1,
          })
          .sort({ turn: 1 })
          .toArray(),
        collection.findOne({ turn: { $lt: firstTurn } }, { sort: { turn: -1 } }),
        marketIndexIntradayCollection(db)
          .find({
            exchange: sector ? `sector:${sector}` : exchange,
            turn: { $gte: Math.max(1, firstTurn - 1), $lte: lastTurn },
          })
          .project<MarketIndexIntraday>({
            turn: 1,
            open: 1,
            last: 1,
            high: 1,
            low: 1,
            prints: 1,
            updatedAt: 1,
          })
          .sort({ turn: 1 })
          .toArray(),
      ]);
      const capFor = (h: MarketCapHistory): number =>
        sector
          ? (h.bySector?.[sector] ?? 0)
          : exchange === "global"
            ? h.globalMarketCap
            : (h.exchangeCaps?.[exchange]?.marketCap ??
              (exchange === "nyse" ? h.nyseMarketCap : exchange === "ftse" ? h.ftseMarketCap : 0));
      const intraday = new Map(intradayRows.map((r) => [r.turn, r]));
      // Scope before grouping so other venues cannot consume the limit or poison the sum.
      const corps =
        venueCountry || sector
          ? await corporationsCollection(db)
              .find({
                ...(venueCountry ? { countryId: venueCountry } : {}),
                ...(sector
                  ? {
                      type: sector,
                    }
                  : {}),
              })
              .project({ _id: 1 })
              .toArray()
          : null;
      const finiteTotal = {
        $and: [
          { $isNumber: "$totalAnchor" },
          { $gte: ["$totalAnchor", 0] },
          { $lte: ["$totalAnchor", Number.MAX_VALUE] },
        ],
      };
      const [turnover, actions] = await Promise.all([
        shareTradeHistoryCollection(db)
          .aggregate<{ _id: number; volume: number; invalidTrades: number }>(
            [
              {
                $match: {
                  turn: { $gte: firstTurn, $lte: lastTurn },
                  kind: { $in: TURNOVER_KINDS },
                  shares: { $gt: 0 },
                  ...(corps ? { corporationId: { $in: corps.map((c) => c._id) } } : {}),
                },
              },
              {
                $group: {
                  _id: "$turn",
                  volume: { $sum: { $cond: [finiteTotal, "$totalAnchor", 0] } },
                  invalidTrades: { $sum: { $cond: [finiteTotal, 0, 1] } },
                },
              },
            ],
            { maxTimeMS: CANDLES_AGG_MAX_TIME_MS }
          )
          .toArray(),
        shareTradeHistoryCollection(db)
          .aggregate<{ _id: { turn: number; kind: string }; count: number }>(
            [
              {
                $match: {
                  turn: { $gte: firstTurn, $lte: lastTurn },
                  kind: { $in: ["stock_split", "reverse_split"] },
                  ...(corps ? { corporationId: { $in: corps.map((c) => c._id) } } : {}),
                },
              },
              { $group: { _id: { turn: "$turn", kind: "$kind" }, count: { $sum: 1 } } },
            ],
            { maxTimeMS: CANDLES_AGG_MAX_TIME_MS }
          )
          .toArray(),
      ]);
      const actionsByTurn = new Map<number, string[]>();
      for (const action of actions) {
        const notes = actionsByTurn.get(action._id.turn) ?? [];
        notes.push(
          `${action.count} ${action._id.kind === "stock_split" ? "stock split" : "reverse split"} ${action.count === 1 ? "event" : "events"} recorded`
        );
        actionsByTurn.set(action._id.turn, notes);
      }
      const volumes = new Map(turnover.map((r) => [r._id, r]));
      const inputs: CandleInput[] = [];
      let prior: MarketCapHistory | null = previous;
      let invalidPriceTurns = 0;
      for (const h of history) {
        const cap = capFor(h);
        const time = Math.floor(new Date(h.createdAt).getTime() / 1000);
        if (!Number.isFinite(cap) || cap < 0 || !Number.isFinite(time)) {
          invalidPriceTurns++;
          continue;
        }
        const notes: string[] = [...(actionsByTurn.get(h.turn) ?? [])];
        if (prior && prior.turn + 1 !== h.turn)
          notes.push(`Missing turn history between T${prior.turn} and T${h.turn}`);
        if (prior && prior.listingUniverse !== h.listingUniverse)
          notes.push("Listing coverage changed; capitalization levels are not directly comparable");
        const removed =
          exchange === "global" ? h.removedMarketCap : h.exchangeCaps?.[exchange]?.removedMarketCap;
        if (!sector && removed && removed > 0)
          notes.push("Listed constituents removed; total capitalization includes the removal");
        if (prior && capFor(prior) > 0 && Math.abs(cap / capFor(prior) - 1) >= 0.5)
          notes.push("Large recorded valuation change; not a verified investment return");
        inputs.push({
          turn: h.turn,
          time,
          cap: Math.round(cap),
          volume: volumes.get(h.turn)?.volume ?? 0,
          invalidVolumeTrades: volumes.get(h.turn)?.invalidTrades ?? 0,
          notes,
        });
        prior = h;
      }
      // A refreshed live print can precede the next end-of-turn history row.
      for (const row of intradayRows) {
        if (
          row.turn <= (inputs.at(-1)?.turn ?? latest.turn) ||
          row.turn < firstTurn ||
          !Number.isFinite(row.last)
        )
          continue;
        inputs.push({
          turn: row.turn,
          time: Math.floor(new Date(row.updatedAt).getTime() / 1000),
          cap: row.last,
          volume: volumes.get(row.turn)?.volume ?? 0,
          invalidVolumeTrades: volumes.get(row.turn)?.invalidTrades ?? 0,
        });
      }
      const raw = buildCandles(
        inputs,
        intraday,
        previous && Number.isFinite(capFor(previous))
          ? {
              turn: previous.turn,
              time: Math.floor(new Date(previous.createdAt).getTime() / 1000),
              cap: capFor(previous),
              volume: 0,
            }
          : undefined
      );
      const bucketTurns = chartBucketTurns(turns, lastTurn - firstTurn + 1);
      let points = bucketCandles(raw, bucketTurns);
      let resolution: "15m" | "turn" = "turn";
      if (bucketTurns === 1 && turns !== 0 && turns <= QUARTER_RANGE_MAX_TURNS) {
        const ticks = await marketCapTicksCollection(db)
          .find({
            exchange: sector ? `sector:${sector}` : exchange,
            turn: { $gte: firstTurn, $lte: lastTurn },
          })
          .project<MarketCapTick>({ turn: 1, at: 1, open: 1, high: 1, low: 1, last: 1, prints: 1 })
          .sort({ at: 1 })
          .toArray();
        if (ticks.length > 0) {
          // Executable turnover per quarter from trade timestamps.
          const quarterTurnover = await shareTradeHistoryCollection(db)
            .aggregate<{ _id: Date; volume: number }>(
              [
                {
                  $match: {
                    createdAt: { $gte: ticks[0].at },
                    kind: { $in: TURNOVER_KINDS },
                    shares: { $gt: 0 },
                    ...(corps ? { corporationId: { $in: corps.map((c) => c._id) } } : {}),
                  },
                },
                {
                  $group: {
                    _id: { $dateTrunc: { date: "$createdAt", unit: "minute", binSize: 15 } },
                    volume: { $sum: { $cond: [finiteTotal, "$totalAnchor", 0] } },
                  },
                },
              ],
              { maxTimeMS: CANDLES_AGG_MAX_TIME_MS }
            )
            .toArray();
          points = mergeQuarterCandles(
            points,
            ticks.map((t) => ({
              turn: t.turn,
              time: Math.floor(new Date(t.at).getTime() / 1000),
              open: t.open,
              high: t.high,
              low: t.low,
              last: t.last,
              prints: t.prints,
            })),
            new Map(
              quarterTurnover.map((r) => [
                Math.floor(new Date(r._id).getTime() / 1000 / QUARTER_SECONDS) * QUARTER_SECONDS,
                r.volume,
              ])
            )
          );
          resolution = "15m";
        }
      }
      const calendar = gameState ? gameDateAnchorFromState(gameState) : null;
      const asOf = intradayRows.at(-1)?.updatedAt ?? history.at(-1)?.createdAt ?? null;
      return {
        exchange,
        sector,
        turns,
        metric: "raw-market-cap",
        bucketed: bucketTurns > 1,
        bucketTurns,
        resolution,
        points,
        intradayTurns: raw.filter((c) => c.intraday).length,
        totalTurns: raw.length,
        windowTurns: lastTurn - firstTurn + 1,
        firstIntradayTurn: raw.find((c) => c.intraday)?.turn ?? null,
        calendar,
        asOf,
        latestTurn: points.at(-1)?.endTurn ?? null,
        missingTurns: inputs.length ? lastTurn - inputs[0].turn + 1 - inputs.length : 0,
        invalidPriceTurns,
        invalidVolumeTrades: turnover.reduce((sum, r) => sum + r.invalidTrades, 0),
        volumeCoverage: "Recorded executable fills; invalid records excluded and flagged",
      };
    })().catch((err) => {
      if (candlesCache.peek(db)?.get(cacheKey)?.promise === payloadPromise) {
        candlesCache.peek(db)?.delete(cacheKey);
      }
      throw err;
    });
    bucket.set(cacheKey, { expiresAt: cacheNow + CANDLES_CACHE_TTL_MS, promise: payloadPromise });
    return conditionalJson(request, await payloadPromise);
  } catch (error) {
    return handleRouteError(error);
  }
}
