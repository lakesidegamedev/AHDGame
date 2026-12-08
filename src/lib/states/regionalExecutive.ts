/**
 * Country-aware regional-executive lookup.
 *
 * Resolves the current "executive modifier" presence for a state / region.
 * Used by `getStateOverview()` to populate the optional regional-executive
 * chip on the State Overview tab.
 *
 * Coverage (UK + JP devolved executives):
 *   - US: elected `governor` per state → `"Governor"`
 *   - DE: elected `ministerPresident` per Land → `"Ministerpräsident"`
 *   - UK: elected `governor` per devolved region, label varies by region
 *       - SCO / WAL / NIR → `"First Minister"`
 *       - LON → `"Mayor of London"`
 *       - English regions other than LON → `null` (no devolved executive)
 *   - JP: elected `governor` per region → `"Governor"`
 *   - CA: elected `governor` per province or territory → `"Premier"`
 *   - QC: elected `governor` per region → `"Prefect"`
 *   - AB: elected `governor` per region → `"Commissioner"`
 *   - RTX: elected `governor` per region → `"Commissioner"`
 *   - NEN: elected `governor` per region → `"Commissioner"`
 *   - RCA: elected `governor` per region → `"Commissioner"`
 *   - CN: elected `governor` per macro-region → `"Governor"`
 *   - IE: elected `governor` per region, label varies by region (recycled
 *     `governor` officeType for the Cathaoirleach):
 *       - DUB → `"Lord Mayor of Dublin"`
 *       - COR → `"Lord Mayor of Cork"`
 *       - LIM → `"Mayor of Limerick"`
 *       - GAL → `"Mayor of Galway"`
 *       - all other IE regions → `"Cathaoirleach"`
 *   - any other country: `null`
 *
 * See the devolved-executives design for the design that
 * recycles the cross-country `governor` OfficeType for UK FMs / Mayor of
 * London and JP regional governors — same mechanical shape, different
 * display labels.
 */

