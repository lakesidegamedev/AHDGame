// GET /api/pip/corp — Returns the player's corporation stats, commodity spot prices, and top corps.
// Auth: public; auth enriches playerCorp
// Errors: none
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { handleRouteError } from "@/lib/api/errors";
import { getCachedGameStateCore } from "@/lib/gameState";
import { COMMODITY_TYPES } from "@/lib/constants/commodities";
import type { Character } from "@/lib/db/types/character";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  fxRateForCorpFromMap,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { sectorEconomicRevenue } from "@/lib/corporations/sectorRevenueBasis";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";

// The six commodity types shown in the PiP Corp view
const PIP_COMMODITIES: CommodityType[] = [
  "oil",
  "steel",
  "electronics",
  "energy",
  "food",
  "chemicals",
];
// Validate all are in COMMODITY_TYPES at module load (type-safe via CommodityType union)
void COMMODITY_TYPES;

const PIP_CORP_TTL_MS = 60_000;

interface PipCorpGlobalSnapshot {
  expiresAt: number;
  commodities: Array<{ type: CommodityType; price: number; change24h: number }>;
  topCorpsBase: Array<{ id: string; name: string; revenuePerTurn: number; rank: number }>;
}

const pipCorpGlobalCache = new Map<string, PipCorpGlobalSnapshot>();
const pipCorpGlobalInflight = new Map<string, Promise<PipCorpGlobalSnapshot>>();

/** Test / admin seam: drop cached global PiP corporation snapshots. */
export function invalidatePipCorpCache(): void {
  pipCorpGlobalCache.clear();
  pipCorpGlobalInflight.clear();
}

async function loadGlobalPipCorpSnapshot(
  db: Awaited<ReturnType<typeof getDb>>,
  enabledCountries: CountryId[] | undefined
): Promise<PipCorpGlobalSnapshot> {
  const gameState = await getCachedGameStateCore();
  const currentTurn = gameState?.currentTurn ?? 0;

  const [currentPrices, prevPrices, topCorpDocs] = await Promise.all([
    commodityPricesCollection(db)
      .find(
        { commodity: { $in: PIP_COMMODITIES } },
        { projection: { commodity: 1, globalPrice: 1 } }
      )
      .toArray(),
    commodityPriceHistoryCollection(db)
      .find({ commodity: { $in: PIP_COMMODITIES }, turn: currentTurn - 1 })
      .project({ commodity: 1, globalPrice: 1 })
      .toArray() as Promise<{ commodity: CommodityType; globalPrice: number }[]>,
    corporationsCollection(db)
      .find(
        {
          ceoVacant: { $ne: true },
          ...(enabledCountries !== undefined && { countryId: { $in: enabledCountries } }),
        },
        { projection: { _id: 1, name: 1, countryId: 1, liquidCurrencyCode: 1 } }
      )
      .toArray(),
  ]);

  const topCorpIds = topCorpDocs.map((c) => c._id);
  const [allSectors, fxByCurrency] = await Promise.all([
    topCorpIds.length
      ? corporateSectorsCollection(db)
          .find({ corporationId: { $in: topCorpIds } })
          .project<{ corporationId: ObjectId; revenue: number; realizedRevenue?: number }>({
            corporationId: 1,
            revenue: 1,
            realizedRevenue: 1,
          })
          .toArray()
      : Promise.resolve([]),
    loadValuationFxRates(db),
  ]);

  const fxByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
  for (const c of topCorpDocs) {
    fxByCorpId.set(c._id.toString(), {
      code: resolveCorpLiquidCurrencyCode(c),
      rate: fxRateForCorpFromMap(c, fxByCurrency),
    });
  }

  const revenueAnchorMap = new Map<string, number>();
  for (const sector of allSectors) {
    const key = sector.corporationId.toString();
    const fx = fxByCorpId.get(key);
    const revenueAnchor = readCorpEconomicAnchor(
      sectorEconomicRevenue(sector),
      fx?.code,
      fx?.rate ?? 1
    );
    revenueAnchorMap.set(key, (revenueAnchorMap.get(key) ?? 0) + revenueAnchor);
  }

  const topCorpsBase = topCorpDocs
    .map((c) => ({ corp: c, revenueAnchor: revenueAnchorMap.get(c._id.toString()) ?? 0 }))
    .sort((a, b) => b.revenueAnchor - a.revenueAnchor)
    .slice(0, 5)
    .map(({ corp, revenueAnchor }, i) => ({
      id: corp._id.toString(),
      name: corp.name,
      revenuePerTurn: revenueAnchor,
      rank: i + 1,
    }));

  const prevPriceMap = new Map(prevPrices.map((p) => [p.commodity, p.globalPrice]));
  const commodities = PIP_COMMODITIES.map((type) => {
    const current = currentPrices.find((p) => p.commodity === type);
    const prevPrice = prevPriceMap.get(type) ?? current?.globalPrice ?? 0;
    const price = current?.globalPrice ?? 0;
    const change24h =
      prevPrice > 0 ? Math.round(((price - prevPrice) / prevPrice) * 10000) / 100 : 0;
    return { type, price, change24h };
  });

  return { expiresAt: Date.now() + PIP_CORP_TTL_MS, commodities, topCorpsBase };
}

