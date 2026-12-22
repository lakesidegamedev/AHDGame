import { loadScopedBookSupplyTotals } from "@/lib/market/producerMarket/loadFundedCountryBooks";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getAuthUser } from "@/lib/auth";
import { shouldRedactCorporationForViewer } from "@/lib/corporations/reservedCorporateHoldings";
import {
  commodityOutputPoint,
  findCommodityOutputBasisChange,
  inferredBasis,
} from "@/lib/corporations/corpCommoditySnapshot";
import {
  buildSupplyingSectorTypesByCommodity,
  resolveAvailableCountryScopes,
  resolveScopedCommodityOutput,
} from "@/lib/corporations/rules/commodityShareHistory";
import type { CorporationHistory } from "@/lib/db/types/corporationHistory";
import type { CommodityFlow } from "@/lib/db/types/commodityFlow";
import type { CommodityType } from "@/lib/constants/commodities";
import { COMMODITY_ICONS, COMMODITY_LABELS, COMMODITY_UNITS } from "@/lib/constants/commodities";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCore";
import type {
  CommodityHistoryCountryScope,
  CommodityHistoryPoint,
  CommodityHistorySeries,
} from "@/lib/corporations/types";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { statesCollection } from "@/lib/db/repositories/states";
import {
  COMPANY_BOOKS_KEPT_TURNS,
  companyBooksId,
  producerMarketCompanyBooksCollection,
  type ProducerMarketCompanyBooksDoc,
} from "@/lib/db/repositories/producerMarketCompanyBooks";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const KNOWN_COUNTRY_IDS = new Set<string>(COUNTRY_ORDER);

// Response contract types live in the domain layer so client components can
// import them without depending on this route module.
export type { CommodityHistoryPoint, CommodityHistorySeries };

