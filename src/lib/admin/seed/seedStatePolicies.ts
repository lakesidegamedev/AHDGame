import { alignSeedIncomeTaxTierRecords } from "@/lib/budget/incomeTaxSeedPolicies";
import type { AnyBulkWriteOperation, Db, Document } from "mongodb";
import { logWarning } from "@/lib/utils/errorLog";
import type { StatePolicyRecord } from "@/lib/db/types/legislation";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import {
  isRpBackgroundCountry,
  isRpRegionId,
  RP_MACRO_REGIONS,
  RP_PRESET_ID,
  rpRegionIdForSource,
  type RegionMode,
} from "@/lib/world/rp/rpModeManifest";
import type { BasePolicyRecord } from "@/lib/seeds/reference/basePolicies";

function resolvePolicyCountryId(
  record: BasePolicyRecord,
  legislationCountryMap: ReadonlyMap<string, string>,
  explicitMemberCountryMap: ReadonlyMap<string, string>
): string | null {
  const fromLeg = legislationCountryMap.get(record.legislationTypeId);
  if (fromLeg) return fromLeg;
  const stateId = record.stateId;
  if (!stateId) return null;
  if (isRpRegionId(stateId)) return stateId.slice(0, stateId.indexOf("_"));
  return explicitMemberCountryMap.get(stateId) ?? null;
}

function remapBasePoliciesForRp(
  records: readonly BasePolicyRecord[],
  preset: string,
  legislationTypes: readonly { _id: string; countryScope?: string }[]
): BasePolicyRecord[] {
  const legislationCountryMap = new Map<string, string>();
  for (const lt of legislationTypes) {
    legislationCountryMap.set(lt._id, (lt.countryScope ?? "us").toUpperCase());
  }
  const explicitMemberCountryMap = new Map<string, string>();
  const memberCounts = new Map<string, number>();
  for (const [countryId, defs] of Object.entries(RP_MACRO_REGIONS)) {
    for (const def of defs) {
      if (def.members === "*") continue;
      for (const member of def.members) {
        memberCounts.set(member, (memberCounts.get(member) ?? 0) + 1);
        explicitMemberCountryMap.set(member, countryId);
      }
    }
  }
  for (const [member, count] of memberCounts) {
    if (count > 1) explicitMemberCountryMap.delete(member);
  }

  const outByKey = new Map<
    string,
    { record: BasePolicyRecord; econSum: number; socialSum: number; count: number }
  >();
  for (const record of records) {
    const countryId = resolvePolicyCountryId(
      record,
      legislationCountryMap,
      explicitMemberCountryMap
    );
    if (countryId && isRpBackgroundCountry(preset, countryId, "rp")) continue;

    if (record.scope === "state") {
      if (!record.stateId || !countryId) continue;
      const targetStateId = rpRegionIdForSource(countryId, record.stateId);
      if (!targetStateId) continue;
      const key = `state:${targetStateId}:${record.legislationTypeId}`;
      const prev = outByKey.get(key);
      if (prev) {
        const count = prev.count + 1;
        const econSum = prev.econSum + record.economic;
        const socialSum = prev.socialSum + record.social;
        outByKey.set(key, {
          record: {
            ...record,
            stateId: targetStateId,
            economic: Math.round((econSum / count) * 100) / 100,
            social: Math.round((socialSum / count) * 100) / 100,
          },
          econSum,
          socialSum,
          count,
        });
      } else {
        outByKey.set(key, {
          record: { ...record, stateId: targetStateId },
          econSum: record.economic,
          socialSum: record.social,
          count: 1,
        });
      }
      continue;
    }

    const key = `national:${record.stateId}:${record.legislationTypeId}`;
    outByKey.set(key, {
      record,
      econSum: record.economic,
      socialSum: record.social,
      count: 1,
    });
  }

  return Array.from(outByKey.values(), (entry) => entry.record);
}

export async function seedStatePolicies(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  preset: string,
  regionMode: RegionMode = "full"
) {
  if (reset)
    await statePoliciesCollection<Document>(db)
      .drop()
      .catch((error) => {
        logWarning("Collection drop failed (may not exist)", {
          component: "AdminSeedRoute",
          action: "drop collection",
          metadata: { error: String(error) },
        });
      });

  const DEPRECATED_TYPE_IDS = ["immigration", "medicare"];

  const cleanupResult = await statePoliciesCollection<Document>(db).deleteMany({
    legislationTypeId: { $in: DEPRECATED_TYPE_IDS },
  });
  if (cleanupResult.deletedCount > 0) {
    log(`Removed ${cleanupResult.deletedCount} policies for deprecated legislation types`);
  }

  const { getBasePolicies } = await import("@/lib/seeds/reference/basePolicies");
  const { legislationTypes } = await import("@/lib/seeds/reference/legislationTypes");

  const alignedPolicies = await alignSeedIncomeTaxTierRecords(db, await getBasePolicies(preset));
  const basePolicies =
    regionMode === "rp" && preset === RP_PRESET_ID
      ? remapBasePoliciesForRp(alignedPolicies, preset, legislationTypes)
      : alignedPolicies;

  // Build list of valid policy keys for cleanup
  const validPolicyKeys = new Set<string>();
  const ops: AnyBulkWriteOperation<StatePolicyRecord>[] = [];

  for (const r of basePolicies) {
    const filter =
      r.scope === "national"
        ? {
            scope: "national" as const,
            stateId: r.stateId,
            legislationTypeId: r.legislationTypeId,
          }
        : {
            scope: "state" as const,
            stateId: r.stateId,
            legislationTypeId: r.legislationTypeId,
          };
    const setDoc = {
      scope: r.scope,
      ...(r.stateId != null && { stateId: r.stateId }),
      legislationTypeId: r.legislationTypeId,
      economic: r.economic,
      social: r.social,
      ...(r.policyOptionId != null && { policyOptionId: r.policyOptionId }),
      ...(r.policyOptionIndex != null && { policyOptionIndex: r.policyOptionIndex }),
      effectDirection: r.effectDirection,
      updatedAt: r.updatedAt,
    };
    ops.push({ updateOne: { filter, update: { $set: setDoc }, upsert: true } });

    // Track valid policy key
    const key =
      r.scope === "national"
        ? `national:${r.stateId}:${r.legislationTypeId}`
        : `state:${r.stateId}:${r.legislationTypeId}`;
    validPolicyKeys.add(key);
  }

  // Before the cleanup below, and ordered: `basePolicies` can revisit a
  // (scope, stateId, legislationTypeId) key, so loop order decides the winner.
  if (ops.length > 0) {
    await statePoliciesCollection<StatePolicyRecord>(db).bulkWrite(ops, { ordered: true });
  }

  // The cleanup is country-blind, so the new-generation id set must be in the
  // valid set or every baseline record would be deleted as stale.
  const { getAllNewGenerationLawIds } = await import("@/lib/politicalLegislation/catalog");
  const validLegTypeIds = [...legislationTypes.map((lt) => lt._id), ...getAllNewGenerationLawIds()];

  // Remove state policies that reference non-existent legislation types
  const deleteResult = await statePoliciesCollection<Document>(db).deleteMany({
    legislationTypeId: { $nin: validLegTypeIds },
  });
  const staleRemoved = deleteResult.deletedCount || 0;

  log(
    `Seeded ${basePolicies.length} state policy records (preset: ${preset})${staleRemoved > 0 ? `, removed ${staleRemoved} stale entries` : ""}`
  );
}
