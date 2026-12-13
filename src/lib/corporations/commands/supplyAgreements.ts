import { withSessionDb } from "@/lib/db/sessionDb";
import { fenceNewSupplyAgreement } from "@/lib/corporations/supplyExchange/tradePolicyFence";
import { observedSupplyOffer } from "@/lib/corporations/supplyExchange/observedOffer";
import { controllerTransferBarrierError } from "./acquisitions/controllerTransferBarrier";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { ObjectId, type Db, type UpdateFilter } from "mongodb";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import {
  supplyAgreementProposalSchema,
  supplyAgreementUpdateSchema,
} from "@/lib/api/schemas/supplyAgreements";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { createNotification } from "@/lib/notifications";
import type { Corporation } from "@/lib/db/types/corporation";

import {
  contractCancelEffectiveTurn,
  type SupplyAgreementOffer,
  type SupplyAgreement,
} from "@/lib/db/types/supplyAgreement";
import { COMMODITY_TYPES, type CommodityType } from "@/lib/constants/commodities";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { recordAudit } from "@/lib/audit/recordAudit";
import {
  computeSupplierCommodityAchievableUnits,
  computeSupplierCommodityCapacityUnits,
  maxContractableUnits,
} from "@/lib/corporations/supplyAgreementCapacity";
import {
  isStateScopedCommodity,
  supplyAgreementRequiresState,
} from "@/lib/market/commodityMarketScope";

import {
  checkSupplyAgreementReach,
  checkSupplyContractParties,
  requireSupplyExchangeAccess,
} from "@/lib/corporations/supplyExchange/guards";
import { notifySupplyAgreementEvent } from "@/lib/corporations/supplyExchange/notifications";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import {
  fixedPriceOffset,
  pricingTermsError,
  roundFixedPrice,
} from "@/lib/corporations/supplyExchange/rules/contractPricing";
import type { SupplyAgreementPricing } from "@/lib/db/types/supplyAgreement";

/**
 * Private supply agreement lifecycle (bilateral, both-consent). Either CEO can
 * open a negotiation, the receiving CEO can counter or accept, and either side
 * may cancel. Offers are retained as an embedded revision history.
 */

type AgreementTerms = Pick<
  SupplyAgreement,
  | "commodity"
  | "stateId"
  | "volumeCap"
  | "volumeMode"
  | "outputShare"
  | "pricePremium"
  | "exclusive"
  | "durationTurns"
> &
  SupplyAgreementPricing;

/** The market price a new price is bounded against: the published price now. */
async function currentMarketPrice(db: Db, commodity: CommodityType): Promise<number | null> {
  const row = await commodityPricesCollection(db).findOne(
    { commodity },
    { projection: { globalPrice: 1 } }
  );
  return typeof row?.globalPrice === "number" && row.globalPrice > 0 ? row.globalPrice : null;
}

/**
 * Validates a new offer's price terms against the market now and returns the
 * fields to store, or a plain refusal. A fixed price also stores the market
 * price it was bounded against and its offset from it.
 */
export function resolvePricingTerms(
  input: { priceMode?: "fixed" | "indexed"; pricePremium?: number; fixedUnitPrice?: number },
  marketPrice: number | null
):
  | {
      ok: true;
      terms: Required<Pick<SupplyAgreement, "pricePremium" | "priceMode">> & SupplyAgreementPricing;
    }
  | { ok: false; error: string } {
  const error = pricingTermsError(input, marketPrice);
  if (error) return { ok: false, error };
  if (input.priceMode === "fixed") {
    const price = roundFixedPrice(input.fixedUnitPrice!);
    return {
      ok: true,
      terms: {
        priceMode: "fixed",
        fixedUnitPrice: price,
        signingMarketPrice: marketPrice!,
        pricePremium: fixedPriceOffset(price, marketPrice!),
      },
    };
  }
  return { ok: true, terms: { priceMode: "indexed", pricePremium: input.pricePremium! } };
}

