/**
 * Is the divestiture order actually satisfied?
 *
 * Measured, not procedural. A spin-off alone does NOT discharge the order: the
 * spun-off corporation is wholly parent-owned at creation, so the same group
 * still holds the same share of the same market. Moving a business into a
 * subsidiary is a filing, not a divestiture. Selling it down until the group no
 * longer controls it is.
 *
 * So the test is: does the acquirer's CONTROLLED GROUP still hold at or above
 * the threshold in the ordered industry? The group is the corp plus every
 * corporation it controls (>50% voting power), which is the same de-facto
 * control definition the subsidiary model uses. Spin off and sell down and the
 * order clears; spin off and keep it and the order stands.
 */

import { logger } from "@/lib/observability/logger";
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CorporationType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import { getControllingCorporateParent } from "../corporateOwnership";
import { computeMarketSharePercent } from "../marketShare";
import { loadIndustryBasis, type IndustryBasis } from "../corpMarketShare";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/** Read settled voting control once for all roots in a sweep. */
export async function loadControlChildren(db: Db) {
  const corps = (await corporationsCollection(db)
    .find({}, { projection: { shareholders: 1, totalShares: 1, superShareMultiplier: 1 } })
    .toArray()) as Corporation[];

  const children = new Map<string, string[]>();
  for (const corp of corps) {
    const parent = getControllingCorporateParent(corp);
    if (!parent) continue;
    const id = parent.corporationId.toString();
    let list = children.get(id);
    if (!list) children.set(id, (list = []));
    list.push(corp._id.toString());
  }
  return children;
}

export async function controlledGroupIds(
  db: Db,
  rootId: ObjectId,
  children?: ReadonlyMap<string, readonly string[]>
): Promise<Set<string>> {
  const index = children ?? (await loadControlChildren(db));
  const group = new Set([rootId.toString()]);
  // Set iteration visits new members once, including in an ownership cycle.
  for (const id of group) for (const child of index.get(id) ?? []) group.add(child);
  return group;
}

/**
 * The controlled group's combined share of one industry in one country, on the
 * shared `loadIndustryBasis` denominator.
 */
export async function groupIndustrySharePercent(
  db: Db,
  rootId: ObjectId,
  countryId: CountryId,
  sectorType: CorporationType,
  plantsEnabled: boolean
): Promise<number> {
  const byType = await loadIndustryBasis(db, countryId, [sectorType], plantsEnabled);
  const basis = byType.get(sectorType);
  if (!basis || basis.basisMarket <= 0) return 0;

  const group = await controlledGroupIds(db, rootId);
  return controlledShare(basis, group);
}

function controlledShare(basis: IndustryBasis | undefined, group: ReadonlySet<string>) {
  if (!basis || basis.basisMarket <= 0) return 0;
  let groupBasis = 0;
  for (const [corpId, value] of basis.basisByCorp) {
    if (group.has(corpId)) groupBasis += value;
  }
  return Math.round(computeMarketSharePercent(groupBasis, basis.basisMarket) * 100) / 100;
}

/**
 * Discharge the acquirer's divestiture order if its group has fallen back below
 * the threshold the review measured it against. Safe to call opportunistically
 * (after a spin-off, a share sale, a sector sale) and from the turn sweep.
 *
 * Returns true when the order was discharged by this call.
 */
export async function settleDivestitureIfSatisfied(
  db: Db,
  corporation: Pick<Corporation, "_id" | "pendingDivestiture">,
  measurement?: { basis: IndustryBasis | undefined; group: ReadonlySet<string> }
): Promise<boolean> {
  const obligation = corporation.pendingDivestiture;
  if (!obligation) return false;

  const share = measurement
    ? controlledShare(measurement.basis, measurement.group)
    : await groupIndustrySharePercent(
        db,
        corporation._id,
        obligation.countryId as CountryId,
        obligation.sectorType,
        false
      );
  if (
    !obligation.countryId ||
    !Number.isFinite(obligation.thresholdPercent) ||
    share >= obligation.thresholdPercent
  ) {
    return false;
  }

  await corporationsCollection(db).updateOne(
    { _id: corporation._id },
    { $unset: { pendingDivestiture: "" }, $set: { updatedAt: new Date() } }
  );
  logger.info(
    "mergerReview",
    `cleared satisfied divestiture order for corp ${corporation._id.toString()} (${obligation.countryId} ${obligation.sectorType}: ${share}% < ${obligation.thresholdPercent}%)`
  );
  return true;
}