import type { Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { CountryId } from "@/lib/constants/countries";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { regionalExecutiveSignForTenure } from "./regionalExecutiveConstants";
import { CA_REGIONAL_EXECUTIVE } from "@/lib/countries/ca/regionalExecutive";
import { QC_REGIONAL_EXECUTIVE } from "@/lib/countries/qc/regionalExecutive";
import { AB_REGIONAL_EXECUTIVE } from "@/lib/countries/ab/regionalExecutive";
import { RTX_REGIONAL_EXECUTIVE } from "@/lib/countries/rtx/regionalExecutive";
import { NEN_REGIONAL_EXECUTIVE } from "@/lib/countries/nen/regionalExecutive";
import { RCA_REGIONAL_EXECUTIVE } from "@/lib/countries/rca/regionalExecutive";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/** Magnitude band of the regional-executive modifier (low / medium / high). */
export type RegionalExecutiveSign = 1 | 2 | 3;

export interface RegionalExecutive {
  /** Party id of the seated executive. */
  partyId: string;
  /** Magnitude band derived from incumbent tenure (see regionalExecutiveConstants). */
  sign: RegionalExecutiveSign;
  /** Display label for the chip — `"Governor"`, `"First Minister"`, etc. */
  label: string;
}

/** Countries where every region has the same executive office. */
const UNIFORM_EXECUTIVE_OFFICES: Readonly<
  Partial<Record<CountryId, { officeType: string; label: string }>>
> = {
  US: { officeType: "governor", label: "Governor" },
  DE: { officeType: "ministerPresident", label: "Ministerpräsident" },
  JP: { officeType: "governor", label: "Governor" },
  CN: { officeType: "governor", label: "Governor" },
  CA: CA_REGIONAL_EXECUTIVE,
  QC: QC_REGIONAL_EXECUTIVE,
  AB: AB_REGIONAL_EXECUTIVE,
  RTX: RTX_REGIONAL_EXECUTIVE,
  NEN: NEN_REGIONAL_EXECUTIVE,
  RCA: RCA_REGIONAL_EXECUTIVE,
};

/** UK regions whose devolved executive is a "First Minister". */
const UK_FIRST_MINISTER_REGIONS = new Set(["SCO", "WAL", "NIR"]);

/**
 * Resolve the `(officeType, label)` pair for the regional-executive lookup
 * given `(countryId, stateId)`. Returns null when no comparable office
 * exists for that region (e.g. English non-London UK regions).
 */
export function resolveExecutiveOffice(
  countryId: CountryId,
  stateId: string
): { officeType: string; label: string } | null {
  const uniform = UNIFORM_EXECUTIVE_OFFICES[countryId];
  if (uniform) return { officeType: uniform.officeType, label: uniform.label };
  const upper = stateId.toUpperCase();
  switch (countryId) {
    case "UK":
      if (upper === "LON") return { officeType: "governor", label: "Mayor of London" };
      if (UK_FIRST_MINISTER_REGIONS.has(upper)) {
        return { officeType: "governor", label: "First Minister" };
      }
      // English non-London regions: no devolved executive.
      return null;
    case "IE":
      if (upper === "DUB") return { officeType: "governor", label: "Lord Mayor of Dublin" };
      if (upper === "COR") return { officeType: "governor", label: "Lord Mayor of Cork" };
      if (upper === "LIM") return { officeType: "governor", label: "Mayor of Limerick" };
      if (upper === "GAL") return { officeType: "governor", label: "Mayor of Galway" };
      // All other IE regions: Cathaoirleach.
      return { officeType: "governor", label: "Cathaoirleach" };
    default:
      return null;
  }
}

/**
 * Resolve the regional executive for `(countryId, stateId)`.
 *
 * Returns the seated executive's `{ partyId, sign, label }` when one
 * exists, or `null` when:
 *   - the region has no comparable executive office (English non-London
 *     UK regions, or any unsupported country)
 *   - the office is vacant (no `electedOfficials` row)
 *   - the seated official has no `party` value (data integrity edge case)
 */
export async function getRegionalExecutive(
  db: Db,
  countryId: CountryId,
  stateId: string,
  now: Date = new Date(),
  turnLengthMinutes?: number
): Promise<RegionalExecutive | null> {
  const config = resolveExecutiveOffice(countryId, stateId);
  if (!config) return null;

  // Sort by electedAt desc so we deterministically pick the most recent
  // record when (rare) data-integrity issues leave multiple matches.
  // Match `getRegionOfficials`'s pattern: ElectedOfficial.state is stored
  // upper-cased; uppercase the input defensively in case a caller passes
  // a lowercase region id.
  const official = await electedOfficialsCollection(db).findOne(
    {
      countryId,
      state: stateId.toUpperCase(),
      officeType: config.officeType,
    },
    { sort: { electedAt: -1 } }
  );

  if (!official?.party) return null;

  // Magnitude band from tenure. Turn length is config-tunable, so convert the
  // elapsed wall-clock since election into turns. Missing `electedAt` (legacy
  // rows) → treat as freshly elected (Light).
  const minutesPerTurn = turnLengthMinutes ?? (await loadTurnLengthMinutes(db));
  const tenureTurns = official.electedAt
    ? Math.floor(
        (now.getTime() - new Date(official.electedAt).getTime()) / (minutesPerTurn * 60_000)
      )
    : 0;

  return {
    partyId: official.party,
    sign: regionalExecutiveSignForTenure(tenureTurns),
    label: config.label,
  };
}

/**
 * Pure variant of {@link getRegionalExecutive} that takes an already-fetched
 * ElectedOfficial instead of querying for it. Lets batch callers (e.g. the
 * per-turn regDriftDecay phase) load every region's executive official in one
 * query and compute the executive in memory, instead of one findOne per
 * region. Returns the same shape/semantics as getRegionalExecutive.
 */
export function regionalExecutiveFromOfficial(
  countryId: CountryId,
  stateId: string,
  official: Pick<ElectedOfficial, "party" | "electedAt"> | null | undefined,
  now: Date,
  minutesPerTurn: number
): RegionalExecutive | null {
  const config = resolveExecutiveOffice(countryId, stateId);
  if (!config) return null;
  if (!official?.party) return null;
  const tenureTurns = official.electedAt
    ? Math.floor(
        (now.getTime() - new Date(official.electedAt).getTime()) / (minutesPerTurn * 60_000)
      )
    : 0;
  return {
    partyId: official.party,
    sign: regionalExecutiveSignForTenure(tenureTurns),
    label: config.label,
  };
}