function pricingFieldsOf(terms: SupplyAgreementPricing): SupplyAgreementPricing {
  return {
    ...(terms.priceMode ? { priceMode: terms.priceMode } : {}),
    ...(terms.fixedUnitPrice !== undefined ? { fixedUnitPrice: terms.fixedUnitPrice } : {}),
    ...(terms.signingMarketPrice !== undefined
      ? { signingMarketPrice: terms.signingMarketPrice }
      : {}),
  };
}

export function makeOffer(args: {
  revision: number;
  proposedByCorpId: ObjectId;
  terms: Omit<AgreementTerms, "commodity" | "stateId">;
  proposedAt: Date;
  proposedAtTurn?: number;
}): SupplyAgreementOffer {
  return {
    revision: args.revision,
    proposedByCorpId: args.proposedByCorpId,
    volumeCap: args.terms.volumeCap,
    ...(args.terms.volumeMode ? { volumeMode: args.terms.volumeMode } : {}),
    ...(args.terms.outputShare !== undefined ? { outputShare: args.terms.outputShare } : {}),
    pricePremium: args.terms.pricePremium,
    ...pricingFieldsOf(args.terms),
    exclusive: args.terms.exclusive,
    ...(args.terms.durationTurns !== undefined ? { durationTurns: args.terms.durationTurns } : {}),
    ...(args.proposedAtTurn !== undefined ? { proposedAtTurn: args.proposedAtTurn } : {}),
    proposedAt: args.proposedAt,
  };
}

function latestOffer(agreement: SupplyAgreement): SupplyAgreementOffer {
  if (agreement.currentOffer) return agreement.currentOffer;
  const history = agreement.offers;
  const last = history?.[history.length - 1];
  if (last) return last;
  return {
    revision: 1,
    proposedByCorpId: agreement.proposedByCorpId,
    volumeCap: agreement.volumeCap,
    pricePremium: agreement.pricePremium,
    ...pricingFieldsOf(agreement),
    exclusive: agreement.exclusive,
    ...(agreement.durationTurns !== undefined ? { durationTurns: agreement.durationTurns } : {}),
    proposedAt: agreement.createdAt,
  };
}

export async function validateCapacity(
  db: Db,
  supplier: Corporation,
  terms: Pick<AgreementTerms, "commodity" | "stateId" | "volumeCap">
): Promise<{ volumeCapValidated: boolean; currentTurn: number; currentYear?: number }> {
  const world = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, currentYear: 1 } }
  );
  const currentTurn = world?.currentTurn ?? 0;
  if (!marketAtLeast(await getMarketSystemModeForDb(db), "plants")) {
    return { volumeCapValidated: false, currentTurn, currentYear: world?.currentYear };
  }

  const [sectors, config] = await Promise.all([
    corporateSectorsCollection(db)
      .find(
        { corporationId: supplier._id },
        {
          projection: {
            sectorType: 1,
            capitalStock: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            retoolRescaleApplied: 1,
            transitionStartTurn: 1,
            mothballed: 1,
            activeCapacityPercent: 1,
            productionPolicyLevel: 1,
            embargoSuspended: 1,
            embargoExportExposure: 1,
            countryId: 1,
            stateId: 1,
            contractAchievableUnits: 1,
          },
        }
      )
      .toArray(),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1 } }
    ),
  ]);
  const scope = {
    sectors,
    commodity: terms.commodity,
    isNatcorp: !!supplier.countryOwnerId,
    turn: currentTurn,
    currentYear: world?.currentYear,
    commandEconomyEnabled: config?.commandEconomyEnabled === true,
    stateId: terms.stateId,
  };
  const capacityUnits = computeSupplierCommodityCapacityUnits(scope);
  const maxCap = maxContractableUnits(
    capacityUnits,
    computeSupplierCommodityAchievableUnits(scope)
  );
  if (!(maxCap > 0)) {
    throw new SupplyAgreementCommandError(
      terms.stateId
        ? `Your corporation has no plant capacity producing ${terms.commodity} in ${terms.stateId}`
        : `Your corporation has no plant capacity producing ${terms.commodity}`
    );
  }
  if (terms.volumeCap > maxCap) {
    throw new SupplyAgreementCommandError(
      `volumeCap exceeds what your plants can make. Usable output for ${terms.commodity} at your current production policy is about ${Math.round(capacityUnits)} units per day, so the most you can contract is ${Math.round(maxCap)}.`
    );
  }
  return { volumeCapValidated: true, currentTurn, currentYear: world?.currentYear };
}