// GET /api/corporations/[id]/commodity-history - Output share + global stockpile
// time series for commodities this corporation produces.
// Auth: public (private corps redacted for non-CEO viewers).
// Errors: 400, 404
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const url = new URL(request.url);
    const rawScope = (url.searchParams.get("scope") ?? "global").trim();
    const scopeLower = rawScope.toLowerCase();
    const requestedScope =
      scopeLower === "global" || scopeLower === "auto" ? scopeLower : rawScope.toUpperCase();
    if (
      requestedScope !== "global" &&
      requestedScope !== "auto" &&
      !KNOWN_COUNTRY_IDS.has(requestedScope)
    ) {
      return errorResponse(400, `Invalid scope: ${rawScope}`);
    }

    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const authUser = await getAuthUser().catch(() => null);
    const modViewEnabled =
      !authUser?.isAdmin &&
      authUser?.isModerator === true &&
      url.searchParams.get("modView") === "1";
    const cacheHeaders = {
      "Cache-Control": corporation.isPrivate
        ? "private, no-store, no-transform"
        : "public, s-maxage=120, stale-while-revalidate=300, no-transform",
    };

    if (
      await shouldRedactCorporationForViewer(
        db,
        corporation,
        authUser?.userId,
        authUser?.isAdmin === true,
        modViewEnabled,
        authUser?.activeCharacterId
      )
    ) {
      return NextResponse.json({ isPrivate: true, series: [] }, { headers: cacheHeaders });
    }

    const MAX_CHART_POINTS = 500;
    const defaultCountries: CommodityHistoryCountryScope[] = [
      { countryId: corporation.countryId, isHome: true },
    ];

    const history = await corporationHistoryCollection(db)
      .aggregate<
        Pick<
          CorporationHistory,
          | "turn"
          | "createdAt"
          | "commodityOutput"
          | "commodityOutputBasis"
          | "commodityOutputByCountry"
          | "sectorRevenueByTypeState"
        >
      >([
        { $match: { corporationId: corporation._id, commodityOutput: { $exists: true } } },
        { $sort: { turn: -1, createdAt: -1, _id: -1 } },
        {
          $group: {
            _id: "$turn",
            turn: { $first: "$turn" },
            createdAt: { $first: "$createdAt" },
            commodityOutput: { $first: "$commodityOutput" },
            commodityOutputBasis: { $first: "$commodityOutputBasis" },
            commodityOutputByCountry: { $first: "$commodityOutputByCountry" },
            sectorRevenueByTypeState: { $first: "$sectorRevenueByTypeState" },
          },
        },
        { $sort: { turn: 1 } },
        {
          $project: {
            _id: 0,
            turn: 1,
            createdAt: 1,
            commodityOutput: 1,
            commodityOutputBasis: 1,
            commodityOutputByCountry: 1,
            sectorRevenueByTypeState: 1,
          },
        },
      ])
      .toArray();

    if (history.length === 0) {
      return NextResponse.json(
        {
          homeCountryId: corporation.countryId,
          scope: requestedScope === "auto" ? "global" : requestedScope,
          availableCountries: defaultCountries,
          series: [],
        },
        { headers: cacheHeaders }
      );
    }

    const commoditySet = new Set<CommodityType>();
    for (const row of history) {
      if (!row.commodityOutput) continue;
      for (const key of Object.keys(row.commodityOutput)) {
        // History keeps retired commodities; only chart ones that still exist.
        if (key in COMMODITY_LABELS) commoditySet.add(key as CommodityType);
      }
    }
    const commodities = [...commoditySet];
    if (commodities.length === 0) {
      return NextResponse.json(
        {
          homeCountryId: corporation.countryId,
          scope: requestedScope === "auto" ? "global" : requestedScope,
          availableCountries: defaultCountries,
          series: [],
        },
        { headers: cacheHeaders }
      );
    }

    const minTurn = history[0].turn;
    const maxTurn = history[history.length - 1].turn;

    // Downsample to bounded chart points (same spirit as /history?full=1).
    let sampled = history;
    if (history.length > MAX_CHART_POINTS) {
      const stride = Math.ceil(history.length / MAX_CHART_POINTS);
      sampled = history.filter((row, i) => i % stride === 0 || i === history.length - 1);
    }
    const sampledTurns = sampled.map((r) => r.turn);

    const [gameStateDoc, corpSectors, stateDocs] = await Promise.all([
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { worldEpochId: 1 } }),
      corporateSectorsCollection(db)
        .find({ corporationId: corporation._id })
        .project<{ stateId: string; sectorType: string; revenue: number }>({
          stateId: 1,
          sectorType: 1,
          revenue: 1,
        })
        .toArray(),
      statesCollection(db)
        .find({})
        .project<{ _id: string; countryId: string }>({ _id: 1, countryId: 1 })
        .toArray(),
    ]);

    const worldEpochId = gameStateDoc?.worldEpochId ?? null;
    const corpIdStr = corporation._id.toString();
    const stateCountryMap = new Map<string, string>(stateDocs.map((s) => [s._id, s.countryId]));

    // Settled per-country company books are kept for the most recent turns.
    const recentTurns = sampledTurns.filter((t) => t >= maxTurn - COMPANY_BOOKS_KEPT_TURNS);
    const companyBookByKey = new Map<string, Map<string, number>>();
    const companyBookCountries = new Set<string>();
    if (worldEpochId && recentTurns.length > 0) {
      const bookIds = recentTurns.flatMap((t) =>
        commodities.map((c) => companyBooksId(worldEpochId, t, c))
      );
      const bookDocs = await producerMarketCompanyBooksCollection<ProducerMarketCompanyBooksDoc>(db)
        .find({ _id: { $in: bookIds } }, { projection: { turn: 1, commodity: 1, rows: 1 } })
        .toArray();
      for (const doc of bookDocs) {
        for (const row of doc.rows ?? []) {
          if (row.accountId !== corpIdStr || !(row.offered > 0) || !row.countryId) continue;
          const key = `${doc.commodity}:${doc.turn}`;
          let byCountry = companyBookByKey.get(key);
          if (!byCountry) {
            byCountry = new Map<string, number>();
            companyBookByKey.set(key, byCountry);
          }
          byCountry.set(row.countryId, (byCountry.get(row.countryId) ?? 0) + row.offered);
          companyBookCountries.add(row.countryId);
        }
      }
    }

    const availableCountries = resolveAvailableCountryScopes({
      homeCountryId: corporation.countryId,
      sectorCountryIds: corpSectors.map((s) => stateCountryMap.get(s.stateId)),
      historyRows: sampled,
      companyBookCountries,
      stateCountryMap,
      knownCountryIds: KNOWN_COUNTRY_IDS,
    });
    const singleActiveCountry =
      availableCountries.length === 1 ? availableCountries[0]!.countryId : null;
    const supplyingByCommodity = buildSupplyingSectorTypesByCommodity();

    const emptySet = new Set<string>();
    const resolveForTurn = (
      commodity: CommodityType,
      row: (typeof sampled)[number],
      scope: "global" | CountryId
    ) =>
      resolveScopedCommodityOutput({
        commodity,
        totalOutput: row.commodityOutput?.[commodity] ?? 0,
        scope,
        companyBookByCountry: companyBookByKey.get(`${commodity}:${row.turn}`),
        explicitByCountry: row.commodityOutputByCountry,
        sectorRevenueByTypeState: row.sectorRevenueByTypeState,
        stateCountryMap,
        supplyingSectorTypes: supplyingByCommodity.get(commodity) ?? emptySet,
        singleActiveCountry,
        fallbackSectors: corpSectors,
      });

    let effectiveScope: "global" | CountryId;
    if (requestedScope === "auto") {
      const homeHasOutput = commodities.some((commodity) =>
        sampled.some((row) => resolveForTurn(commodity, row, corporation.countryId).outputUnits > 0)
      );
      effectiveScope = homeHasOutput ? corporation.countryId : "global";
    } else {
      effectiveScope = requestedScope as "global" | CountryId;
    }

    const [flows, scopedBookTotals] = await Promise.all([
      commodityFlowsCollection(db)
        .find({
          commodity: { $in: commodities },
          turn: { $gte: minTurn, $lte: maxTurn },
        })
        .project<
          Pick<CommodityFlow, "commodity" | "turn" | "supplyUnits" | "stockUnits" | "byCountry">
        >({
          commodity: 1,
          turn: 1,
          supplyUnits: 1,
          stockUnits: 1,
          byCountry: 1,
        })
        .toArray(),
      loadScopedBookSupplyTotals(db, {
        commodities,
        turns: sampledTurns,
        countryId: effectiveScope === "global" ? null : effectiveScope,
        worldEpochId,
      }),
    ]);

    const flowByCommodityTurn = new Map<
      string,
      { supplyUnits: number | null; corporateSupplyUnits: number | null; stockUnits: number | null }
    >();
    for (const f of flows) {
      const fallbackSupply =
        effectiveScope === "global"
          ? f.supplyUnits
          : (f.byCountry?.[effectiveScope]?.supply ?? null);
      flowByCommodityTurn.set(`${f.commodity}:${f.turn}`, {
        supplyUnits: fallbackSupply,
        corporateSupplyUnits: null,
        stockUnits: f.stockUnits ?? null,
      });
    }
    for (const [key, totals] of scopedBookTotals) {
      const existing = flowByCommodityTurn.get(key);
      flowByCommodityTurn.set(key, {
        supplyUnits: totals.supply,
        corporateSupplyUnits: totals.corporateSupply,
        stockUnits: existing?.stockUnits ?? null,
      });
    }

    const series: CommodityHistorySeries[] = commodities.map((commodity) => {
      const points: CommodityHistoryPoint[] = [];
      for (const row of sampled) {
        const { outputUnits, estimated } = resolveForTurn(commodity, row, effectiveScope);
        if (!(outputUnits > 0)) continue;
        const flow = flowByCommodityTurn.get(`${commodity}:${row.turn}`);
        points.push(
          commodityOutputPoint(
            row.turn,
            outputUnits,
            flow ? { supplyUnits: flow.supplyUnits, stockUnits: flow.stockUnits } : undefined,
            inferredBasis(row),
            flow
              ? {
                  corporateSupplyUnits: flow.corporateSupplyUnits,
                  outputEstimated: estimated,
                }
              : estimated
                ? { outputEstimated: true }
                : undefined
          )
        );
      }
      return {
        commodity,
        label: COMMODITY_LABELS[commodity],
        icon: COMMODITY_ICONS[commodity],
        unit: COMMODITY_UNITS[commodity],
        points,
      };
    });

    series.sort((a, b) => {
      const aLast = a.points[a.points.length - 1]?.outputUnits ?? 0;
      const bLast = b.points[b.points.length - 1]?.outputUnits ?? 0;
      return bLast - aLast;
    });

    return NextResponse.json(
      {
        homeCountryId: corporation.countryId,
        scope: effectiveScope,
        availableCountries,
        series: series.filter((s) => s.points.length > 0),
        basisChange: findCommodityOutputBasisChange(history),
      },
      { headers: cacheHeaders }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
