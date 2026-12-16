import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { requireSpendableCorporateCash } from "@/lib/api/corporations/requireSpendableCash";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { bulkSiteActionSchema } from "@/lib/api/schemas/corporations";
import { parseJsonBody } from "@/lib/api/validate";
import { bulkAbandonBankImpact } from "@/lib/banking/capacityAllocation";
import { CAPACITY_BUILD_CANCEL_REFUND } from "@/lib/constants/capacityEconomy";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { queueUndeliveredCost } from "@/lib/corporations/buildDelivery";
import type {
  BulkSiteActionReview,
  BulkSiteActionRow,
} from "@/lib/corporations/rules/bulkSiteActions";
import { hasProtectedConstructionProperty } from "@/lib/corporations/securedConstructionProperty";
import { anchorToCorpLiquidCapital, getCorpFxRate } from "@/lib/currency/corporationCapital";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { getDb } from "@/lib/mongodb";
import { abandonOwnedSector } from "./abandonSector";
import { quoteSectorRetool } from "./quoteSectorRetool";
import { retoolOwnedSector } from "./setSectorStrategy";
import { rejectWhileTurnProcessing } from "./turnGuard";

type BulkRequest = z.infer<typeof bulkSiteActionSchema>;

async function reviewSelection(
  db: Db,
  corporation: Corporation,
  sectors: CorporateSector[],
  body: BulkRequest
): Promise<BulkSiteActionReview> {
  const abandoning = body.action === "abandon";
  const [regions, turn, fxRate, mode] = await Promise.all([
    statesCollection(db)
      .find({ _id: { $in: [...new Set(sectors.map((sector) => sector.stateId))] } })
      .project<{ _id: string; name: string }>({ name: 1 })
      .toArray(),
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
    abandoning ? getCorpFxRate(db, corporation) : 1,
    abandoning ? getMarketSystemModeForDb(db) : undefined,
  ]);
  const names = new Map(regions.map((region) => [region._id, region.name]));
  const sectorById = new Map(sectors.map((sector) => [sector._id.toHexString(), sector]));
  const ids = [...new Set(body.sectorIds.map((id) => id.toLowerCase()))];
  const plants = mode !== undefined && marketAtLeast(mode, "plants");

  async function reviewSite(id: string): Promise<BulkSiteActionRow> {
    const sector = sectorById.get(id);
    if (!sector) {
      return {
        id,
        name: "Unavailable site",
        region: "",
        status: "blocked",
        detail: "The company no longer owns this site.",
      };
    }
    const row = {
      id,
      name: sector.displayName || OPERATING_SECTOR_TYPE_LABELS[sector.sectorType],
      region: names.get(sector.stateId) ?? sector.stateId,
    };
    const marker = sector.constructionPropertyTransition;
    const resuming = abandoning && marker?.kind === "restore" && marker.key === `restore:${id}`;
    if (hasProtectedConstructionProperty(sector) && !resuming) {
      return {
        ...row,
        status: "blocked",
        detail: "This site's construction financing or property transfer is still open.",
      };
    }
    if (abandoning) {
      const refundDue = !resuming || marker.stage === "reserved" || marker.stage === "brandApplied";
      const anchor = refundDue
        ? queueUndeliveredCost(sector.buildQueue ?? [], turn?.currentTurn ?? 0) *
          CAPACITY_BUILD_CANCEL_REFUND
        : 0;
      return {
        ...row,
        status: "ready",
        refundLocal: Math.round(anchorToCorpLiquidCapital(anchor, corporation, fxRate)),
        hasBuiltCapacity: plants && (sector.capitalStock ?? 0) > 0,
      };
    }

    const pricing = await quoteSectorRetool(db, corporation, sector, body.strategyId!);
    if (!pricing.ok) return { ...row, status: "blocked", detail: pricing.error };
    return {
      ...row,
      status: "ready",
      retoolCostAnchor: pricing.quote.retoolCost,
      retoolCostLocal: anchorToCorpLiquidCapital(
        pricing.quote.retoolCost,
        corporation,
        pricing.corpFxRate
      ),
    };
  }

  const rows: BulkSiteActionRow[] = [];
  if (abandoning) {
    rows.push(...(await Promise.all(ids.map(reviewSite))));
  } else {
    // Bound the concurrent database reads in the existing retool quote.
    for (let offset = 0; offset < ids.length; offset += 8) {
      rows.push(...(await Promise.all(ids.slice(offset, offset + 8).map(reviewSite))));
    }
  }

  const ready = rows.filter((row) => row.status === "ready");
  const bankImpact = abandoning
    ? await bulkAbandonBankImpact(
        db,
        corporation,
        ready.map((row) => sectorById.get(row.id)!)
      )
    : null;
  const confirmation = createHash("sha256")
    .update(
      JSON.stringify([
        corporation._id,
        body.action,
        body.strategyId,
        turn?.currentTurn,
        rows,
        bankImpact,
      ])
    )
    .digest("hex");
  return { rows, bankImpact, confirmation };
}