export class SupplyAgreementCommandError extends Error {}

export function responseForCommandError(error: SupplyAgreementCommandError): NextResponse {
  return errorResponse(400, error.message);
}

async function notifyOfferRecipient(args: {
  recipient: Corporation;
  proposer: Corporation;
  agreementId: ObjectId;
  commodity: CommodityType;
  revision: number;
  action: "proposed" | "countered" | "amended";
}): Promise<void> {
  if (!args.recipient.userId) return;
  await createNotification({
    userId: args.recipient.userId,
    type: "corp_supply_agreement_offer",
    title: `Supply agreement ${args.action}`,
    message: `${args.proposer.name ?? "A corporation"} has ${args.action} a ${args.commodity} supply agreement. Review the offer in the Commodities tab.`,
    metadata: {
      corporationId: args.recipient._id.toString(),
      agreementId: args.agreementId.toString(),
      offerRevision: args.revision,
    },
  });
}

/** Both corporations of an agreement, or null when either no longer exists. */
async function loadParties(
  db: Db,
  agreement: Pick<SupplyAgreement, "supplierCorpId" | "buyerCorpId">
): Promise<{ supplier: Corporation; buyer: Corporation } | null> {
  const corps = await corporationsCollection(db)
    .find({ _id: { $in: [agreement.supplierCorpId, agreement.buyerCorpId] } })
    .toArray();
  const supplier = corps.find((c) => c._id.equals(agreement.supplierCorpId));
  const buyer = corps.find((c) => c._id.equals(agreement.buyerCorpId));
  return supplier && buyer ? { supplier, buyer } : null;
}

