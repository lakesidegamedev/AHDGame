/** Bulk sector operations apply CEO policies to a country or sector group, with optional cost previews. */
import type { CountryId } from "@/lib/constants/countries";
import { loadCollectiveAgreementEffects } from "@/lib/unions/collectiveAgreementEffects";
import { estimateWageChange } from "@/lib/corporations/rules/bulkWagePreview";
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
import { buildSectorCurrencyRestatement } from "@/lib/corporations/queries/corporationDetail/currencyRestatement";
import { NextResponse } from "next/server";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { bulkSectorCommandSchema } from "@/lib/api/schemas/corporations";
import { bulkSiteAction } from "./bulkSiteAction";
import { setCompanyControls } from "./setCompanyControls";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { clampProductionPolicy } from "@/lib/utils/productionPolicy";
import { clampPricingPosture } from "@/lib/market/clearing";
import { getMarketSystemMode, isMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { fetchSectorMarketSharePercent } from "@/lib/corporations/marketShare";
import { growthCostFor, resolveCountryPrimeRate } from "@/lib/corporations/sectorGrowthCost";
import { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import { loadLegacyTechContext } from "@/lib/corporations/techTree/legacyTechContext";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { capacityLocked } from "@/lib/corporations/rules/capacityLocked";
import { sitePricingUpdate } from "@/lib/corporations/rules/sitePricing";
import { ownerRestartFields } from "@/lib/corporations/commands/sectorOperations/ownerRestart";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/sectors/bulk
 * Set growth, production policy, and/or pricing posture across every // pragma: allowlist secret
 * holding of a sector type (or all types, Corporate-Wide) in one country,
 * atomically. CEO only. Pricing posture requires marketSystemMode >= "clearing".
 *
 * Growth cost mirrors the single-sector path: the persisted currentGrowthCost is
 * recomputed from each holding's *active* rate (so it doesn't jump and snap back
 * next turn), while the response's projected cost is the steady-state cost once
 * each holding ramps to the new target.
 */
export async function bulkSetSectorOperations(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/bulkSetSectorOperations:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, bulkSectorCommandSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const body = parsed.data;

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    if ("action" in body) return await bulkSiteAction(db, corporation, auth.user, body);

    if ("controls" in body)
      return await setCompanyControls(db, corporation, auth.user, body.controls);

    const { countryId, sectorType, sectorIds, targetGrowthRate, preview } = body;
    const productionPolicy = body.productionPolicy; // pragma: allowlist secret
    const { pricingPosture, wageLevel } = body;

    if (body.capacity) {
      return bulkSetCapacity(db, corporation, auth.user.userId, body.capacity, {
        countryId,
        sectorType,
        sectorIds,
        preview,
      });
    }

    const bulkMode =
      pricingPosture !== undefined || targetGrowthRate !== undefined
        ? await getMarketSystemMode()
        : undefined;
    if (pricingPosture !== undefined) {
      if (!isMarketSystemMode(bulkMode) || !marketAtLeast(bulkMode, "clearing")) {
        return errorResponse(400, "Market clearing is not enabled on this world");
      }
    }

    // PLANTS-GATED: growth targets are retired under plants (capacity is bought
    // via buildCapacity); the UI hides these controls, and the API must refuse
    // too or bulk growth becomes a silent no-op lever.
    if (
      targetGrowthRate !== undefined &&
      isMarketSystemMode(bulkMode) &&
      marketAtLeast(bulkMode, "plants")
    ) {
      return errorResponse(
        400,
        "Growth targets are retired on this world. Use Build plants instead."
      );
    }

    const filter: Record<string, unknown> = { corporationId: corporation._id };
    if (countryId) filter.countryId = countryId;
    if (sectorType) filter.sectorType = sectorType;
    if (sectorIds?.length) {
      filter._id = { $in: sectorIds.map((sectorId) => new ObjectId(sectorId)) };
    }

    const sectors = await corporateSectorsCollection(db).find(filter).toArray();

    if (sectors.length === 0) {
      return NextResponse.json({ success: true, preview, matchedCount: 0, stateIds: [] });
    }

    const clampedPolicy =
      productionPolicy !== undefined ? clampProductionPolicy(productionPolicy) : undefined;
    const clampedPosture =
      pricingPosture === undefined
        ? undefined
        : pricingPosture == null
          ? null
          : clampPricingPosture(pricingPosture);

    // Growth: resolve prime rate once, then per-holding persisted + projected cost.
    let growthBlock:
      | {
          targetGrowthRate: number;
          projectedTotalCostPerTurn: number;
          currentTotalCostPerTurn: number;
          costDeltaPerTurn: number;
        }
      | undefined;
    const persistedCostBySector = new Map<string, number>();

    if (targetGrowthRate !== undefined) {
      const primeRateByCountry = new Map<string, number>();
      const resolvePrime = async (cid: CountryId) => {
        const cached = primeRateByCountry.get(cid);
        if (cached !== undefined) return cached;
        const rate = await resolveCountryPrimeRate(db, cid);
        primeRateByCountry.set(cid, rate);
        return rate;
      };
      if (countryId) await resolvePrime(countryId);
      // CEO Business Acumen lowers growth cost — read once so persisted/projected
      // costs match what the turn engine charges.
      const ceoChar = corporation.ceoId
        ? await charactersCollection(db).findOne(
            { _id: corporation.ceoId },
            { projection: { "stats.businessAcumen": 1 } }
          )
        : null;
      const ceoAcumen = ceoChar?.stats?.businessAcumen ?? NEUTRAL_STAT;
      // Sector tech-tree growth-cost discount, scoped per sector type.
      const techCorpView = {
        type: corporation.type,
        unlockedTechNodeIds: corporation.unlockedTechNodeIds,
        techDecadeLane: corporation.techDecadeLane,
      };
      const legacyTech = await loadLegacyTechContext(db);
      const techMultFor = (s: CorporateSector) =>
        getSectorTechEffects(techCorpView, s.sectorType, legacyTech).growthCostMultiplier;
      let projectedTotal = 0;
      let currentTotal = 0;
      for (const s of sectors) {
        const primeRate = await resolvePrime(
          (countryId ?? s.countryId ?? corporation.countryId) as CountryId
        );
        const marketSharePct = await fetchSectorMarketSharePercent(db, s, corporation);
        const activeRate = s.currentGrowthRate ?? s.growthRate ?? 0;
        const techGrowthMult = techMultFor(s);
        const persisted = growthCostFor(
          s.revenue,
          activeRate,
          primeRate,
          marketSharePct,
          ceoAcumen,
          techGrowthMult
        );
        const projected = growthCostFor(
          s.revenue,
          targetGrowthRate,
          primeRate,
          marketSharePct,
          ceoAcumen,
          techGrowthMult
        );
        persistedCostBySector.set(s._id.toString(), persisted);
        currentTotal += s.currentGrowthCost ?? persisted;
        projectedTotal += projected;
      }
      growthBlock = {
        targetGrowthRate,
        projectedTotalCostPerTurn: Math.round(projectedTotal),
        currentTotalCostPerTurn: Math.round(currentTotal),
        costDeltaPerTurn: Math.round(projectedTotal - currentTotal),
      };
    }

    let wages:
      | {
          wageLevel: number;
          currentTotalCostPerTurn: number;
          projectedTotalCostPerTurn: number;
          costDeltaPerTurn: number;
          missingCostCount: number;
          protectedCount: number;
        }
      | undefined;
    if (wageLevel !== undefined) {
      const floors = (await loadCollectiveAgreementEffects(db, await getCurrentTurn(db)))
        .wageFloorBySectorId;
      const fx = await loadValuationFxRates(db);
      const { toCorpCurrency } = buildSectorCurrencyRestatement(corporation, fx);
      let current = 0,
        projected = 0,
        missingCostCount = 0,
        protectedCount = 0;
      for (const sector of sectors) {
        const floor = floors.get(sector._id.toString()) ?? 0;
        if (floor > wageLevel) protectedCount++;
        const estimate = estimateWageChange(sector.laborCost, sector.wageLevel, wageLevel, floor);
        if (!estimate) {
          missingCostCount++;
          continue;
        }
        // laborCost is stored per financial day; the preview is per turn.
        current += toCorpCurrency(estimate.current, sector) / TURNS_PER_DAY;
        projected += toCorpCurrency(estimate.projected, sector) / TURNS_PER_DAY;
      }
      wages = {
        wageLevel,
        currentTotalCostPerTurn: current,
        projectedTotalCostPerTurn: projected,
        costDeltaPerTurn: projected - current,
        missingCostCount,
        protectedCount,
      };
    }

    const stateIds = sectors.map((s) => s.stateId);

    if (preview) {
      return NextResponse.json({
        success: true,
        preview: true,
        matchedCount: sectors.length,
        stateIds,
        ...(growthBlock ? { growth: growthBlock } : {}),
        ...(wages ? { wages } : {}),
        ...(clampedPolicy !== undefined ? { production: { productionPolicy: clampedPolicy } } : {}),
        ...(clampedPosture !== undefined ? { pricing: { pricingPosture: clampedPosture } } : {}),
      });
    }

    const now = new Date();
    const ops: AnyBulkWriteOperation<CorporateSector>[] = sectors.map((s) => {
      const set: Record<string, unknown> = { updatedAt: now };
      if (targetGrowthRate !== undefined) {
        set.targetGrowthRate = targetGrowthRate;
        set.currentGrowthCost = persistedCostBySector.get(s._id.toString());
      }
      if (wageLevel !== undefined) set.wageLevel = wageLevel;
      if (clampedPolicy !== undefined) set.productionPolicy = clampedPolicy;
      // One price for the whole site, so a good set apart earlier follows it again.
      const pricing =
        clampedPosture !== undefined
          ? sitePricingUpdate({ pricingPosture: clampedPosture, goodPricing: undefined }, now)
          : { $set: {} };
      return {
        updateOne: {
          filter: { _id: s._id },
          update: { ...pricing, $set: { ...pricing.$set, ...set } },
        },
      };
    });
    await corporateSectorsCollection(db).bulkWrite(ops);

    const typeLabel = sectorType ? OPERATING_SECTOR_TYPE_LABELS[sectorType] : "all sectors";
    const parts: string[] = [];
    if (wageLevel !== undefined) parts.push(`wages ${wageLevel}x`);
    if (targetGrowthRate !== undefined) parts.push(`growth ${targetGrowthRate}%`);
    if (clampedPolicy !== undefined) parts.push(`production ${clampedPolicy}`);
    if (clampedPosture !== undefined) {
      parts.push(
        clampedPosture == null
          ? "price at market"
          : `price ${clampedPosture > 0 ? "+" : ""}${Math.round(clampedPosture * 100)}%`
      );
    }
    const logCountryId = (countryId ?? corporation.countryId) as CountryId;
    const scopeSummary = sectorIds?.length
      ? `${sectors.length} selected holdings`
      : `${sectors.length} holdings in ${logCountryId}`;
    void logEconomicAction(db, {
      characterId: corporation.ceoId,
      userId: auth.user.userId,
      actionType: "growSector",
      turn: await getCurrentTurn(db).catch(() => 0),
      characterName: corporation.name,
      countryId: logCountryId,
      // Bulk growth / production / pricing: no immediate cash or MS. // pragma: allowlist secret
      result: {
        success: true,
        message: `Bulk set ${typeLabel} ${parts.join(" + ")} across ${scopeSummary}`,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      preview: false,
      matchedCount: sectors.length,
      stateIds,
      ...(growthBlock ? { growth: growthBlock } : {}),
      ...(wages ? { wages } : {}),
      ...(clampedPolicy !== undefined ? { production: { productionPolicy: clampedPolicy } } : {}),
      ...(clampedPosture !== undefined ? { pricing: { pricingPosture: clampedPosture } } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Same write the single-sector mothball/reactivate makes, across every eligible holding in scope. */
async function bulkSetCapacity(
  db: Db,
  corporation: Corporation,
  userId: string,
  action: "mothball" | "reactivate",
  scope: {
    countryId?: CountryId;
    sectorType?: OperatingSectorType;
    sectorIds?: string[];
    preview?: boolean;
  }
) {
  const mode = await getMarketSystemMode();
  if (!isMarketSystemMode(mode) || !marketAtLeast(mode, "plants")) {
    return errorResponse(
      400,
      "Building is switched off in this world right now, so no capacity can be ordered."
    );
  }
  const mothballed = action === "mothball";
  const filter: Record<string, unknown> = {
    corporationId: corporation._id,
  };
  if (scope.countryId) filter.countryId = scope.countryId;
  if (scope.sectorType) filter.sectorType = scope.sectorType;
  if (scope.sectorIds?.length) {
    filter._id = { $in: scope.sectorIds.map((sectorId) => new ObjectId(sectorId)) };
  }
  const sectors = await corporateSectorsCollection(db).find(filter).toArray();
  const needsChange = sectors.filter(
    (s) => (s.mothballed === true) !== mothballed || (s.activeCapacityPercent ?? 100) !== 100
  );
  const eligible = needsChange.filter((s) => !capacityLocked(s));
  const lockedCount = needsChange.length - eligible.length;

  if (scope.preview || eligible.length === 0) {
    return NextResponse.json({
      success: true,
      preview: scope.preview ?? false,
      matchedCount: 0,
      capacity: { action, eligibleCount: eligible.length, lockedCount, changedCount: 0 },
    });
  }

  const now = new Date();
  const currentTurn = await getCurrentTurn(db).catch(() => 0);
  const result = await corporateSectorsCollection(db).bulkWrite(
    eligible.map((s) => ({
      updateOne: {
        filter: {
          _id: s._id,
          corporationId: corporation._id,
          forSale: null,
          constructionPropertyTransition: { $exists: false },
          "constructionFinancing.status": { $nin: ["awaiting_approval", "funding"] },
        },
        update: {
          $set: {
            mothballed,
            activeCapacityPercent: 100,
            updatedAt: now,
            ...(s.mothballed === true && !mothballed ? ownerRestartFields(currentTurn) : {}),
          },
        },
      },
    }))
  );
  const changedCount = result.modifiedCount;
  const typeLabel = scope.sectorType
    ? OPERATING_SECTOR_TYPE_LABELS[scope.sectorType]
    : "all sectors";
  const logCountryId = (scope.countryId ?? corporation.countryId) as CountryId;
  void logEconomicAction(db, {
    characterId: corporation.ceoId,
    userId,
    actionType: mothballed ? "mothballSector" : "reactivateSector",
    turn: currentTurn,
    characterName: corporation.name,
    countryId: logCountryId,
    result: {
      success: true,
      message: scope.sectorIds?.length
        ? `Bulk ${action} ${typeLabel}: ${changedCount} selected holdings`
        : `Bulk ${action} ${typeLabel}: ${changedCount} holdings in ${logCountryId}`,
    },
  }).catch(() => {});

  return NextResponse.json({
    success: true,
    preview: false,
    matchedCount: changedCount,
    capacity: {
      action,
      eligibleCount: eligible.length,
      lockedCount: lockedCount + (eligible.length - changedCount),
      changedCount,
    },
  });
}
