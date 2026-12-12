/**
 * Live counterparty directory for direct CEO-to-CEO supply contract requests
 * from the CEO Office, replacing the old global Supply Offer Board.
 */
import { NextResponse } from "next/server";
import type { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { COMMODITY_TYPES, type CommodityType } from "@/lib/constants/commodities";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { evaluateNppContractOffer } from "@/lib/stores/rules/stock/contracts";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const COMMODITY_SET: ReadonlySet<string> = new Set(COMMODITY_TYPES);

export interface DirectContractCounterparty {
  corpId: string;
  name: string;
  ticker: string | null;
  isNpp: boolean;
  countryId: string;
  sectorCount: number;
  estimatedUnitsPerDay: number;
  sellThrough: number | null;
  sellToRetailPool: boolean;
  /** Quick NPP response hint at a -5% glut discount when acting as a supplier. */
  glutDiscountLikelyAccepted: boolean | null;
}

/**
 * GET /api/corporations/[id]/supply-agreements/counterparties?role=buyer|seller&commodity=food
 * Lists active corporations that produce (when role=buyer) or retail/consume
 * (when role=seller) the requested commodity so a CEO can send a direct supply
 * contract request without browsing a global listing board.
 */
export async function listSupplyContractCounterparties(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const url = new URL(request.url);
    const role = url.searchParams.get("role") === "seller" ? "seller" : "buyer";
    const rawCommodity = url.searchParams.get("commodity") ?? "consumer_goods";
    if (!COMMODITY_SET.has(rawCommodity)) {
      return errorResponse(400, "Invalid commodity");
    }
    const commodity = rawCommodity as CommodityType;

    const db = await getDb();
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const ceoCheck = requireCeo(resolved.corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const selfId = resolved.corporation._id;
    const sectorsCol = corporateSectorsCollection(db);

    const sectorFilter =
      role === "buyer"
        ? {
            corporationId: { $ne: selfId },
            mothballed: { $ne: true },
            [`outputUnitsByCommodity.${commodity}`]: { $gt: 0 },
          }
        : {
            corporationId: { $ne: selfId },
            mothballed: { $ne: true },
            sectorType: "retail" as const,
          };

    const matchingSectors = await sectorsCol
      .find(sectorFilter, {
        projection: {
          corporationId: 1,
          countryId: 1,
          sectorType: 1,
          capitalStock: 1,
          activeCapacityPercent: 1,
          outputUnitsByCommodity: 1,
          producedUnits: 1,
          soldUnits: 1,
          sellToRetailPool: 1,
        },
      })
      .limit(200)
      .toArray();

    const byCorp = new Map<
      string,
      {
        corpObjectId: ObjectId;
        sectorCount: number;
        estimatedUnitsPerDay: number;
        producedTotal: number;
        soldTotal: number;
        sellToRetailPool: boolean;
      }
    >();

    for (const s of matchingSectors) {
      const cid = s.corporationId.toString();
      const cur = byCorp.get(cid) ?? {
        corpObjectId: s.corporationId,
        sectorCount: 0,
        estimatedUnitsPerDay: 0,
        producedTotal: 0,
        soldTotal: 0,
        sellToRetailPool: true,
      };
      cur.sectorCount += 1;
      if (role === "buyer") {
        const out = s.outputUnitsByCommodity?.[commodity] ?? 0;
        cur.estimatedUnitsPerDay += Math.max(0, out);
        cur.producedTotal += Math.max(0, s.producedUnits ?? out);
        cur.soldTotal += Math.max(0, s.soldUnits ?? 0);
        if (s.sellToRetailPool === false) cur.sellToRetailPool = false;
      } else {
        const active = Math.min(1, Math.max(0, (s.activeCapacityPercent ?? 100) / 100));
        cur.estimatedUnitsPerDay += Math.max(0, (s.capitalStock ?? 0) * active);
      }
      byCorp.set(cid, cur);
    }

    const corpObjectIds = [...byCorp.values()].map((v) => v.corpObjectId);
    const corps =
      corpObjectIds.length > 0
        ? await corporationsCollection(db)
            .find(
              { _id: { $in: corpObjectIds }, dissolvedAt: { $exists: false } },
              { projection: { name: 1, tickerSymbol: 1, countryId: 1, ceoType: 1, userId: 1 } }
            )
            .toArray()
        : [];

    const counterparties: DirectContractCounterparty[] = corps
      .map((c) => {
        const stats = byCorp.get(c._id.toString())!;
        const isNpp = c.ceoType === "npp" || !c.userId;
        const sellThrough =
          role === "buyer" && stats.producedTotal > 0
            ? Math.min(1, stats.soldTotal / stats.producedTotal)
            : null;
        const glutHint =
          isNpp && role === "buyer" && sellThrough != null
            ? evaluateNppContractOffer({
                role: "supplier",
                beforeProfit: sellThrough - 0.65,
                afterProfit: Math.min(1, sellThrough + 0.15) * 0.95 - 0.65,
                beforeSellThrough: sellThrough,
                afterSellThrough: Math.min(1, sellThrough + 0.15),
                priceOffset: -0.05,
              }).accepted
            : null;

        return {
          corpId: c._id.toString(),
          name: c.name,
          ticker: c.tickerSymbol ?? null,
          isNpp,
          countryId: c.countryId,
          sectorCount: stats.sectorCount,
          estimatedUnitsPerDay: Math.round(stats.estimatedUnitsPerDay),
          sellThrough,
          sellToRetailPool: stats.sellToRetailPool,
          glutDiscountLikelyAccepted: glutHint,
        };
      })
      .sort(
        (a, b) => b.estimatedUnitsPerDay - a.estimatedUnitsPerDay || a.name.localeCompare(b.name)
      )
      .slice(0, 40);

    return NextResponse.json({ role, commodity, counterparties });
  } catch (error) {
    return handleRouteError(error);
  }
}
