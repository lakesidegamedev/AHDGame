import { controllerTransferBarrierError } from "@/lib/corporations/commands/acquisitions/controllerTransferBarrier";
/**
 * Advertising agreement command shell.
 *
 * Thin route handlers: auth guard, CEO check, feature flag, Zod parse (done
 * by the caller via parseJsonBody), then into
 * `src/lib/advertising/persistence.ts`. All negotiation state transitions
 * stay in persistence; this layer only maps outcomes to HTTP statuses.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getCurrentTurn } from "@/lib/currentTurn";
import { getGameStateCore } from "@/lib/gameState";
import { resolveGameYear } from "@/lib/era/era";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { effectiveMediaOperatingModelId } from "@/lib/mediaOperatingModels/catalog";
import { isAdvertisingAgreementsEnabled } from "@/lib/advertising/featureFlag";
import {
  advertisingAgreementProposalSchema,
  advertisingAgreementUpdateSchema,
} from "@/lib/api/schemas/advertisingAgreements";
import { type AdvertisingAgreement } from "@/lib/advertising/types";
import {
  getAdvertisingAgreementsForCorp,
  getBuyerCommittedShareBps,
  proposeAdvertisingAgreementPersistent,
  updateAdvertisingAgreementPersistent,
} from "@/lib/advertising/persistence";
import { countAdvertisingMediaSectorModels } from "@/lib/advertising/suppliers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { advertisingAgreementsCollection } from "@/lib/db/repositories/advertisingAgreements";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { canActOnCorporationAsParent } from "@/lib/corporations/subsidiaries/authorization";
import { AD_AGREEMENT_BUDGET_BPS } from "@/lib/advertising/types";

function serializeAdvertisingAgreement(agreement: AdvertisingAgreement) {
  return {
    id: agreement._id,
    buyerCorpId: agreement.buyerCorpId,
    supplierCorpId: agreement.supplierCorpId,
    allocationShareBps: agreement.allocationShareBps,
    ...(agreement.durationTurns !== undefined ? { durationTurns: agreement.durationTurns } : {}),
    ...(agreement.startsAtTurn !== undefined ? { startsAtTurn: agreement.startsAtTurn } : {}),
    ...(agreement.expiresAtTurn !== undefined ? { expiresAtTurn: agreement.expiresAtTurn } : {}),
    ...(agreement.cancelEffectiveTurn !== undefined
      ? { cancelEffectiveTurn: agreement.cancelEffectiveTurn }
      : {}),
    status: agreement.status,
    proposedByCorpId: agreement.proposedByCorpId,
    ...(agreement.currentOffer
      ? {
          currentOffer: {
            revision: agreement.currentOffer.revision,
            proposedByCorpId: agreement.currentOffer.proposedByCorpId,
            allocationShareBps: agreement.currentOffer.allocationShareBps,
            ...(agreement.currentOffer.durationTurns !== undefined
              ? { durationTurns: agreement.currentOffer.durationTurns }
              : {}),
          },
        }
      : {}),
    ...(agreement.lastSettlementTurn !== undefined
      ? { lastSettlementTurn: agreement.lastSettlementTurn }
      : {}),
    ...(agreement.lastCoveredSpendAnchor !== undefined
      ? { lastCoveredSpendAnchor: agreement.lastCoveredSpendAnchor }
      : {}),
    ...(agreement.lastEffectiveAnchor !== undefined
      ? { lastEffectiveAnchor: agreement.lastEffectiveAnchor }
      : {}),
    ...(agreement.lastOverlap !== undefined ? { lastOverlap: agreement.lastOverlap } : {}),
  };
}

/** GET /api/corporations/[id]/advertising-agreements: CEO-only agreement list. */
export async function listAdvertisingAgreements(corpId: string) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const db = await getDb();
    const resolved = await resolveCorporation(db, corpId);
    if (!resolved.ok) return resolved.response;
    const corp = resolved.corporation;
    const ceoCheck = requireCeo(corp, auth.user);
    if (ceoCheck) {
      const isParentCeo = await canActOnCorporationAsParent(db, auth.user, corp);
      if (!isParentCeo) return ceoCheck;
    }
    if (!(await isAdvertisingAgreementsEnabled(db))) {
      return errorResponse(403, "Advertising agreements are not enabled in this world");
    }

    const corpHex = corp._id.toString();
    const agreements = await getAdvertisingAgreementsForCorp(db, corpHex);
    const gameState = await getGameStateCore(db);
    const currentYear = resolveGameYear(gameState ?? {});
    const mediaSectorModelCounts = await countAdvertisingMediaSectorModels(
      db,
      corp._id,
      currentYear
    );
    const counterpartyHex = [
      ...new Set(
        agreements.flatMap((agreement) => [agreement.supplierCorpId, agreement.buyerCorpId])
      ),
    ].filter((id) => ObjectId.isValid(id));
    const counterparties =
      counterpartyHex.length > 0
        ? await corporationsCollection(db)
            .find({ _id: { $in: counterpartyHex.map((id) => new ObjectId(id)) } })
            .project<{ _id: ObjectId; name: string; ticker?: string | null }>({
              name: 1,
              ticker: 1,
            })
            .toArray()
        : [];
    const counterpartyById = new Map(
      counterparties.map((counterparty) => [counterparty._id.toString(), counterparty])
    );
    return NextResponse.json(
      {
        agreements: agreements.map((agreement) => {
          const counterpartyHexId =
            agreement.buyerCorpId === corpHex ? agreement.supplierCorpId : agreement.buyerCorpId;
          const counterparty = counterpartyById.get(counterpartyHexId);
          return {
            ...serializeAdvertisingAgreement(agreement),
            role: agreement.buyerCorpId === corpHex ? "buyer" : "supplier",
            ...(counterparty
              ? {
                  counterparty: {
                    id: counterpartyHexId,
                    name: counterparty.name,
                    ...(counterparty.ticker ? { ticker: counterparty.ticker } : {}),
                  },
                }
              : {}),
          };
        }),
        mediaSectorModelCounts,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

/** POST /api/corporations/[id]/advertising-agreements: CEO-only propose. */
export async function proposeAdvertisingAgreement(request: Request, initiatingCorpId: string) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, advertisingAgreementProposalSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const db = await getDb();
    const resolved = await resolveCorporation(db, initiatingCorpId);
    if (!resolved.ok) return resolved.response;
    const initiator = resolved.corporation;
    const ceoCheck = requireCeo(initiator, auth.user);
    if (ceoCheck) return ceoCheck;
    if (!(await isAdvertisingAgreementsEnabled(db))) {
      return errorResponse(403, "Advertising agreements are not enabled in this world");
    }

    const currentYear = resolveGameYear((await getGameStateCore(db)) ?? {});

    const body = parsed.data;
    const isSupplierInitiated = !!body.buyerCorpId;
    const counterpartyResolved = await resolveCorporation(
      db,
      isSupplierInitiated ? body.buyerCorpId! : body.supplierCorpId!
    );
    if (!counterpartyResolved.ok) return counterpartyResolved.response;
    const counterparty = counterpartyResolved.corporation;
    if (counterparty._id.equals(initiator._id)) {
      return errorResponse(400, "A corporation cannot contract with itself");
    }
    const initiatorHex = initiator._id.toString();
    const counterpartyHex = counterparty._id.toString();
    const supplier = isSupplierInitiated ? initiator : counterparty;
    const supplierSectors = await corporateSectorsCollection(db)
      .find({ corporationId: supplier._id, sectorType: "media" })
      .project<{ strategyId?: string | null }>({ strategyId: 1 })
      .toArray();
    if (supplierSectors.length === 0) {
      return errorResponse(400, "Advertising suppliers must be Media corporations");
    }
    if (
      !supplierSectors.some((sector) =>
        effectiveMediaOperatingModelId(sector.strategyId, "media", currentYear)
      )
    ) {
      return errorResponse(400, "Advertising suppliers need an operating model");
    }
    const turn = await getCurrentTurn(db);
    const transferRestriction = await controllerTransferBarrierError(
      db,
      initiator,
      turn,
      new Date()
    );
    if (transferRestriction) return errorResponse(403, transferRestriction);

    const now = new Date();
    const buyerHex = isSupplierInitiated ? counterpartyHex : initiatorHex;
    const supplierHex = isSupplierInitiated ? initiatorHex : counterpartyHex;
    const supplierParent =
      Array.isArray(supplier.shareholders) && typeof supplier.totalShares === "number"
        ? getControllingCorporateParent(supplier)
        : null;
    const isParentToOwnMediaSub =
      !isSupplierInitiated &&
      supplierParent?.corporationId.equals(initiator._id) === true &&
      !initiator.countryOwnerId;
    const executeIntraGroup =
      isParentToOwnMediaSub && (supplier.ceoType === "npp" || supplier.ceoVacant === true);

    if (executeIntraGroup) {
      const parentTransferRestriction = await controllerTransferBarrierError(
        db,
        initiator,
        turn,
        now
      );
      if (parentTransferRestriction) return errorResponse(403, parentTransferRestriction);
      const committed = await getBuyerCommittedShareBps(db, buyerHex, turn);
      if (committed + body.allocationShareBps > AD_AGREEMENT_BUDGET_BPS) {
        return errorResponse(409, "allocation_exceeds_budget");
      }
    }

    const proposed = await proposeAdvertisingAgreementPersistent(db, {
      enabled: true,
      buyerCorpId: buyerHex,
      supplierCorpId: supplierHex,
      proposedByCorpId: initiatorHex,
      allocationShareBps: body.allocationShareBps,
      ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
      turn,
      now,
    });
    if (!proposed.ok) {
      const status = proposed.reason === "feature_disabled" ? 403 : 400;
      return errorResponse(status, proposed.reason);
    }

    if (executeIntraGroup) {
      const agreementId = proposed.agreement._id;
      if (!agreementId) {
        return errorResponse(500, "Failed to persist advertising agreement.");
      }
      const buyerCommittedShareBps = await getBuyerCommittedShareBps(db, buyerHex, turn);
      const activated = await updateAdvertisingAgreementPersistent(db, {
        agreementId,
        corpId: supplierHex,
        action: "accept",
        turn,
        now,
        buyerCommittedShareBps,
      });
      if (activated.ok) {
        return NextResponse.json({
          success: true,
          agreementId: activated.agreement._id,
          executedIntraGroup: true,
          agreement: serializeAdvertisingAgreement(activated.agreement),
        });
      }
      await updateAdvertisingAgreementPersistent(db, {
        agreementId,
        corpId: buyerHex,
        action: "cancel",
        turn,
        now,
      });
      return errorResponse(
        activated.reason === "allocation_exceeds_budget" ? 409 : 400,
        activated.reason
      );
    }

    return NextResponse.json({
      success: true,
      agreementId: proposed.agreement._id,
      agreement: serializeAdvertisingAgreement(proposed.agreement),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** PATCH .../[agreementId]: CEO-only accept, counter, or cancel. */
export async function updateAdvertisingAgreement(
  request: Request,
  corpId: string,
  agreementId: string
) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, advertisingAgreementUpdateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const db = await getDb();
    if (!ObjectId.isValid(agreementId)) {
      return errorResponse(400, "Invalid agreement id");
    }
    const resolved = await resolveCorporation(db, corpId);
    if (!resolved.ok) return resolved.response;
    const corp = resolved.corporation;
    const ceoCheck = requireCeo(corp, auth.user);
    if (ceoCheck) {
      const isParentCeo = await canActOnCorporationAsParent(db, auth.user, corp);
      if (!isParentCeo) return ceoCheck;
    }

    if (!(await isAdvertisingAgreementsEnabled(db))) {
      return errorResponse(403, "Advertising agreements are not enabled in this world");
    }

    const agreement = await advertisingAgreementsCollection<AdvertisingAgreement>(db).findOne({
      _id: agreementId,
    } as never);
    if (!agreement) {
      return errorResponse(404, "Agreement not found");
    }
    const corpHex = corp._id.toString();
    if (agreement.buyerCorpId !== corpHex && agreement.supplierCorpId !== corpHex) {
      return errorResponse(403, "Not a party to this agreement");
    }

    const body = parsed.data;
    const turn = await getCurrentTurn(db);
    if (body.action === "accept" || body.action === "counter") {
      const transferRestriction = await controllerTransferBarrierError(db, corp, turn, new Date());
      if (transferRestriction) return errorResponse(403, transferRestriction);
    }

    const buyerCommittedShareBps =
      body.action === "accept"
        ? await getBuyerCommittedShareBps(db, agreement.buyerCorpId, turn)
        : undefined;
    const updated = await updateAdvertisingAgreementPersistent(db, {
      agreementId,
      corpId: corpHex,
      action: body.action,
      ...(body.action === "counter"
        ? {
            allocationShareBps: body.allocationShareBps,
            ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
          }
        : {}),
      turn,
      ...(buyerCommittedShareBps !== undefined ? { buyerCommittedShareBps } : {}),
    });
    if (!updated.ok) {
      const status =
        updated.reason === "not_found"
          ? 404
          : updated.reason === "not_party" || updated.reason === "not_counterparty"
            ? 403
            : updated.reason === "stale_offer" ||
                updated.reason === "allocation_exceeds_budget" ||
                updated.reason === "already_closed"
              ? 409
              : 400;
      return errorResponse(status, updated.reason);
    }
    return NextResponse.json({
      success: true,
      status: updated.agreement.status,
      agreement: serializeAdvertisingAgreement(updated.agreement),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
