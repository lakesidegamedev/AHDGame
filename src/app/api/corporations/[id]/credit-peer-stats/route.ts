import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { getAuthUser } from "@/lib/auth";
import { shouldRedactCorporationForViewer } from "@/lib/corporations/reservedCorporateHoldings";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import type { Corporation } from "@/lib/db/types/corporation";
import { getBondCouponRate } from "@/lib/constants/bonds";
import { loadCountryExpectedInflationForBonds } from "@/lib/bonds/expectedInflationSpread";
import { getCountryConfig } from "@/lib/constants/countries";
import { CREDIT_RATINGS, type CreditRating } from "@/lib/db/types/centralBank";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getTurnReferenceData } from "@/lib/corporations/turnReferenceData";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

interface RouteParams {
  params: Promise<{ id: string }>;
}

function parseRating(s: string | undefined): CreditRating {
  if (s && (CREDIT_RATINGS as readonly string[]).includes(s)) return s as CreditRating;
  return "BBB";
}

/**
 * GET /api/corporations/[id]/credit-peer-stats
 * Benchmarks vs other corporations in the same country (and same sector type) using denormalized snapshots.
 */
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const db = await getDb();

    const [resolved, gameState, authUser] = await Promise.all([
      resolveCorporation(db, id),
      getCachedGameStateCore(db),
      getAuthUser().catch(() => null),
    ]);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const currentTurn = gameState?.currentTurn ?? 0;

    const countryId = corporation.countryId;
    const sectorType = corporation.type;

    // Scope the corps scan by country in the DB rather than filtering in
    // memory. Share the centralBanks load with other corp-detail routes via
    // the per-turn cache.
    const [sameCountryCorps, refData, expectedInflation] = await Promise.all([
      corporationsCollection(db)
        .find({ countryId })
        .project<
          Pick<
            Corporation,
            "_id" | "type" | "isPrivate" | "creditCompositeSnapshot" | "creditRatingSnapshot"
          >
        >({
          _id: 1,
          type: 1,
          isPrivate: 1,
          creditCompositeSnapshot: 1,
          creditRatingSnapshot: 1,
        })
        .toArray(),
      getTurnReferenceData(db, currentTurn),
      loadCountryExpectedInflationForBonds(db, countryId),
    ]);
    const { centralBanks } = refData;

    const prime =
      centralBanks.find((b) => b.countryId === countryId)?.primeRate ??
      getCountryConfig(countryId).centralBank.defaultPrimeRate;

    // Fog of war: creditCompositeSnapshot is private on redacted corps, so
    // do not return it verbatim to anonymous callers, and count only public
    // corps in peer aggregates. `you` answers only for insiders.
    const redact = await shouldRedactCorporationForViewer(
      db,
      corporation,
      authUser?.userId ?? undefined,
      authUser?.isAdmin === true,
      false,
      authUser?.activeCharacterId
    );

    const selfId = corporation._id.toString();
    const sameCountry = sameCountryCorps.filter(
      (c) =>
        c._id.toString() !== selfId &&
        c.isPrivate !== true &&
        typeof c.creditCompositeSnapshot === "number"
    );
    const sameSector = sameCountry.filter((c) => c.type === sectorType);

    function avgStats(peers: typeof sameCountry) {
      if (peers.length === 0) return null;
      let sumC = 0;
      let sumCoupon = 0;
      for (const p of peers) {
        sumC += p.creditCompositeSnapshot ?? 0;
        sumCoupon += getBondCouponRate(
          prime,
          parseRating(p.creditRatingSnapshot),
          undefined,
          expectedInflation
        );
      }
      const n = peers.length;
      return {
        n,
        avgComposite: Math.round((sumC / n) * 10) / 10,
        avgNewIssueCouponPct: Math.round((sumCoupon / n) * 100) / 100,
      };
    }

    return NextResponse.json({
      countryId,
      sectorType,
      you: redact
        ? null
        : {
            composite: corporation.creditCompositeSnapshot ?? null,
            rating: corporation.creditRatingSnapshot ?? null,
          },
      countryPeers: avgStats(sameCountry),
      sectorPeers: avgStats(sameSector),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