/** POST /api/corporations/[id]/supply-agreements: open a negotiation. */
export async function proposeSupplyAgreement(request: Request, initiatingCorpId: string) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, supplyAgreementProposalSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const db = await getDb();

    const resolved = await resolveCorporation(db, initiatingCorpId);
    if (!resolved.ok) return resolved.response;
    const initiator = resolved.corporation;
    const ceoCheck = requireCeo(initiator, auth.user);
    if (ceoCheck) return ceoCheck;
    const transferRestriction = await controllerTransferBarrierError(
      db,
      initiator,
      await getCurrentTurn(db),
      new Date()
    );
    if (transferRestriction) return errorResponse(403, transferRestriction);

    const gate = await requireSupplyExchangeAccess(db, auth.user.userId);
    if (gate) return gate;

    const body = parsed.data;
    const isSupplierInitiated = !!body.buyerCorpId;
    const counterpartyId = new ObjectId(
      isSupplierInitiated ? body.buyerCorpId! : body.supplierCorpId!
    );
    if (counterpartyId.equals(initiator._id)) {
      return errorResponse(400, "A corporation cannot contract with itself");
    }
    if (!(COMMODITY_TYPES as readonly string[]).includes(body.commodity)) {
      return errorResponse(400, "Valid commodity required");
    }
    // A state-scoped service clears in its state's book, so its contract names
    // the state it is fulfilled in. Everything else is corporation-wide and
    // ignores any state the client sends.
    const commodity = body.commodity as CommodityType;
    let stateId: string | undefined;
    if (supplyAgreementRequiresState(commodity)) {
      if (!body.stateId) {
        return errorResponse(
          400,
          "This service is sold in a local state market. Name the state where this contract is fulfilled."
        );
      }
      stateId = body.stateId;
      const state = await statesCollection(db).findOne(
        { _id: stateId },
        { projection: { _id: 1 } }
      );
      if (!state) {
        return errorResponse(400, "Unknown state");
      }
    }
    const volumeCap = body.volumeCap;
    const pricing = resolvePricingTerms(body, await currentMarketPrice(db, commodity));
    if (!pricing.ok) return errorResponse(400, pricing.error);
    const pricePremium = pricing.terms.pricePremium;

    const counterparty = await corporationsCollection(db).findOne({ _id: counterpartyId });
    if (!counterparty) {
      return errorResponse(
        404,
        isSupplierInitiated ? "Buyer corporation not found" : "Supplier corporation not found"
      );
    }
    const supplier = isSupplierInitiated ? initiator : counterparty;
    const buyer = isSupplierInitiated ? counterparty : initiator;
    const partiesError = await checkSupplyContractParties(db, { supplier, buyer, commodity });
    if (partiesError) return errorResponse(403, partiesError);
    const reachError = await checkSupplyAgreementReach(db, {
      buyer,
      commodity,
      stateId,
      readerIsBuyer: !isSupplierInitiated,
    });
    if (reachError) return errorResponse(400, reachError);

    let volumeCapValidated = false;
    let currentTurn = 0;
    try {
      const capacity = await validateCapacity(db, supplier, {
        commodity,
        stateId,
        volumeCap,
      });
      volumeCapValidated = capacity.volumeCapValidated;
      currentTurn = capacity.currentTurn;
    } catch (error) {
      if (error instanceof SupplyAgreementCommandError) return responseForCommandError(error);
      throw error;
    }

    const now = new Date();
    const volumeFields =
      body.volumeMode === "output_share" && body.outputShare !== undefined
        ? { volumeMode: "output_share" as const, outputShare: body.outputShare }
        : body.volumeMode === "fixed_units"
          ? { volumeMode: "fixed_units" as const }
          : {};
    const openingOffer = makeOffer({
      revision: 1,
      proposedByCorpId: initiator._id,
      terms: {
        volumeCap,
        ...volumeFields,
        ...pricing.terms,
        exclusive: body.exclusive,
        ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
      },
      proposedAt: now,
      proposedAtTurn: currentTurn,
    });
    // GRANDFATHER STAMP. `volumeCap` only has a defined physical basis when the
    // block above actually ran — that is, when the world was already at plants
    // and the cap was checked against scaled capacity. Contracts signed in
    // earlier modes were checked against nothing at all, so at the plants flip
    // they would start assessing CONTRACT_SHORTFALL_PENALTY every turn on a
    // number no plant was ever sized to meet, with no player action behind it
    // and no way to renegotiate before the damage lands. The settlement pass
    // reads this stamp and assesses shortfall damages only on contracts that
    // carry it; a legacy contract still settles its price premium normally and
    // becomes damage-eligible as soon as the parties re-sign it.
    //
    // The field is written and read only by this pair of call sites, so it is
    // declared inline rather than widening the shared SupplyAgreement shape.
    const doc: SupplyAgreement = {
      ...(volumeCapValidated ? { volumeCapBasis: "scaledCapacity" as const } : {}),
      supplierCorpId: supplier._id,
      buyerCorpId: buyer._id,
      commodity,
      ...(stateId ? { stateId } : {}),
      volumeCap,
      ...volumeFields,
      ...pricing.terms,
      exclusive: body.exclusive,
      ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
      status: "pending",
      proposedByCorpId: initiator._id,
      currentOffer: openingOffer,
      offers: [openingOffer],
      createdAt: now,
      updatedAt: now,
    };
    const res = await supplyAgreementsCollection(db).insertOne(doc);

    recordAudit({
      source: "api",
      action: "commodity.trade",
      category: "market",
      subject: { type: "supplyAgreement", id: res.insertedId, name: doc.commodity },
      counterparty: { type: "corporation", id: counterparty._id },
      refs: { corporationId: initiator._id },
      delta: [
        { field: "status", before: null, after: "pending" },
        { field: "commodity", before: null, after: doc.commodity },
        ...(stateId ? [{ field: "stateId", before: null, after: stateId }] : []),
        { field: "volumeCap", before: null, after: volumeCap },
        { field: "pricePremium", before: null, after: pricePremium },
        { field: "priceMode", before: null, after: pricing.terms.priceMode },
        ...(pricing.terms.fixedUnitPrice !== undefined
          ? [{ field: "fixedUnitPrice", before: null, after: pricing.terms.fixedUnitPrice }]
          : []),
      ],
      outcome: "ok",
    });

    await notifyOfferRecipient({
      recipient: counterparty,
      proposer: initiator,
      agreementId: res.insertedId,
      commodity,
      revision: openingOffer.revision,
      action: "proposed",
    });

    return NextResponse.json({ success: true, agreementId: res.insertedId.toString() });
  } catch (error) {
    return handleRouteError(error);
  }
}

