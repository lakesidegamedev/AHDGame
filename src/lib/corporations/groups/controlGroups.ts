/**
 * Control groups for size costs: every corporation resolved to its ultimate
 * controlling corporate owner, following >50% control links whether or not the
 * subsidiary is formalized. Owner decision 2026-10-20 (contestability plan):
 * size costs are measured on the whole group so splitting a business into
 * subsidiaries, including NPP-run ones, does not dodge them.
 *
 * Tax groups (`resolveFormalizedGroups`) still require formalization; this is
 * a separate, wider grouping used only for size costs.
 */
import type { Corporation } from "@/lib/db/types/corporation";
import {
  corporateOwnershipRows,
  getControllingCorporateParent,
  SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT,
} from "@/lib/corporations/corporateOwnership";
import { CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT } from "@/lib/mechanicalLaws/rules";
import { resolveMembershipRows } from "./rules/membership";

export interface CorporateCrossHolding {
  holderCorpId: string;
  targetCorpId: string;
  pct: number;
}

/** Extract non-controlling corporate cross-holdings (20%–50% voting power). */
export function extractCrossHoldings(
  corps: readonly Pick<
    Corporation,
    "_id" | "shareholders" | "totalShares" | "superShareMultiplier"
  >[]
): CorporateCrossHolding[] {
  const out: CorporateCrossHolding[] = [];
  for (const corp of corps) {
    const targetCorpId = corp._id.toString();
    for (const holder of corporateOwnershipRows(corp as Corporation)) {
      if (
        holder.pct >= CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT &&
        holder.pct <= SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT
      ) {
        out.push({
          holderCorpId: holder.corporationId.toString(),
          targetCorpId,
          pct: holder.pct,
        });
      }
    }
  }
  return out;
}

/** Root (ultimate controller) id for every corporation, itself when uncontrolled. */
export function controlGroupRootByCorpId(
  corps: readonly Pick<
    Corporation,
    "_id" | "shareholders" | "totalShares" | "superShareMultiplier"
  >[]
): Map<string, string> {
  return resolveMembershipRows(
    corps.map((c) => ({
      id: c._id.toString(),
      parentId: getControllingCorporateParent(c as Corporation)?.corporationId.toString(),
      formalized: true,
    }))
  ).rootByCorpId;
}

/** Sum a per-corporation quantity over each corporation's control group. */
export function groupTotals(
  rootByCorpId: ReadonlyMap<string, string>,
  valueByCorpId: ReadonlyMap<string, number>
): Map<string, number> {
  const byRoot = new Map<string, number>();
  for (const [corpId, value] of valueByCorpId) {
    const root = rootByCorpId.get(corpId) ?? corpId;
    byRoot.set(root, (byRoot.get(root) ?? 0) + value);
  }
  const byCorp = new Map<string, number>();
  for (const corpId of valueByCorpId.keys()) {
    byCorp.set(corpId, byRoot.get(rootByCorpId.get(corpId) ?? corpId) ?? 0);
  }
  return byCorp;
}

/**
 * Sum a per-corporation quantity over each corporation's control group, plus
 * proportional attribution from >=20% non-controlling corporate cross-holdings
 * held in outside groups. Keeps `groupTotals` unchanged when no cross-holdings
 * exist, while preventing a parent from dodging size costs via 30–40% stakes.
 */
export function groupTotalsWithCrossHoldings(
  rootByCorpId: ReadonlyMap<string, string>,
  valueByCorpId: ReadonlyMap<string, number>,
  crossHoldings: readonly CorporateCrossHolding[]
): Map<string, number> {
  const directByRoot = new Map<string, number>();
  for (const [corpId, value] of valueByCorpId) {
    const root = rootByCorpId.get(corpId) ?? corpId;
    directByRoot.set(root, (directByRoot.get(root) ?? 0) + value);
  }
  const effectiveByRoot = new Map<string, number>(directByRoot);
  if (crossHoldings.length > 0) {
    const stakeByRootPair = new Map<string, number>();
    for (const ch of crossHoldings) {
      if (
        !(ch.pct >= CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT) ||
        ch.pct > SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT
      ) {
        continue;
      }
      const holderRoot = rootByCorpId.get(ch.holderCorpId) ?? ch.holderCorpId;
      const targetRoot = rootByCorpId.get(ch.targetCorpId) ?? ch.targetCorpId;
      if (holderRoot === targetRoot) continue;
      const pairKey = `${holderRoot}|${targetRoot}`;
      stakeByRootPair.set(pairKey, Math.min(100, (stakeByRootPair.get(pairKey) ?? 0) + ch.pct));
    }
    for (const [pairKey, pct] of stakeByRootPair) {
      const [holderRoot, targetRoot] = pairKey.split("|");
      const targetVal = directByRoot.get(targetRoot) ?? 0;
      if (!(targetVal > 0)) continue;
      effectiveByRoot.set(
        holderRoot,
        (effectiveByRoot.get(holderRoot) ?? 0) + targetVal * (pct / 100)
      );
    }
  }
  const byCorp = new Map<string, number>();
  for (const corpId of valueByCorpId.keys()) {
    byCorp.set(corpId, effectiveByRoot.get(rootByCorpId.get(corpId) ?? corpId) ?? 0);
  }
  return byCorp;
}

/** Ids of every corporation sharing `corpId`'s control group, itself included. */
export function controlGroupMemberIds(
  rootByCorpId: ReadonlyMap<string, string>,
  corpId: string
): string[] {
  const root = rootByCorpId.get(corpId) ?? corpId;
  const members: string[] = [];
  for (const [id, r] of rootByCorpId) if (r === root) members.push(id);
  return members.length > 0 ? members : [corpId];
}
