/**
 * Enactment readback (spec §6): joins statePolicies (policyOptionIndex 0–4) to
 * the typed catalog. Consumed by the estimated-cost UI, the dashboard's
 * Relevant Legislation panel, and later the dynamics engine.
 */

import type { Db } from "mongodb";
import { getCatalog, getLaw } from "./catalog";
import type { LawCountryId } from "./types";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";

/**
 * National enacted levels for every program law of a country: lawId → 0–4.
 * Laws without a statePolicies record fall back to their authored baseline.
 */
export async function getEnactedLevels(db: Db, countryId: string): Promise<Map<string, number>> {
  return (await getEnactedLevelsByCountry(db, [countryId])).get(countryId)!;
}

export async function getEnactedLevelsByCountry(
  db: Db,
  countryIds: readonly string[]
): Promise<Map<string, Map<string, number>>> {
  const lawsByCountry = new Map(
    countryIds.map((id) => [id, getCatalog(id).filter((law) => law.kind !== "tax")])
  );
  const lawIds = [
    ...new Set([...lawsByCountry.values()].flatMap((laws) => laws.map((law) => law.id))),
  ];
  const records = lawIds.length
    ? await statePoliciesCollection(db)
        .find(
          { scope: "national", legislationTypeId: { $in: lawIds } },
          { projection: { legislationTypeId: 1, policyOptionIndex: 1 } }
        )
        .toArray()
    : [];
  const recorded = new Map(records.map((r) => [r.legislationTypeId, r.policyOptionIndex]));
  return new Map(
    [...lawsByCountry].map(([countryId, laws]) => [countryId, enactedLevels(laws, recorded)])
  );
}

function enactedLevels(
  laws: ReturnType<typeof getCatalog>,
  recorded: ReadonlyMap<string, number>
): Map<string, number> {
  const levels = new Map<string, number>();
  for (const law of laws) {
    // Regional-only laws never have a national baseline — missing national
    // rows must stay at 0 so they cannot leak into the national law target.
    if (law.allowedScope === "regional") {
      const index = recorded.get(law.id);
      levels.set(law.id, typeof index === "number" ? Math.max(0, Math.min(4, index)) : 0);
      continue;
    }
    const index = recorded.get(law.id);
    levels.set(
      law.id,
      typeof index === "number" ? Math.max(0, Math.min(4, index)) : (law.baselineLevel ?? 0)
    );
  }
  return levels;
}

/** One law's enacted level; regionId reads the region-scoped record instead. */
export async function getEnactedLevel(
  db: Db,
  countryId: LawCountryId,
  lawId: string,
  regionId?: string
): Promise<number> {
  const law = getLaw(lawId);
  if (!law || law.kind === "tax") return 0;
  const record = await statePoliciesCollection(db).findOne(
    regionId
      ? { scope: "state", stateId: regionId, legislationTypeId: lawId }
      : { scope: "national", legislationTypeId: lawId },
    { projection: { policyOptionIndex: 1 } }
  );
  if (typeof record?.policyOptionIndex === "number") {
    return Math.max(0, Math.min(4, record.policyOptionIndex));
  }
  // Regional-only laws have no national baseline; region reads without a
  // record stay at 0 until seeded or enacted through play.
  if (law.allowedScope === "regional" || regionId) return 0;
  return law.baselineLevel ?? 0;
}