export async function bulkSiteAction(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(`bulkSiteAction:${auth.user.userId}`, 10, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, bulkSiteActionSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const body = parsed.data;
    const { id } = await params;
    const db = await getDb();
    const guard = await requireCorporationActionsEnabled(db);
    if (guard) return guard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const sectors = await corporateSectorsCollection(db)
      .find({
        _id: { $in: body.sectorIds.map((sectorId) => new ObjectId(sectorId)) },
        corporationId: corporation._id,
      })
      .toArray();
    if (body.action === "strategy") {
      const spendableCheck = requireSpendableCorporateCash(corporation);
      if (spendableCheck) return spendableCheck;
      if (new Set(sectors.map((sector) => sector.sectorType)).size > 1) {
        return errorResponse(400, "Select sites of the same sector type to change their strategy.");
      }
    }

    if (body.confirmation) {
      const busy = await rejectWhileTurnProcessing();
      if (busy) return busy;
    }
    const review = await reviewSelection(db, corporation, sectors, body);
    if (!body.confirmation) return NextResponse.json(review);
    if (body.confirmation !== review.confirmation) {
      return errorResponse(
        409,
        "The selection or its costs changed. Review it again before confirming."
      );
    }

    // Disposal and retooling both write to the same company. Apply each site
    // sequentially so payments see the company's current balance.
    for (const row of review.rows) {
      if (row.status !== "ready") continue;
      try {
        const busy = await rejectWhileTurnProcessing();
        if (busy) {
          row.status = "failed";
          row.detail = "A turn has started. Review the remaining sites after the turn.";
          continue;
        }
        const fresh = await corporationsCollection(db).findOne({ _id: corporation._id });
        if (!fresh) {
          row.status = "failed";
          row.detail = "The company is no longer available.";
          continue;
        }
        // Keep the resolver's legacy country fallback for older companies.
        fresh.countryId ??= corporation.countryId;
        const access = requireCeo(fresh, auth.user);
        const siteId = new ObjectId(row.id);
        const result =
          access ??
          (body.action === "abandon"
            ? await abandonOwnedSector(db, fresh, siteId)
            : (requireSpendableCorporateCash(fresh) ??
              (await retoolOwnedSector(
                db,
                fresh,
                siteId,
                body.strategyId!,
                undefined,
                row.retoolCostAnchor
              ))));
        const payload = (await result.json()) as { message?: string; error?: string };
        row.status = result.ok ? "applied" : "failed";
        row.detail = payload.message ?? payload.error;
      } catch (error) {
        handleRouteError(error);
        row.status = "failed";
        row.detail = "The operation was interrupted. Review this site before retrying.";
      }
    }
    return NextResponse.json({ rows: review.rows });
  } catch (error) {
    return handleRouteError(error);
  }
}
