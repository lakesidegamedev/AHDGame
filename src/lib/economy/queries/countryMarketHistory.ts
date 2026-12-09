import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import { ALL_EXCHANGES } from "@/lib/constants/exchangeRegistryTables";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { marketCapHistoryCollection } from "@/lib/db/repositories/marketCapHistory";
import { normalizeHistoryTurns } from "@/lib/economy/rules/macroHistory";

export interface CountryMarketHistory {
  countryId: CountryId;
  exchange: string | null;
  turns: number;
  points: { turn: number; year: null; marketCap: number }[];
}

/** Recorded capitalization is in the shared anchor currency, not local currency. */
export async function buildCountryMarketHistory(
  db: Db,
  countryId: CountryId,
  requestedTurns?: number | null,
  requestedUntil?: number | null
): Promise<CountryMarketHistory> {
  const turns = normalizeHistoryTurns(requestedTurns);
  const venue = ALL_EXCHANGES.find(
    (exchange) => exchange.countryId === countryId && exchange.kind === "market"
  );
  const empty: CountryMarketHistory = {
    countryId,
    exchange: venue?.apiKey ?? null,
    turns,
    points: [],
  };
  if (!venue) return empty;
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1 } }
  );
  const currentTurn = state?.currentTurn;
  if (typeof currentTurn !== "number" || !Number.isFinite(currentTurn)) return empty;
  const upper =
    typeof requestedUntil === "number" && Number.isFinite(requestedUntil)
      ? Math.min(Math.max(0, Math.floor(requestedUntil)), currentTurn)
      : currentTurn;
  const projection = {
    _id: 0,
    turn: 1,
    [`exchangeCaps.${venue.apiKey}.marketCap`]: 1,
    ...(venue.apiKey === "nyse" ? { nyseMarketCap: 1 } : {}),
    ...(venue.apiKey === "ftse" ? { ftseMarketCap: 1 } : {}),
  };
  const rows = await marketCapHistoryCollection(db)
    .find({ turn: { $gte: Math.max(0, upper - turns + 1), $lte: upper } }, { projection })
    .sort({ turn: 1 })
    .limit(turns)
    .toArray();
  const points = rows.flatMap((row) => {
    const venueData = row.exchangeCaps?.[venue.apiKey];
    const cap = venueData
      ? venueData.marketCap
      : venue.apiKey === "nyse"
        ? row.nyseMarketCap
        : venue.apiKey === "ftse"
          ? row.ftseMarketCap
          : undefined;
    return typeof cap === "number" && Number.isFinite(cap) && cap >= 0
      ? [{ turn: row.turn, year: null, marketCap: cap }]
      : [];
  });
  return { ...empty, points };
}
