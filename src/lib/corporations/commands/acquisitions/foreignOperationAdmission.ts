import { type Db, type ObjectId } from "mongodb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { hasUnresolvedAutopilotTurn } from "@/lib/corporations/autopilotTurnGuard";
import { foreignAcquisitionBlocked } from "@/lib/corporations/foreignOperations/admission";
import { marketEntryMessage } from "@/lib/corporations/rules/marketEntry";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";
import { acquisitionOutcomeOf } from "./rules/subsidiaryOutcome";

type Admission = NonNullable<AcquisitionOffer["foreignOperationAdmission"]>;
type Outcome =
  | { ok: true; admission: Admission; replayed: boolean }
  | { ok: false; status: number; error: string };

/** Claim an accepted acquisition and admit its sites before the first payout. */
export async function prepareForeignMergerAdmission(
  db: Db,
  input: { offerId: ObjectId; acquirerId: ObjectId; targetId: ObjectId; subsidiary?: boolean }
): Promise<Outcome> {
  return withAtomicResult(db, async (tx): Promise<Outcome> => {
    const fence = await fenceEconomicTurn(tx);
    if (fence) return fence;
    const clock = await gameStateCollection(tx).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, processingTargetTurn: 1 } }
    );
    if (!clock || hasUnresolvedAutopilotTurn(clock))
      return { ok: false, status: 409, error: "The previous turn is still recovering." };
    const offers = acquisitionOffersCollection(tx);
    const offer = await offers.findOne({
      _id: input.offerId,
      status: "accepted",
      acquirerCorporationId: input.acquirerId,
      targetCorporationId: input.targetId,
    });
    if (!offer || (acquisitionOutcomeOf(offer) === "subsidiary") !== (input.subsidiary === true))
      return { ok: false, status: 409, error: "The acquisition offer changed." };
    const corporations = corporationsCollection(tx);
    const [target, acquirer] = await Promise.all([
      corporations.findOne({ _id: input.targetId }, { projection: { acquisitionSettlementId: 1 } }),
      corporations.findOne({ _id: input.acquirerId }, { projection: { _id: 1 } }),
    ]);
    if (!acquirer)
      return { ok: false, status: 409, error: "The acquiring corporation no longer exists." };
    if (!target)
      return { ok: false, status: 409, error: "The target corporation no longer exists." };
    if (offer.foreignOperationAdmission && target.acquisitionSettlementId?.equals(input.offerId)) {
      const admission = offer.foreignOperationAdmission;
      if (
        admission.version !== 1 ||
        !admission.acquirerCorporationId.equals(input.acquirerId) ||
        !admission.targetCorporationId.equals(input.targetId) ||
        (admission.subsidiary === true) !== (input.subsidiary === true)
      )
        return {
          ok: false,
          status: 409,
          error: "The merger admission no longer matches its claim.",
        };
      return { ok: true, admission, replayed: true };
    }
    const sites = await loadForeignAcquisitionSites(tx, input.targetId);
    if (!sites) return { ok: false, status: 409, error: "An operating region is unavailable." };
    const targetCountryIds = [...new Set(sites.map((site) => site.countryId))];
    if (targetCountryIds.length > 0) {
      const backgroundHost = await countryGameStatesCollection(tx).findOne(
        { _id: { $in: targetCountryIds }, backgroundCountry: true },
        { projection: { _id: 1 } }
      );
      if (backgroundHost) {
        return {
          ok: false,
          status: 403,
          error: marketEntryMessage("background_country"),
        };
      }
    }
    if (
      await foreignAcquisitionBlocked(tx, {
        corporationId: input.acquirerId,
        currentTurn: clock.currentTurn,
        markets: sites.map((site) => ({
          hostCountryId: site.countryId,
          sectorType: site.sectorType,
        })),
      })
    )
      return {
        ok: false,
        status: 403,
        error: "A country restricts your company from acquiring operations in this industry.",
      };
    const claim = await corporations.updateOne(
      {
        _id: input.targetId,
        ...(input.subsidiary
          ? {}
          : {
              primaryUnderwritingIncomingFunding: { $exists: false },
              headquartersRelocationBondFunding: { $exists: false },
            }),
        $or: [
          { acquisitionSettlementId: { $exists: false } },
          { acquisitionSettlementId: input.offerId },
        ],
      },
      { $set: { acquisitionSettlementId: input.offerId, updatedAt: new Date() } }
    );
    if (claim.matchedCount !== 1)
      return { ok: false, status: 409, error: "Another acquisition owns the target." };
    const admission: Admission = {
      version: 1,
      acquirerCorporationId: input.acquirerId,
      targetCorporationId: input.targetId,
      ...(input.subsidiary ? { subsidiary: true } : {}),
      sites,
    };
    const pinned = await offers.updateOne(
      { _id: input.offerId, status: "accepted" },
      { $set: { foreignOperationAdmission: admission } }
    );
    if (pinned.matchedCount !== 1)
      return { ok: false, status: 409, error: "The merger offer changed." };
    return { ok: true, admission, replayed: false };
  });
}

export async function loadForeignAcquisitionSites(db: Db, targetId: ObjectId) {
  const sectors = await corporateSectorsCollection(db)
    .find({ corporationId: targetId }, { projection: { _id: 1, stateId: 1, sectorType: 1 } })
    .toArray();
  const regionIds = [...new Set(sectors.map((site) => site.stateId))];
  const regions = await statesCollection(db)
    .find({ _id: { $in: regionIds } }, { projection: { _id: 1, countryId: 1 } })
    .toArray();
  const byRegion = new Map(regions.map((region) => [region._id, region.countryId]));
  if (regionIds.some((id) => !byRegion.has(id))) return null;
  return sectors.map((site) => ({
    siteId: site._id,
    stateId: site.stateId,
    countryId: byRegion.get(site.stateId)!,
    sectorType: site.sectorType,
  }));
}

/** Before payout begins, the claimed target must still have exactly these sites. */
export function foreignMergerSitesMatch(
  admission: Admission,
  currentSites: ReadonlyArray<Admission["sites"][number]>
): boolean {
  if (admission.sites.length !== currentSites.length) return false;
  const expected = new Map(admission.sites.map((site) => [site.siteId.toString(), site]));
  if (expected.size !== admission.sites.length) return false;
  const seen = new Set<string>();
  for (const site of currentSites) {
    const id = site.siteId.toString();
    const prior = expected.get(id);
    if (
      !prior ||
      seen.has(id) ||
      prior.stateId !== site.stateId ||
      prior.countryId !== site.countryId ||
      prior.sectorType !== site.sectorType
    )
      return false;
    seen.add(id);
  }
  return true;
}
