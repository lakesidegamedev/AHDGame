import type { Db } from "mongodb";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import type { EnactedLaw } from "@/lib/db/types/budget";
import {
  canonicalizeLegislationTypeId,
  getEquivalentLegislationTypeIds,
} from "@/lib/legislationTypeAliases";
import { regionalDefaultLevel } from "@/lib/politicalLegislation/regionalDefaults";
import { resolveOptionLabel } from "./optionLabel";
import { resolveProvisionPolicyOption, type ResolvableProvision } from "./resolvePolicyOption";
import { policyStoreId, type SnapshotFields } from "./currentLaw";
import type { FiscalScope } from "./types";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";

export type SnapshottableProvision = ResolvableProvision &
  SnapshotFields & { legislationTypeId: string };

/**
 * A bill's `provisions` array is heterogeneous: policy rows sit alongside
 * subsidy / end_subsidy rows, which have no policy option and no current law.
 * Only the policy rows can be snapshotted.
 *
 * Deliberately an allowlist, unlike `db/types/legislation.isPolicyProvision`,
 * which lists the types that are NOT policy provisions. A denylist silently
 * treats any newly added provision type as a policy provision until someone
 * remembers to extend it; this one refuses anything it does not recognise. Do
 * not "unify" the two.
 */
function isSnapshottablePolicyProvision(value: unknown): value is SnapshottableProvision {
  if (typeof value !== "object" || value === null) return false;
  const provision = value as { type?: unknown; legislationTypeId?: unknown };
  if (provision.type !== undefined && provision.type !== "policy") return false;
  return typeof provision.legislationTypeId === "string" && provision.legislationTypeId.length > 0;
}

/**
 * Snapshot the policy provisions of a mixed provisions array, in place,
 * preserving every row's original position.
 *
 * Shared by both regional write sites (proposal and governor-queue fire) so the
 * position-preserving walk is written once.
 */
export async function snapshotPolicyProvisionsInPlace<T>(
  db: Db,
  provisions: T[],
  scope: FiscalScope
): Promise<void> {
  const positions: number[] = [];
  const policyProvisions: SnapshottableProvision[] = [];
  provisions.forEach((provision, index) => {
    if (!isSnapshottablePolicyProvision(provision)) return;
    positions.push(index);
    policyProvisions.push(provision);
  });
  if (policyProvisions.length === 0) return;

  const snapshotted = await snapshotBillPolicyProvisions(db, scope, policyProvisions);
  positions.forEach((position, i) => {
    provisions[position] = snapshotted[i] as T;
  });
}

/**
 * Freeze the proposed and current option labels at proposal time so historical
 * bill detail does not drift after the law changes.
 *
 * Wired to every bill-creation site, national and regional. Only the national
 * ones called it before, which is why a region bill rendered its own enacted
 * outcome as "Current law".
 *
 * Labels are stamped as SEPARATE name and explanation fields. Nothing combines
 * them; the read path and the client keep them apart.
 *
 * Safe to run after `stampTaxSliderProvisions`: a slider provision carries a
 * synthetic "rate:<value>" option id that resolves to no seeded option, so the
 * conditional spreads leave its already-stamped labels alone.
 */
export async function snapshotBillPolicyProvisions<T extends SnapshottableProvision>(
  db: Db,
  scope: FiscalScope,
  provisions: T[]
): Promise<Array<T & SnapshotFields>> {
  if (provisions.length === 0) return provisions;

  const canonicalIds = [
    ...new Set(
      provisions
        .map((p) => canonicalizeLegislationTypeId(p.legislationTypeId))
        .filter((id): id is string => Boolean(id))
    ),
  ];
  if (canonicalIds.length === 0) return provisions;
  const equivalents = [
    ...new Set(canonicalIds.flatMap((id) => getEquivalentLegislationTypeIds(id))),
  ];

  const [legislationTypes, currentPolicies] = await Promise.all([
    legislationTypesCollection(db)
      .find({ _id: { $in: equivalents } })
      .toArray(),
    statePoliciesCollection(db)
      .find({ stateId: policyStoreId(scope), legislationTypeId: { $in: equivalents } })
      .toArray(),
  ]);

  const legislationTypeMap = new Map<string, LegislationType>();
  for (const lt of legislationTypes) {
    const key = canonicalizeLegislationTypeId(lt._id);
    if (!key) continue;
    if (!legislationTypeMap.has(key) || lt._id === key) legislationTypeMap.set(key, lt);
  }

  const currentPolicyIdMap = new Map<string, string>();
  for (const policy of currentPolicies) {
    const key = canonicalizeLegislationTypeId(policy.legislationTypeId);
    if (!key) continue;
    if (!currentPolicyIdMap.has(key) || policy.legislationTypeId === key) {
      currentPolicyIdMap.set(key, policy.policyOptionId);
    }
  }

  const missing = canonicalIds.filter((id) => !currentPolicyIdMap.has(id));
  if (missing.length > 0) {
    const laws = await enactedLawsCollection(db)
      .find({
        legislationTypeId: {
          $in: [...new Set(missing.flatMap((id) => getEquivalentLegislationTypeIds(id)))],
        },
        repealedAt: { $exists: false },
        ...(scope.scope === "region"
          ? { stateId: scope.regionId }
          : { countryId: scope.countryId as string }),
      })
      .sort({ enactedAt: -1 })
      .toArray();

    const seen = new Set<string>();
    for (const law of laws) {
      const key = canonicalizeLegislationTypeId(law.legislationTypeId);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const option = legislationTypeMap.get(key)?.policyOptions?.[law.policyOptionIndex ?? -1];
      if (option?.id) currentPolicyIdMap.set(key, option.id);
    }
  }

  // Region scope only: a new-generation `both` law the region has never
  // legislated sits at level 0. Freezing that here is what lets a bill
  // proposed today render its current law forever — the read path's own
  // fallback covers the display, but a bill whose provision was never
  // snapshotted has nothing to fall back TO once the law later moves.
  if (scope.scope === "region") {
    for (const id of canonicalIds) {
      if (currentPolicyIdMap.has(id)) continue;
      const level = regionalDefaultLevel(id);
      if (level === undefined) continue;
      const option = legislationTypeMap.get(id)?.policyOptions?.[level];
      if (option?.id) currentPolicyIdMap.set(id, option.id);
    }
  }

  return provisions.map((provision) => {
    const key =
      canonicalizeLegislationTypeId(provision.legislationTypeId) ?? provision.legislationTypeId;
    const lt = legislationTypeMap.get(key);
    const proposed = resolveProvisionPolicyOption(lt, provision);
    const currentId = currentPolicyIdMap.get(key);
    const currentOption = currentId
      ? lt?.policyOptions?.find((option) => option.id === currentId)
      : undefined;

    const proposedLabel = proposed ? resolveOptionLabel(proposed.option) : undefined;
    const currentLabel = currentOption ? resolveOptionLabel(currentOption) : undefined;

    return {
      ...provision,
      ...(proposedLabel
        ? {
            policyOptionNameSnapshot: proposedLabel.name,
            ...(proposedLabel.explanation
              ? { policyOptionExplanationSnapshot: proposedLabel.explanation }
              : {}),
          }
        : {}),
      ...(currentOption ? { currentPolicyOptionIdSnapshot: currentOption.id } : {}),
      ...(currentLabel
        ? {
            currentPolicyOptionNameSnapshot: currentLabel.name,
            ...(currentLabel.explanation
              ? { currentPolicyOptionExplanationSnapshot: currentLabel.explanation }
              : {}),
          }
        : {}),
    };
  });
}