async function getGlobalPipCorpSnapshot(
  db: Awaited<ReturnType<typeof getDb>>,
  enabledCountries: CountryId[] | undefined
): Promise<PipCorpGlobalSnapshot> {
  if (typeof db.databaseName !== "string" || db.databaseName.length === 0) {
    return loadGlobalPipCorpSnapshot(db, enabledCountries);
  }
  const scope = enabledCountries ? [...enabledCountries].sort().join(",") : "admin";
  const key = `${db.databaseName}:${scope}`;
  const now = Date.now();
  const cached = pipCorpGlobalCache.get(key);
  if (cached && now < cached.expiresAt) return cached;
  const inflight = pipCorpGlobalInflight.get(key);
  if (inflight) return inflight;
  const promise = loadGlobalPipCorpSnapshot(db, enabledCountries)
    .then((snapshot) => {
      pipCorpGlobalCache.set(key, snapshot);
      return snapshot;
    })
    .finally(() => {
      pipCorpGlobalInflight.delete(key);
    });
  pipCorpGlobalInflight.set(key, promise);
  return promise;
}

export async function GET() {
  try {
    const db = await getDb();
    const authUser = await getAuthUser();
    const isAdmin = authUser?.isAdmin === true;

    const [character, enabledCountries] = await Promise.all([
      authUser
        ? charactersCollection(db).findOne(
            { userId: new ObjectId(authUser.userId) },
            { projection: { _id: 1 } }
          )
        : Promise.resolve<Character | null>(null),
      isAdmin ? Promise.resolve(undefined) : getEnabledCountryIds(),
    ]);

    const [globalSnapshot, corp] = await Promise.all([
      getGlobalPipCorpSnapshot(db, enabledCountries),
      character
        ? corporationsCollection(db).findOne(
            {
              ceoId: character._id,
              ceoVacant: { $ne: true },
              imfInstitution: { $ne: true },
            },
            { projection: { _id: 1, name: 1, type: 1, liquidCurrencyCode: 1 } }
          )
        : Promise.resolve(null),
    ]);

    let playerCorp = null;
    if (corp) {
      const sectors = await corporateSectorsCollection(db)
        .find({ corporationId: corp._id })
        .project<Pick<CorporateSector, "revenue" | "realizedRevenue">>({
          revenue: 1,
          realizedRevenue: 1,
        })
        .toArray();
      const revenuePerTurn = sectors.reduce((sum, s) => sum + sectorEconomicRevenue(s), 0);
      playerCorp = {
        id: corp._id.toString(),
        name: corp.name,
        type: corp.type,
        revenuePerTurn,
        liquidCurrencyCode: corp.liquidCurrencyCode ?? null,
      };
    }

    const topCorps = globalSnapshot.topCorpsBase.map((row) => ({
      ...row,
      isPlayerCorp: playerCorp ? row.id === playerCorp.id : false,
    }));

    return NextResponse.json(
      { playerCorp, commodities: globalSnapshot.commodities, topCorps },
      {
        headers: {
          // Response includes viewer-specific playerCorp and isPlayerCorp flags.
          "Cache-Control": "private, no-store",
        },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
