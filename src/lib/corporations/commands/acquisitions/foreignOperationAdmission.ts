import { type Db, type ObjectId } from "mongodb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { hasUnresolvedAutopilotTurn } from "@/lib/corporations/autopilotTurnGuard";
import { foreignAcquisitionBlocked } from "@/lib/corporations/foreignOperations/admission";
import { acquisitionOffersCollection } from "@/lib/db/repositories/acquisitionOffers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";

type Admission = NonNullable<AcquisitionOffer["foreignOperationAdmission"]>;
type Outcome =
  | { ok: true; admission: Admission; replayed: boolean }
  | { ok: false; status: number; error: string };

/**
 * Prepare only: callers must also protect the pinned sites throughout settlement.
 * This function is not yet a substitute for the acquisition's full lifecycle.
 */
export async function prepareForeignMergerAdmission(
  db: Db,
  input: { offerId: ObjectId; acquirerId: ObjectId; targetId: ObjectId }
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
    if (!offer || offer.outcome === "subsidiary")
      return { ok: false, status: 409, error: "The merger offer changed." };
    const corporations = corporationsCollection(tx);
    const [target, acquirer] = await Promise.all([
      corporations.findOne({ _id: input.targetId }, { projection: { acquisitionSettlementId: 1 } }),
      corporations.findOne({ _id: input.acquirerId }, { projection: { _id: 1 } }),
    ]);
    if (!acquirer)
      return { ok: false, status: 409, error: "The acquiring corporation no longer exists." };
    if (!target)
      return { ok: false, status: 409, error: "The target corporation no longer exists." };
    if (offer.foreignOperationAdmission) {
      const admission = offer.foreignOperationAdmission;
      if (
        admission.version !== 1 ||
        !admission.acquirerCorporationId.equals(input.acquirerId) ||
        !admission.targetCorporationId.equals(input.targetId) ||
        !target.acquisitionSettlementId?.equals(input.offerId)
      )
        return {
          ok: false,
          status: 409,
          error: "The merger admission no longer matches its claim.",
        };
      return { ok: true, admission, replayed: true };
    }
    const sectors = await corporateSectorsCollection(tx)
      .find(
        { corporationId: input.targetId },
        { projection: { _id: 1, stateId: 1, sectorType: 1 } }
      )
      .toArray();
    const regionIds = [...new Set(sectors.map((site) => site.stateId))];
    const regions = await statesCollection(tx)
      .find({ _id: { $in: regionIds } }, { projection: { _id: 1, countryId: 1 } })
      .toArray();
    const byRegion = new Map(regions.map((region) => [region._id, region.countryId]));
    if (regionIds.some((id) => !byRegion.has(id)))
      return { ok: false, status: 409, error: "An operating region is unavailable." };
    const sites = sectors
      .map((site) => ({
        siteId: site._id,
        stateId: site.stateId,
        countryId: byRegion.get(site.stateId)!,
        sectorType: site.sectorType,
      }))
      .sort((a, b) => a.siteId.toString().localeCompare(b.siteId.toString()));
    if (
      await foreignAcquisitionBlocked(tx, {
        corporationId: input.acquirerId,
        currentTurn: clock.currentTurn,
        markets: sectors.map((site) => ({
          hostCountryId: byRegion.get(site.stateId)!,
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
        $or: [
          { acquisitionSettlementId: { $exists: false } },
          { acquisitionSettlementId: input.offerId },
        ],
      },
      { $set: { acquisitionSettlementId: input.offerId } }
    );
    if (claim.matchedCount !== 1)
      return { ok: false, status: 409, error: "Another acquisition owns the target." };
    const admission: Admission = {
      version: 1,
      acquirerCorporationId: input.acquirerId,
      targetCorporationId: input.targetId,
      sites,
    };
    const pinned = await offers.updateOne(
      { _id: input.offerId, status: "accepted", foreignOperationAdmission: { $exists: false } },
      { $set: { foreignOperationAdmission: admission } }
    );
    if (pinned.matchedCount !== 1)
      return { ok: false, status: 409, error: "The merger offer changed." };
    return { ok: true, admission, replayed: false };
  });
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
