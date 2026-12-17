import { type Db, type ObjectId } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import { withSessionDb } from "@/lib/db/sessionDb";
import { acquisitionSettlementsCollection } from "@/lib/db/repositories/acquisitionSettlements";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type {
  AcquisitionBondManifest,
  AcquisitionSettlement,
} from "@/lib/db/types/acquisitionSettlement";
import { planBuyerBondRetirement } from "./rules/buyerBondRetirement";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";

export interface BondManifestQuote {
  offerId: ObjectId;
  targetId: ObjectId;
  buyerId: ObjectId;
  priceAnchor: number;
  priceInAcquirerCapital: number;
  acquirerCurrency: string;
  targetCurrency: string;
  worldEpochId: string;
}

export function activeMergerBonds(corporationId: ObjectId) {
  return {
    corporationId,
    issuerType: { $ne: "sovereign" as const },
    matured: { $ne: true },
    $or: [{ totalIssued: { $gt: 0 } }, { unsoldUnits: { $gt: 0 } }],
  };
}

export function planActiveMergerBonds(
  sourceBonds: readonly Bond[],
  buyerId: ObjectId
): { ok: true; bonds: AcquisitionBondManifest["bonds"] } | { ok: false; reason: string } {
  const bonds: AcquisitionBondManifest["bonds"] = [];
  for (const original of [...sourceBonds].sort((a, b) =>
    a._id.toString().localeCompare(b._id.toString())
  )) {
    if (
      !Number.isSafeInteger(original.totalIssued) ||
      original.totalIssued < 0 ||
      !Number.isSafeInteger(original.unsoldUnits ?? 0) ||
      (original.unsoldUnits ?? 0) < 0
    )
      return { ok: false, reason: "Invalid bond principal or unsold units" };
    if (original.totalIssued === 0 && !(original.unsoldUnits ?? 0)) continue;
    if ((original.unsoldUnits ?? 0) > 0 && original.primaryUnderwriting)
      return { ok: false, reason: "Unresolved underwriting mandate" };
    if (!Array.isArray(original.holders)) return { ok: false, reason: "Missing holder records" };
    const plan = planBuyerBondRetirement({
      buyerId: buyerId.toString(),
      totalIssued: original.totalIssued,
      publicFloat: original.publicFloat,
      centralBankHoldings: original.centralBankHoldings,
      holders: original.holders,
    });
    if (!plan.ok) return { ok: false, reason: plan.reason };
    bonds.push({
      original,
      buyerUnitsRetired: plan.buyerUnitsRetired,
      faceRetired: plan.faceRetired,
      remainingTotalIssued: plan.remainingTotalIssued,
      remainingHolders: plan.remainingHolders,
      cashToBuyer: 0,
    });
  }
  return { ok: true, bonds };
}

function matchesQuote(record: AcquisitionSettlement, quote: BondManifestQuote): boolean {
  return (
    record._id.equals(quote.offerId) &&
    record.targetCorporationId.equals(quote.targetId) &&
    record.acquirerCorporationId.equals(quote.buyerId) &&
    record.priceAnchor === quote.priceAnchor &&
    record.priceInAcquirerCapital === quote.priceInAcquirerCapital &&
    record.acquirerCurrency === quote.acquirerCurrency &&
    record.targetCurrency === quote.targetCurrency &&
    record.outcome !== "subsidiary"
  );
}

/** This evidence does not grant permission to transfer: servicing, issuance and
 * holder writes must share a fence with the eventual executor. */
export async function pinAcquisitionBondManifest(
  db: Db,
  quote: BondManifestQuote,
  allowAppliedLegs = false
): Promise<
  { ok: true; manifest: AcquisitionBondManifest; replayed: boolean } | { ok: false; reason: string }
