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
import { createNotification } from "@/lib/notifications";
import { getControllingCorporateParent } from "../corporateOwnership";
import { computeMarketSharePercent } from "../marketShare";
import {
  loadIndustryBasis,
  type IndustryBasis,
  type IndustryBasisLookups,
} from "../corpMarketShare";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { evaluateDivestitureCompliance } from "./rules/divestitureCompliance";

const SYSTEM_USER_ID = "000000000000000000000000";

export interface MergerReviewLookups extends IndustryBasisLookups {
  corporations?: readonly Pick<
    Corporation,
    "_id" | "shareholders" | "totalShares" | "superShareMultiplier"
  >[];
}

/** Build the controlling-parent to children adjacency map from already-loaded corporations. */
export function controlChildrenFromCorporations(
  corps: readonly Pick<
    Corporation,
    "_id" | "shareholders" | "totalShares" | "superShareMultiplier"
  >[]
): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const corp of corps) {
    const parent = getControllingCorporateParent(corp as Corporation);
    if (!parent) continue;
    const id = parent.corporationId.toString();
    let list = children.get(id);
    if (!list) children.set(id, (list = []));
    list.push(corp._id.toString());
  }
  return children;
}

/** Read settled voting control once for all roots in a sweep. */
export async function loadControlChildren(db: Db) {
  // A corporation without any corporate shareholder entry cannot have a controlling parent.
  const corps = (await corporationsCollection(db)
    .find(
      { "shareholders.corporationId": { $exists: true } },
      { projection: { shareholders: 1, totalShares: 1, superShareMultiplier: 1 } }
    )
    .toArray()) as Corporation[];

  return controlChildrenFromCorporations(corps);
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

function groupHasActiveBasis(
  basis: IndustryBasis | undefined,
  group: ReadonlySet<string>
): boolean {
  if (!basis) return false;
  for (const [corpId, value] of basis.basisByCorp) {
    if (group.has(corpId) && value > 0) return true;
  }
  return false;
}

/**
 * Send an inbox compliance receipt once an antitrust divestiture order is
 * cleared. Best-effort: never blocks or throws.
 */
export async function sendDivestitureComplianceReceipt(
  corporation: Pick<Corporation, "_id"> & { name?: string; userId?: ObjectId | null },
  obligation: NonNullable<Corporation["pendingDivestiture"]>,
  evaluation: { reason: string; sharePercent: number; thresholdPercent: number }
): Promise<void> {
  if (!corporation.userId || corporation.userId.toString() === SYSTEM_USER_ID) return;
  const corpName = corporation.name ?? "Your corporation";
  const sectorLabel = obligation.sectorType.split("_").join(" ");
  const reasonCopy =
    evaluation.reason === "no_sectors_held"
      ? `${corpName}'s group no longer holds any active ${sectorLabel} sectors in ${obligation.countryId}`
      : `${corpName}'s group share of ${sectorLabel} in ${obligation.countryId} is now ${evaluation.sharePercent}% (below the ${evaluation.thresholdPercent}% limit)`;
  try {
    await createNotification({
      userId: corporation.userId,
      type: "merger_review_decided",
      title: "Divestiture order satisfied",
      message: `${reasonCopy}. The antitrust divestiture order has been cleared and acquisitions are unblocked.`,
      metadata: {
        corporationId: corporation._id.toHexString(),
        mergerReviewId: obligation.reviewId.toHexString(),
        countryId: obligation.countryId,
        sectorType: obligation.sectorType,
      },
    });
  } catch {
    // Best-effort receipt: never fail reconciliation on notification error.
  }
}

/**
 * Discharge the acquirer's divestiture order if its group has fallen back below
 * the threshold the review measured it against or no longer holds sectors of
 * that type in the ordered country. Safe to call opportunistically (after a
 * spin-off, a share sale, a sector sale, or sector abandonment) and from the
 * turn sweep.
 *
 * Returns true when the order was discharged by this call.
 */
export async function settleDivestitureIfSatisfied(
  db: Db,
  corporation: Pick<Corporation, "_id" | "pendingDivestiture"> & {
    name?: string;
    userId?: ObjectId | null;
  },
  measurement?: {
    basis: IndustryBasis | undefined;
    group: ReadonlySet<string>;
    groupSectorCount?: number;
  }
): Promise<boolean> {
  const obligation = corporation.pendingDivestiture;
  if (!obligation) return false;

  let share: number;
  let hasIndustryBasis: boolean;
  let groupSectorCount: number | undefined = measurement?.groupSectorCount;

  if (measurement) {
    share = controlledShare(measurement.basis, measurement.group);
    hasIndustryBasis = Boolean(measurement.basis && measurement.basis.basisMarket > 0);
    if (
      groupSectorCount === undefined &&
      !groupHasActiveBasis(measurement.basis, measurement.group)
    ) {
      groupSectorCount = 0;
    }
  } else {
    share = await groupIndustrySharePercent(
      db,
      corporation._id,
      obligation.countryId as CountryId,
      obligation.sectorType,
      false
    );
    hasIndustryBasis = share > 0;
  }

  const evaluation = evaluateDivestitureCompliance({
    countryId: obligation.countryId,
    thresholdPercent: obligation.thresholdPercent,
    sharePercent: share,
    groupSectorCount,
    hasIndustryBasis,
  });
  if (!evaluation.satisfied) {
    return false;
  }

  const updateRes = await corporationsCollection(db).updateOne(
    { _id: corporation._id },
    { $unset: { pendingDivestiture: "" }, $set: { updatedAt: new Date() } }
  );
  if (updateRes.modifiedCount !== 0) {
    void sendDivestitureComplianceReceipt(corporation, obligation, evaluation);
  }
  logger.info(
    "mergerReview",
    `cleared satisfied divestiture order for corp ${corporation._id.toString()} (${obligation.countryId} ${obligation.sectorType}: ${evaluation.sharePercent}% < ${obligation.thresholdPercent}%, reason=${evaluation.reason})`
  );
  return true;
}

/**
 * Count all sectors (including mothballed sites) held by `group` in `countryId` for `sectorType`.
 */
export async function countGroupActiveSectors(
  db: Db,
  group: ReadonlySet<string>,
  countryId: CountryId,
  sectorType: CorporationType
): Promise<number> {
  const groupIds = [...group].filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (groupIds.length === 0) return 0;
  return corporateSectorsCollection(db).countDocuments({
    corporationId: { $in: groupIds },
    countryId,
    sectorType,
  });
}

/**
 * On-demand reconciliation hook: walk `corporationId` and any controlling
 * parent chain above it; for every corporation carrying a `pendingDivestiture`,
 * re-measure and clear it immediately if satisfied.
 */
export async function reconcileGroupDivestitureForCorporation(
  db: Db,
  corporationId: ObjectId
): Promise<number> {
  const allCorps = (await corporationsCollection(db)
    .find(
      {},
      {
        projection: {
          name: 1,
          userId: 1,
          pendingDivestiture: 1,
          shareholders: 1,
          totalShares: 1,
          superShareMultiplier: 1,
        },
      }
    )
    .toArray()) as Corporation[];

  const byId = new Map<string, Corporation>();
  const children = new Map<string, string[]>();
  for (const corp of allCorps) {
    byId.set(corp._id.toString(), corp);
    const parent = getControllingCorporateParent(corp);
    if (!parent) continue;
    const parentHex = parent.corporationId.toString();
    let list = children.get(parentHex);
    if (!list) children.set(parentHex, (list = []));
    list.push(corp._id.toString());
  }

  const visited = new Set<string>();
  let currentHex: string | null = corporationId.toString();
  let cleared = 0;

  for (let depth = 0; depth < 8 && currentHex; depth++) {
    if (visited.has(currentHex)) break;
    visited.add(currentHex);

    const corp = byId.get(currentHex);
    if (!corp) break;
    if (corp.pendingDivestiture) {
      const group = await controlledGroupIds(db, corp._id, children);
      const [byType, groupSectorCount] = await Promise.all([
        loadIndustryBasis(
          db,
          corp.pendingDivestiture.countryId as CountryId,
          [corp.pendingDivestiture.sectorType],
          false
        ),
        countGroupActiveSectors(
          db,
          group,
          corp.pendingDivestiture.countryId as CountryId,
          corp.pendingDivestiture.sectorType
        ),
      ]);
      const basis = byType.get(corp.pendingDivestiture.sectorType);
      if (await settleDivestitureIfSatisfied(db, corp, { basis, group, groupSectorCount })) {
        cleared += 1;
      }
    }
    const parent = getControllingCorporateParent(corp);
    currentHex = parent ? parent.corporationId.toString() : null;
  }

  return cleared;
}
