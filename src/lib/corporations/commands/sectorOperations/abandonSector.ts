import { commitSiteCashMutation } from "@/lib/corporations/siteCashMutation";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { rejectWhileTurnProcessing } from "./turnGuard";
/**
 * POST /api/corporations/[id]/sectors/[sectorId]/abandon
 * Abandon a sector. Deletes the sector; NPP operators may take over its plants.
 * CEO only.
 */
import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import type { Corporation, SectorBuildOrder } from "@/lib/db/types/corporation";
import { queueUndeliveredCost, undeliveredUnits } from "@/lib/corporations/buildDelivery";
import { CAPACITY_BUILD_CANCEL_REFUND } from "@/lib/constants/capacityEconomy";
import {
  anchorToCorpLiquidCapital,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { emitBuildCapexTx } from "@/lib/corporations/capexTxLog";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporations";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { disposeLeavingSectors } from "@/lib/corporations/nppPickup";
import { applyBrandFacilityLoss } from "@/lib/corporations/brandFacilityLoss";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import {
  hasProtectedConstructionProperty,
  unprotectedConstructionPropertyFilter,
} from "@/lib/corporations/securedConstructionProperty";
import { abandonBankImpact } from "@/lib/banking/capacityAllocation";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { reconcileGroupDivestitureForCorporation } from "@/lib/corporations/mergerReview/divestiture";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

export async function abandonSector(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const turnBusy = await rejectWhileTurnProcessing();
    if (turnBusy) return turnBusy;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/abandonSector:${auth.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id, sectorId } = await params;
    const db = await getDb();

    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    if (!ObjectId.isValid(sectorId)) {
      return errorResponse(400, "Invalid sector ID");
    }

    // A financial sector feeds a deposit-taking bank's branch network; abandoning one lowers the deposit ceiling, so the CEO confirms the impact first.
    const preview = await corporateSectorsCollection(db).findOne(
      { _id: new ObjectId(sectorId), corporationId: corporation._id },
      { projection: { sectorType: 1 } }
    );
    if (preview) {
      const impact = await abandonBankImpact(db, corporation, preview);
      const body = (await request.json().catch(() => null)) as {
        acknowledgeBankImpact?: unknown;
      } | null;
      if (
        impact &&
        impact.ceilingAfter < impact.ceilingBefore &&
        body?.acknowledgeBankImpact !== true
      ) {
        return errorResponse(
          409,
          impact.lastFinancialSector
            ? "This is your last financial sector. Your bank's deposit capacity comes only from financial sectors, so abandoning it cuts the deposit ceiling to zero: the bank takes no new deposits and existing deposits drain away each turn until you own a financial sector again."
            : "Your bank's deposit capacity comes from your financial sectors. Abandoning this one lowers the deposit ceiling, and deposits above the new ceiling drain away each turn.",
          { code: "BANK_CAPACITY_IMPACT", extra: { bankImpact: impact } }
        );
      }
    }

    return await abandonOwnedSector(db, corporation, new ObjectId(sectorId));
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Apply the existing abandonment operation after ownership and bank-impact checks. */
export async function abandonOwnedSector(db: Db, corporation: Corporation, sectorId: ObjectId) {
  // Reserve the sector without deleting it: the property marker makes this the sole abandon winner, excludes concurrent construction claims, and lets the idempotent pool restore delete only after its credit is durable. One atomic findOneAndUpdate; only refusal path pays a read to explain why.
  const sectorIdHex = sectorId.toHexString();
  const transitionKey = `restore:${sectorIdHex}`;
  const sectors = corporateSectorsCollection(db);
  const sectorIdFilter = { _id: sectorId, corporationId: corporation._id };

  let sector = await sectors.findOneAndUpdate(
    { ...sectorIdFilter, ...unprotectedConstructionPropertyFilter() },
    {
      $set: {
        constructionPropertyTransition: {
          key: transitionKey,
          kind: "restore",
          stage: "reserved",
        },
      },
    },
    { returnDocument: "after" }
  );

  let resuming = false;
  let stage: "reserved" | "brandApplied" | "refunded" | undefined;
  if (!sector) {
    const existing = await sectors.findOne(sectorIdFilter);
    if (!existing) {
      return errorResponse(404, "Sector not found");
    }
    const marker = existing.constructionPropertyTransition;
    if (marker?.key === transitionKey && marker.kind === "restore") {
      // An earlier attempt reserved this sector and stopped. Resume it rather
      // than rejecting the only id the operation can use.
      sector = existing;
      resuming = true;
      stage = marker.stage;
    } else if (hasProtectedConstructionProperty(existing)) {
      return errorResponse(
        409,
        marker
          ? "This sector is reserved by another operation that has not finished. Wait for it to complete, then try again."
          : "This sector still has construction financing that has not been released. Finish or cancel the financing, then abandon the sector.",
        { code: "SECTOR_RESERVED" }
      );
    } else {
      // Unprotected, yet the reservation filter did not match: another
      // request took it between the two writes.
      return errorResponse(
        409,
        "This sector is reserved by another operation that has not finished. Wait for it to complete, then try again.",
        { code: "SECTOR_RESERVED" }
      );
    }
  }

  // A marker left by an interrupted abandon is resumed, not re-run. A legacy
  // marker predating the stage field cannot tell us which money movements
  // already happened, so treat both as done: repeating a build refund or a
  // brand hit is worse than a player waiting for a manual repair.
  const brandDone = resuming && stage !== "reserved";
  const refundDone = resuming && (stage === undefined || stage === "refunded");
  const setStage = (next: "brandApplied" | "refunded") =>
    sectors.updateOne(
      {
        _id: sector!._id,
        "constructionPropertyTransition.key": transitionKey,
        ...(next === "brandApplied" ? { "constructionPropertyTransition.stage": "reserved" } : {}),
      },
      { $set: { "constructionPropertyTransition.stage": next } }
    );

  const sectorLabel =
    OPERATING_SECTOR_TYPE_LABELS[sector.sectorType as keyof typeof OPERATING_SECTOR_TYPE_LABELS] ??
    sector.sectorType;
  const state = await statesCollection(db).findOne(
    { _id: sector.stateId },
    { projection: { name: 1 } }
  );
  const stateName = state?.name ?? sector.stateId;
  const now = new Date();

  {
    // Brand facility-loss (Boeing rule): the corp is voluntarily shedding this
    // sector, so dent its brand proportional to the sector's share of the corp's
    // revenue. Called while the corp still owns it (aggregate includes it). No-op
    // when the corp has no loyalty. Best-effort — loyalty recomputes each turn.
    if (!brandDone) {
      await applyBrandFacilityLoss(db, corporation._id, [sector]);
      await setStage("brandApplied");
    }

    // ─── In-flight build orders (plants tier) ──────────────────────────────
    // Abandoning a sector destroys its `buildQueue` along with the row. Those
    // orders are cash the CEO has already paid, sitting in CIP. Forfeiting it
    // would make "abandon" a strictly worse cancel AND a silent money burn the
    // shadow ledger cannot attribute, so undelivered orders are cancelled here
    // on exactly the terms the cancel command gives them:
    // CAPACITY_BUILD_CANCEL_REFUND (0.75) of what was paid, with the matching
    // capex refund leg. Orders that have already landed refund nothing — their
    // capacity is in `capitalStock` and goes back to the pool with the rest.
    if (!refundDone) {
      const queue: SectorBuildOrder[] = Array.isArray(sector.buildQueue) ? sector.buildQueue : [];
      if (queue.length > 0) {
        const gameState = await gameStateCollection(db).findOne({ _id: "current" });
        const currentTurn = gameState?.currentTurn ?? 0;
        const refundableAnchor =
          queueUndeliveredCost(queue, currentTurn) * CAPACITY_BUILD_CANCEL_REFUND;
        if (refundableAnchor > 0) {
          const corpFxRate = await getCorpFxRate(db, corporation);
          const refundLocal = Math.round(
            anchorToCorpLiquidCapital(refundableAnchor, corporation, corpFxRate)
          );
          const refunded = await commitSiteCashMutation(db, {
            corporation,
            chargeLocal: -refundLocal,
            now,
            record: async (tx) => {
              await emitBuildCapexTx(
                tx,
                {
                  corporationId: corporation._id,
                  corporationName: corporation.name,
                  corporationSequentialId: corporation.sequentialId,
                  direction: "refund",
                  amountLocal: Math.abs(refundLocal),
                  currencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
                  anchorAmount: refundableAnchor,
                  turn: currentTurn,
                  createdAt: now,
                  sectorId: sector._id,
                  sectorType: sector.sectorType,
                  units: queue.reduce((sum, o) => sum + undeliveredUnits(o, currentTurn), 0),
                  meta: { reason: "abandonSector" },
                },
                { atomic: true }
              );
            },
            site: {
              filter: {
                _id: sector._id,
                corporationId: corporation._id,
                "constructionPropertyTransition.key": transitionKey,
                "constructionPropertyTransition.stage": { $ne: "refunded" },
                buildQueue: sector.buildQueue,
                producerCapacity: Object.hasOwn(sector, "producerCapacity")
                  ? sector.producerCapacity
                  : { $exists: false },
              },
              update: { $set: { "constructionPropertyTransition.stage": "refunded" } },
            },
          });
          if (!refunded)
            return errorResponse(409, "The abandonment or treasury changed. Retry to resume it.");
        }
      }
      // Record the refund before disposal so a retry cannot pay it twice.
      await setStage("refunded");
    }

    // An NPP operator takes over most of the built capacity so the market keeps
    // its supply; the rest, and any undelivered orders, return to the pool.
    const disposal = await disposeLeavingSectors(db, corporation, [sector], now);
    invalidateSectorSnapshotCache(db);
    await reconcileGroupDivestitureForCorporation(db, corporation._id).catch(() => undefined);

    return NextResponse.json({
      success: true,
      message:
        disposal.recipientIds.length > 0
          ? `Abandoned ${sectorLabel} sector in ${stateName}. An NPP operator took over most of its plants; the rest of the market reopens to builders.`
          : `Abandoned ${sectorLabel} sector in ${stateName}. Its market reopens to builders.`,
    });
  }
}