> {
  return withSessionDb(db, async (tx) => {
    const journals = acquisitionSettlementsCollection<AcquisitionSettlement>(tx);
    const journal = await journals.findOne({ _id: quote.offerId });
    const game = await gameStateCollection(tx).findOne(
      { _id: "current" },
      { projection: { worldEpochId: 1, currentTurn: 1 } }
    );
    if (
      !journal ||
      !matchesQuote(journal, quote) ||
      !Number.isFinite(quote.priceAnchor) ||
      quote.priceAnchor < 0 ||
      !Number.isFinite(quote.priceInAcquirerCapital) ||
      quote.priceInAcquirerCapital < 0 ||
      !quote.worldEpochId ||
      game?.worldEpochId !== quote.worldEpochId
    )
      return { ok: false, reason: "Journal, quote, or world changed" };
    if (journal.bondManifest) {
      const saved = journal.bondManifest;
      if (
        saved.worldEpochId !== quote.worldEpochId ||
        !saved.offerId.equals(quote.offerId) ||
        !saved.targetCorporationId.equals(quote.targetId) ||
        !saved.acquirerCorporationId.equals(quote.buyerId) ||
        saved.priceAnchor !== quote.priceAnchor ||
        saved.priceInAcquirerCapital !== quote.priceInAcquirerCapital ||
        saved.acquirerCurrency !== quote.acquirerCurrency ||
        saved.targetCurrency !== quote.targetCurrency
      )
        return { ok: false, reason: "Manifest disagrees with the offer or world" };
      return { ok: true, manifest: journal.bondManifest, replayed: true };
    }
    if (
      journal.status !== "in_progress" ||
      (!allowAppliedLegs && journal.legs.some((leg) => leg.applied))
    )
      return { ok: false, reason: "Settlement has already moved money" };
    const offer = await acquisitionOffersCollection(tx).findOne({ _id: quote.offerId });
    const issuer = await corporationsCollection(tx).findOne(
      { _id: quote.targetId, acquisitionSettlementId: quote.offerId },
      { projection: { countryId: 1, liquidCurrencyCode: 1 } }
    );
    const sourceBonds = await bondsCollection(tx).find(activeMergerBonds(quote.targetId)).toArray();
    if (
      !offer ||
      !offer.acquirerCorporationId.equals(quote.buyerId) ||
      !offer.targetCorporationId.equals(quote.targetId) ||
      offer.priceAnchor !== quote.priceAnchor ||
      offer.outcome === "subsidiary" ||
      !issuer ||
      (resolveCorpLiquidCurrencyCode(issuer) ?? "USD") !== quote.targetCurrency ||
      !Number.isSafeInteger(game.currentTurn) ||
      game.currentTurn < 0
    )
      return { ok: false, reason: "Offer or issuer claim changed" };
    const planned = planActiveMergerBonds(sourceBonds, quote.buyerId);
    if (!planned.ok) return planned;
    const bonds = planned.bonds;
    if (!bonds.length) return { ok: false, reason: "No outstanding or unplaced bond units" };
    const manifest: AcquisitionBondManifest = {
      version: 1,
      worldEpochId: quote.worldEpochId,
      capturedTurn: game.currentTurn,
      offerId: quote.offerId,
      targetCorporationId: quote.targetId,
      acquirerCorporationId: quote.buyerId,
      priceAnchor: quote.priceAnchor,
      priceInAcquirerCapital: quote.priceInAcquirerCapital,
      acquirerCurrency: quote.acquirerCurrency,
      targetCurrency: quote.targetCurrency,
      issuerCountryPresent: Object.hasOwn(issuer, "countryId"),
      issuerCountry: issuer.countryId ?? null,
      issuerLiquidCurrencyPresent: Object.hasOwn(issuer, "liquidCurrencyCode"),
      issuerLiquidCurrency: issuer.liquidCurrencyCode ?? null,
      bonds,
    };
    const write = await journals.updateOne(
      {
        _id: quote.offerId,
        status: "in_progress",
        bondManifest: { $exists: false },
        ...(!allowAppliedLegs && { "legs.applied": { $ne: true } }),
      },
      { $set: { bondManifest: manifest, updatedAt: new Date() } }
    );
    if (write.modifiedCount !== 1) throw new Error("Bond manifest claim lost");
    return { ok: true, manifest, replayed: false };
  });
}
