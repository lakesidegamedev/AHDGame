import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { checkRateLimit, rateLimitResponse, BOT_FINANCIAL_LIMITS } from "@/lib/api/rateLimit";
import type { CorporateSector } from "@/lib/db/types/corporation";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  isOperatingSectorType,
  OPERATING_SECTOR_TYPES,
} from "@/lib/constants/corporations";

import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import {
  COUNTRY_CURRENCY_MAP,
  CURRENCY_ANCHOR_COUNTRY,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import {
  fxRateForCorpFromMap,
  fxRateForSectorHostFromMap,
  loadValuationFxRates,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
  type CorpCapitalCurrencyInfo,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { shareRevenueOf } from "@/lib/corporations/rules/marketShareBasis";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { usersCollection } from "@/lib/db/repositories/users";

const PAGE_SIZE = 15;

const COUNTRY_IDS: CountryId[] = [...COUNTRY_ORDER];

function roundMarketSharePercent(revenue: number, totalMarket: number): number {
  if (totalMarket <= 0) return 0;
  return Math.min(100, Math.round((revenue / totalMarket) * 10000) / 100);
}

const DISPLAY_MODE_PREFERENCES = new Set(["local", "home", "internal"]);

function explicitDisplayCurrency(preference: string | undefined): string | null {
  if (!preference || DISPLAY_MODE_PREFERENCES.has(preference)) return null;
  return preference in CURRENCY_ANCHOR_COUNTRY ? preference : null;
}

async function suggestedCurrencyForDiscordUser(db: Db, discordId: string): Promise<string | null> {
  const linkedUser = await usersCollection(db).findOne(
    { discordId },
    {
      projection: {
        _id: 1,
        accountCountryId: 1,
        activeCharacterId: 1,
        activeCharacterType: 1,
        activeImperialCharacterId: 1,
      },
    }
  );
  if (!linkedUser) return null;
  type CurrencyCharacter = { countryId?: string; displayCurrencyPreference?: string };
  let character: CurrencyCharacter | null = null;
  if (linkedUser.activeCharacterType === "imperial" && linkedUser.activeImperialCharacterId) {
    character = (await imperialCharactersCollection(db).findOne(
      { _id: linkedUser.activeImperialCharacterId, userId: linkedUser._id },
      { projection: { countryId: 1, displayCurrencyPreference: 1 } }
    )) as CurrencyCharacter | null;
  } else {
    character = (await charactersCollection(db).findOne(
      {
        ...(linkedUser.activeCharacterId
          ? { _id: linkedUser.activeCharacterId, userId: linkedUser._id }
          : { userId: linkedUser._id }),
      },
      { projection: { countryId: 1, displayCurrencyPreference: 1 } }
    )) as CurrencyCharacter | null;
  }
  const preferred = explicitDisplayCurrency(character?.displayCurrencyPreference);
  if (preferred) return preferred;
  if (character?.countryId) {
    const home = COUNTRY_CURRENCY_MAP[character.countryId as CountryId];
    if (home) return home;
  }
  if (linkedUser.accountCountryId) {
    return COUNTRY_CURRENCY_MAP[linkedUser.accountCountryId] ?? null;
  }
  return null;
}

// GET /api/discord-bot/marketshare — Returns corporate market share for a given sector type, optionally scoped by country or state.
// Auth: requireAdminOrApiKey
// Errors: 400, 401, 404
export async function GET(request: Request) {
  try {
    if (!requireBotToken(request)) {
      return errorResponse(401, "Unauthorized");
    }

    const rateLimit = checkRateLimit(
      "discord-bot:marketshare",
      BOT_FINANCIAL_LIMITS.maxRequests,
      BOT_FINANCIAL_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const url = new URL(request.url);
    const requestedType = url.searchParams.get("type");
    const countryParam = url.searchParams.get("country") as CountryId | null;
    const stateIdParam = url.searchParams.get("state");
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10));
    const discordIdParam = url.searchParams.get("discordId");

    if (!isOperatingSectorType(requestedType)) {
      return errorResponse(
        400,
        `Must provide a valid type. Options: ${OPERATING_SECTOR_TYPES.join(", ")}`
      );
    }
    const sectorType = requestedType;
    const laneFilter = { sectorType: sectorType };

    if (countryParam && !COUNTRY_IDS.includes(countryParam)) {
      return errorResponse(400, `Invalid country. Options: ${COUNTRY_IDS.join(", ")}`);
    }

    const db = await getDb();

    // Look up the Discord user's linked character currency for default display in the bot.
    const suggestedCurrencyCode = discordIdParam
      ? await suggestedCurrencyForDiscordUser(db, discordIdParam)
      : null;

    const allStates = await statesCollection(db)
      .find({})
      .project<{ _id: string; name: string; gdp: number; countryId: CountryId }>({
        _id: 1,
        name: 1,
        gdp: 1,
        countryId: 1,
      })
      .toArray();

    const stateById = new Map(allStates.map((s) => [s._id, s]));

    let scopedStates: typeof allStates;
    let scopeStateName: string | null = null;

    if (stateIdParam) {
      const st = stateById.get(stateIdParam);
      if (!st) {
        return errorResponse(404, "State not found", { extra: { found: false } });
      }
      const stateCountry = st.countryId;
      if (countryParam && stateCountry !== countryParam) {
        return errorResponse(400, `State ${stateIdParam} is not in country ${countryParam}`, {
          extra: { found: false },
        });
      }
      scopedStates = [st];
      scopeStateName = st.name;
    } else if (countryParam) {
      scopedStates = allStates.filter((s) => s.countryId === countryParam);
    } else {
      scopedStates = allStates;
    }

    const scopedStateIds = new Set(scopedStates.map((s) => s._id));

    const [sectorsInScope, fxByCurrency] = await Promise.all([
      corporateSectorsCollection(db)
        .find({
          ...laneFilter,
          stateId: { $in: [...scopedStateIds] },
        })
        .project<
          Pick<
            CorporateSector,
            | "_id"
            | "corporationId"
            | "stateId"
            | "countryId"
            | "revenue"
            | "realizedRevenue"
            | "capitalStock"
            | "plantCount"
          >
        >({
          _id: 1,
          corporationId: 1,
          stateId: 1,
          countryId: 1,
          revenue: 1,
          realizedRevenue: 1,
          capitalStock: 1,
          plantCount: 1,
        })
        .toArray(),
      loadValuationFxRates(db),
    ]);

    const corpIds = [...new Set(sectorsInScope.map((sec) => sec.corporationId.toString()))]
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));

    const corporations =
      corpIds.length > 0
        ? await corporationsCollection(db)
            .find({ _id: { $in: corpIds } })
            .project<
              {
                _id: import("mongodb").ObjectId;
                name: string;
                sequentialId?: number;
                brandColor?: string;
                countryOwnerId?: CountryId;
              } & CorpCapitalCurrencyInfo
            >({
              _id: 1,
              name: 1,
              sequentialId: 1,
              brandColor: 1,
              countryOwnerId: 1,
              countryId: 1,
              liquidCurrencyCode: 1,
            })
            .toArray()
        : [];

    const corpMap = new Map(corporations.map((c) => [c._id.toString(), c]));
    const fxByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
    for (const corp of corporations) {
      fxByCorpId.set(corp._id.toString(), {
        code: resolveCorpLiquidCurrencyCode(corp),
        rate: fxRateForCorpFromMap(corp, fxByCurrency),
      });
    }

    // Convert each sector at its OWN host rate. `corporateSectors.revenue` is
    // stored in the SECTOR's host currency, not the corp's, so converting at the
    // corp's rate inflates revenue by the FX gap and corrupts the ranking.
    const revenueAnchorByCorp = new Map<string, number>();
    const ownedRevenueAnchorByState = new Map<string, number>();
    for (const sec of sectorsInScope) {
      const id = sec.corporationId.toString();
      const corp = corpMap.get(id);
      const revenueAnchor = readCorpEconomicAnchor(
        shareRevenueOf(sec),
        resolveSectorHostCurrencyCode(sec, corp),
        fxRateForSectorHostFromMap(sec, corp, fxByCurrency)
      );
      revenueAnchorByCorp.set(id, (revenueAnchorByCorp.get(id) ?? 0) + revenueAnchor);
      ownedRevenueAnchorByState.set(
        sec.stateId,
        (ownedRevenueAnchorByState.get(sec.stateId) ?? 0) + revenueAnchor
      );
    }

    type Row = {
      corporationId: string;
      corporationName: string;
      corporationSequentialId: number | null;
      brandColor: string | null;
      countryId: string | null;
      liquidCurrencyCode: string | null;
      revenue: number;
      revenueAnchor: number;
      marketSharePercent: number;
      isNatcorp: boolean;
    };

    const companies: Row[] = [];
    let totalOwnedRevenue = 0;

    for (const [corpId, revenueAnchor] of revenueAnchorByCorp) {
      const corp = corpMap.get(corpId);
      totalOwnedRevenue += revenueAnchor;
      // The displayed figure is the anchor restated in the corp's own currency.
      const corpFx = fxByCorpId.get(corpId);
      companies.push({
        corporationId: corpId,
        corporationName: corp?.name ?? "Unknown",
        corporationSequentialId: corp?.sequentialId ?? null,
        brandColor: corp?.brandColor ?? null,
        countryId: corp?.countryId ?? null,
        liquidCurrencyCode: resolveCorpLiquidCurrencyCode(corp) ?? null,
        revenue: Math.round(writeCorpEconomicLocal(revenueAnchor, corpFx?.code, corpFx?.rate ?? 1)),
        // Placeholder — recalculated below once totalOwnedRevenue is known.
        revenueAnchor: Math.round(revenueAnchor),
        marketSharePercent: 0,
        isNatcorp: !!corp?.countryOwnerId,
      });
    }

    // Market share is revenue over total owned revenue, so shares sum to 100%.
    const effectiveMarket = totalOwnedRevenue;
    for (const company of companies) {
      company.marketSharePercent = roundMarketSharePercent(company.revenueAnchor, effectiveMarket);
    }

    companies.sort(
      (a, b) => b.marketSharePercent - a.marketSharePercent || b.revenueAnchor - a.revenueAnchor
    );

    const totalMarket = totalOwnedRevenue;

    const totalItems = companies.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
    const clampedPage = Math.min(page, totalPages);
    const start = (clampedPage - 1) * PAGE_SIZE;
    const pageCompanies = companies.slice(start, start + PAGE_SIZE);

    const resolvedCountry = countryParam ?? (stateIdParam ? scopedStates[0]?.countryId : null);

    return NextResponse.json({
      found: totalItems > 0 || totalMarket > 0,
      sectorType,
      sectorLabel: OPERATING_SECTOR_TYPE_LABELS[sectorType],
      scope: {
        country: resolvedCountry,
        stateId: stateIdParam,
        stateName: scopeStateName,
      },
      totalMarket: Math.round(totalMarket),
      totalOwnedRevenue: Math.round(totalOwnedRevenue),
      // Kept at 0 so bot clients written against the old payload keep parsing.
      unownedRevenue: 0,
      unownedPercent: 0,
      page: clampedPage,
      totalPages,
      totalItems,
      pageSize: PAGE_SIZE,
      companies: pageCompanies,
      suggestedCurrencyCode,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