/**
 * PATCH /api/corporations/[id]/supply-agreements/[agreementId]: accept,
 * counter, or cancel. Only the CEO receiving the current offer can accept or
 * counter; either party can cancel.
 */
export async function updateSupplyAgreement(request: Request, corpId: string, agreementId: string) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const parsed = await parseJsonBody(request, supplyAgreementUpdateSchema);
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
    if (ceoCheck) return ceoCheck;

    const agreement = await supplyAgreementsCollection(db).findOne({
      _id: new ObjectId(agreementId),
    });
    if (!agreement) {
      return errorResponse(404, "Agreement not found");
    }

    const body = parsed.data;
    if (body.action !== "cancel") {
      const transferRestriction = await controllerTransferBarrierError(
        db,
        corp,
        await getCurrentTurn(db),
        new Date()
      );
      if (transferRestriction) return errorResponse(403, transferRestriction);

      const gate = await requireSupplyExchangeAccess(db, auth.user.userId);
      if (gate) return gate;
    }
    const isSupplier = agreement.supplierCorpId.equals(corp._id);
    const isBuyer = agreement.buyerCorpId.equals(corp._id);
    if (!isSupplier && !isBuyer) {
      return errorResponse(403, "Not a party to this agreement");
    }

    const currentOffer = latestOffer(agreement);
    const currentOfferAuthor = currentOffer.proposedByCorpId;

    if (body.action === "accept") {
      if (body.reviewedRevision !== currentOffer.revision) {
        return errorResponse(409, "This offer is no longer current. Refresh and review its terms.");
      }
      if (currentOfferAuthor.equals(corp._id)) {
        return errorResponse(403, "Only the counterparty can accept");
      }
      if (agreement.status !== "pending") {
        return errorResponse(400, "Agreement is not pending");
      }
      if (isStateScopedCommodity(agreement.commodity) && !agreement.stateId) {
        return errorResponse(
          409,
          "This legacy proposal cannot be accepted because this service now sells in a local state market. Ask the supplier to propose it again naming the state."
        );
      }
      const parties = await loadParties(db, agreement);
      if (!parties) return errorResponse(404, "Counterparty corporation not found");
      const partiesError = await checkSupplyContractParties(db, {
        supplier: parties.supplier,
        buyer: parties.buyer,
        commodity: agreement.commodity,
      });
      if (partiesError) return errorResponse(403, partiesError);
      const reachError = await checkSupplyAgreementReach(db, {
        buyer: parties.buyer,
        commodity: agreement.commodity,
        stateId: agreement.stateId,
        readerIsBuyer: isBuyer,
      });
      if (reachError) return errorResponse(409, reachError);
      const gameState = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      );
      const currentTurn = gameState?.currentTurn ?? 0;
      const durationTurns = currentOffer.durationTurns ?? agreement.durationTurns;
      const now = new Date();
      // A set price is signed against the market of the moment it is signed.
      let acceptedPricing: SupplyAgreementPricing = pricingFieldsOf(currentOffer);
      let acceptedPremium = currentOffer.pricePremium;
      if (currentOffer.priceMode) {
        const signing = resolvePricingTerms(
          currentOffer,
          await currentMarketPrice(db, agreement.commodity)
        );
        if (!signing.ok) {
          return errorResponse(
            409,
            `${signing.error} The market has moved since this offer was made. Counter with a new price.`
          );
        }
        acceptedPricing = pricingFieldsOf(signing.terms);
        acceptedPremium = signing.terms.pricePremium;
      }
      const acceptedTerms = {
        volumeCap: currentOffer.volumeCap,
        ...(currentOffer.volumeMode ? { volumeMode: currentOffer.volumeMode } : {}),
        ...(currentOffer.outputShare !== undefined
          ? { outputShare: currentOffer.outputShare }
          : {}),
        pricePremium: acceptedPremium,
        ...acceptedPricing,
        exclusive: currentOffer.exclusive,
        ...(durationTurns !== undefined ? { durationTurns } : {}),
      };
      const accepted = await withSessionDb(db, async (transactionDb) => {
        if (
          !(await fenceNewSupplyAgreement(
            transactionDb,
            agreement.supplierCorpId,
            agreement.buyerCorpId
          ))
        )
          return null;
        return supplyAgreementsCollection(transactionDb).updateOne(
          {
            _id: agreement._id,
            status: "pending",
            proposedByCorpId: currentOfferAuthor,
            ...observedSupplyOffer(agreement),
            ...(agreement.currentOffer
              ? { "currentOffer.revision": body.reviewedRevision }
              : { offers: agreement.offers ?? { $exists: false } }),
          },
          {
            $set: {
              ...acceptedTerms,
              status: "active",
              startsAtTurn: currentTurn,
              ...(durationTurns !== undefined
                ? { expiresAtTurn: currentTurn + durationTurns }
                : {}),
              updatedAt: now,
            },
            ...(durationTurns === undefined ? { $unset: { expiresAtTurn: "" } } : {}),
          }
        );
      });
      if (!accepted)
        return errorResponse(403, "One of these companies has blocked trade with the other.");
      if (accepted.matchedCount === 0) {
        return errorResponse(409, "This offer is no longer current");
      }
      recordAudit({
        source: "api",
        action: "commodity.trade",
        category: "market",
        subject: { type: "supplyAgreement", id: agreement._id, name: agreement.commodity },
        counterparty: { type: "corporation", id: agreement.supplierCorpId },
        refs: { corporationId: agreement.buyerCorpId },
        delta: [{ field: "status", before: "pending", after: "active" }],
        outcome: "ok",
      });
      const author = isSupplier ? parties.buyer : parties.supplier;
      await notifySupplyAgreementEvent({
        recipient: author,
        actor: corp,
        agreementId: agreement._id!,
        commodity: agreement.commodity,
        event: "accepted",
      });
      return NextResponse.json({ success: true, status: "active" });
    }

    if (body.action === "counter" || body.action === "amend") {
      const amending = body.action === "amend";
      if (agreement.status !== "pending") {
        return errorResponse(
          400,
          amending
            ? "Only pending agreements can be amended"
            : "Only pending agreements can be countered"
        );
      }
      if (amending !== currentOfferAuthor.equals(corp._id)) {
        return errorResponse(
          403,
          amending
            ? "Only the author of the current offer can amend it"
            : "Only the counterparty can make the next offer"
        );
      }
      if (isStateScopedCommodity(agreement.commodity) && !agreement.stateId) {
        return errorResponse(
          409,
          "This legacy proposal cannot be countered because this service now sells in a local state market. Ask the supplier to propose it again naming the state."
        );
      }
      const counterPricing = resolvePricingTerms(
        body,
        await currentMarketPrice(db, agreement.commodity)
      );
      if (!counterPricing.ok) return errorResponse(400, counterPricing.error);

      const parties = await loadParties(db, agreement);
      if (!parties) return errorResponse(404, "Counterparty corporation not found");
      const supplier = parties.supplier;
      const partiesError = await checkSupplyContractParties(db, {
        supplier,
        buyer: parties.buyer,
        commodity: agreement.commodity,
      });
      if (partiesError) return errorResponse(403, partiesError);
      const reachError = await checkSupplyAgreementReach(db, {
        buyer: parties.buyer,
        commodity: agreement.commodity,
        stateId: agreement.stateId,
        readerIsBuyer: isBuyer,
      });
      if (reachError) return errorResponse(409, reachError);
      let capacity: { volumeCapValidated: boolean; currentTurn: number };
      try {
        capacity = await validateCapacity(db, supplier, {
          commodity: agreement.commodity,
          stateId: agreement.stateId,
          volumeCap: body.volumeCap,
        });
      } catch (error) {
        if (error instanceof SupplyAgreementCommandError) return responseForCommandError(error);
        throw error;
      }

      const now = new Date();
      const revision = currentOffer.revision + 1;
      const counterVolumeFields =
        body.volumeMode === "output_share" && body.outputShare !== undefined
          ? { volumeMode: "output_share" as const, outputShare: body.outputShare }
          : body.volumeMode === "fixed_units"
            ? { volumeMode: "fixed_units" as const }
            : {};
      const offer = makeOffer({
        revision,
        proposedByCorpId: corp._id,
        terms: {
          volumeCap: body.volumeCap,
          ...counterVolumeFields,
          ...counterPricing.terms,
          exclusive: body.exclusive,
          ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
        },
        proposedAt: now,
        proposedAtTurn: capacity.currentTurn,
      });
      const update: UpdateFilter<SupplyAgreement> = {
        $set: {
          volumeCap: body.volumeCap,
          ...counterVolumeFields,
          ...counterPricing.terms,
          exclusive: body.exclusive,
          proposedByCorpId: corp._id,
          currentOffer: offer,
          updatedAt: now,
          ...(body.durationTurns !== undefined ? { durationTurns: body.durationTurns } : {}),
          ...(capacity.volumeCapValidated ? { volumeCapBasis: "scaledCapacity" } : {}),
        },
        $push: { offers: offer },
        $unset: {
          ...(body.durationTurns === undefined ? { durationTurns: "" } : {}),
          ...(counterPricing.terms.priceMode === "indexed"
            ? { fixedUnitPrice: "", signingMarketPrice: "" }
            : {}),
        },
      };
      if (Object.keys(update.$unset ?? {}).length === 0) delete update.$unset;
      const result = await supplyAgreementsCollection(db).updateOne(
        {
          _id: agreement._id,
          status: "pending",
          proposedByCorpId: currentOfferAuthor,
          ...observedSupplyOffer(agreement),
          // An amendment rewrites the author's own offer, so it must lose to
          // any counter that landed after this agreement was read.
          ...(amending ? { updatedAt: agreement.updatedAt } : {}),
        },
        update
      );
      if (result.matchedCount === 0) {
        return errorResponse(409, "This offer is no longer current");
      }

      recordAudit({
        source: "api",
        action: "commodity.trade",
        category: "market",
        subject: { type: "supplyAgreement", id: agreement._id, name: agreement.commodity },
        counterparty: {
          type: "corporation",
          id: isSupplier ? agreement.buyerCorpId : agreement.supplierCorpId,
        },
        refs: { corporationId: corp._id },
        delta: [
          { field: "offerRevision", before: currentOffer.revision, after: revision },
          { field: "volumeCap", before: agreement.volumeCap, after: body.volumeCap },
          {
            field: "pricePremium",
            before: agreement.pricePremium,
            after: counterPricing.terms.pricePremium,
          },
          { field: "priceMode", before: agreement.priceMode ?? null, after: body.priceMode },
        ],
        outcome: "ok",
      });

      await notifyOfferRecipient({
        recipient: isSupplier ? parties.buyer : parties.supplier,
        proposer: corp,
        agreementId: agreement._id!,
        commodity: agreement.commodity,
        revision,
        action: amending ? "amended" : "countered",
      });
      return NextResponse.json({ success: true, status: "pending", revision });
    }

    if (body.action === "cancel") {
      if (agreement.status === "cancelled") {
        return errorResponse(400, "Agreement is already cancelled");
      }
      if (agreement.status === "cancelling") {
        return errorResponse(
          400,
          `Notice has already been served. This agreement ends on turn ${agreement.cancelEffectiveTurn ?? 0}.`
        );
      }
      // C6 — a PENDING agreement was never accepted, so nothing is owed and it
      // is simply withdrawn. A LIVE one takes notice: it keeps delivering and
      // keeps settling (premium AND shortfall damages) for
      // its notice period. Without that, cancellation was a
      // free option — the supplier can see its own production before settlement
      // runs, so it could cancel on exactly the turns it was going to be short
      // and the shortfall penalty only ever hit players who forgot to click.
      const gameState = await gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1 } }
      );
      const currentTurn = gameState?.currentTurn ?? 0;
      const immediate = agreement.status === "pending";
      const nextStatus: SupplyAgreement["status"] = immediate ? "cancelled" : "cancelling";
      // Notice scales with the term left on a fixed-term contract.
      const cancelEffectiveTurn = contractCancelEffectiveTurn(currentTurn, agreement.expiresAtTurn);
      const noticeTurns = cancelEffectiveTurn - currentTurn;
      const cancelled = await supplyAgreementsCollection(db).updateOne(
        { _id: agreement._id, status: agreement.status, ...observedSupplyOffer(agreement) },
        {
          $set: {
            status: nextStatus,
            ...(immediate ? {} : { cancelEffectiveTurn }),
            updatedAt: new Date(),
          },
        }
      );
      if (cancelled.matchedCount !== 1)
        return errorResponse(409, "This agreement changed. Refresh and review its current terms.");
      recordAudit({
        source: "api",
        action: "commodity.trade",
        category: "market",
        subject: { type: "supplyAgreement", id: agreement._id, name: agreement.commodity },
        counterparty: {
          type: "corporation",
          id: isSupplier ? agreement.buyerCorpId : agreement.supplierCorpId,
        },
        refs: { corporationId: corp._id },
        delta: [{ field: "status", before: agreement.status, after: nextStatus }],
        outcome: "ok",
      });
      const other = await corporationsCollection(db).findOne(
        { _id: isSupplier ? agreement.buyerCorpId : agreement.supplierCorpId },
        { projection: { userId: 1 } }
      );
      if (other) {
        await notifySupplyAgreementEvent({
          recipient: other,
          actor: corp,
          agreementId: agreement._id!,
          commodity: agreement.commodity,
          event: "cancelled",
          detail: immediate
            ? "The proposal was withdrawn."
            : `It keeps settling until turn ${cancelEffectiveTurn}.`,
        });
      }
      return NextResponse.json({
        success: true,
        status: nextStatus,
        ...(immediate ? {} : { cancelEffectiveTurn, noticeTurns }),
        message: immediate
          ? "Proposal withdrawn."
          : `Notice served. This agreement keeps running and settling for ${noticeTurns} more turns, then ends on turn ${cancelEffectiveTurn}.`,
      });
    }

    return errorResponse(400, "Unknown action (accept|counter|amend|cancel)");
  } catch (error) {
    return handleRouteError(error);
  }
}
