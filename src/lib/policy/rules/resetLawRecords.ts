/**
 * Reset-era program laws as statute-book rows. Plain data in, plain data out:
 * the loader in `resetLawPolicyRecords.ts` owns the database reads.
 */
import { v2VotePosition } from "@/lib/resetLegislation/rules/politicalPositions";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import { standingLawLeverNote } from "@/lib/resetLegislation/rules/lawLevers";
import type { PolicyProvenance } from "../policyRecordPayload";
import type { PolicyRecordResponse } from "../types";

export const RESET_LAW_RECORD_PREFIX = "resetLaw:";

/** The statute-book title (policy domain) each reset law family files under. */
const FAMILY_POLICY_DOMAIN: Record<string, string> = {
  L01: "social",
  L02: "social",
  L03: "economic",
  L04: "economic",
  L05: "economic",
  L06: "economic",
  L07: "trade",
  L08: "economic",
  L09: "economic",
  L10: "education",
  L11: "education",
  L12: "education",
  L13: "education",
  L14: "education",
  L15: "technology",
  L16: "healthcare",
  L17: "healthcare",
  L18: "healthcare",
  L19: "healthcare",
  L20: "healthcare",
  L21: "healthcare",
  L22: "infrastructure",
  L23: "social",
  L24: "social",
  L25: "infrastructure",
  L26: "infrastructure",
  L27: "infrastructure",
  L28: "infrastructure",
  L29: "infrastructure",
  L30: "environment",
  L31: "environment",
  L32: "environment",
  L33: "environment",
  L34: "publicSafety",
  L35: "law_justice",
  L36: "law_justice",
  L37: "agriculture",
  L38: "social",
  L39: "immigration",
  L40: "social",
  L41: "social",
  L42: "economic",
  L43: "governance",
  L44: "governance",
  L45: "governance",
  L46: "law_justice",
  L47: "mediaInformation",
  L48: "defense",
  L49: "immigration",
  L50: "publicSafety",
  L51: "healthcare",
  L52: "immigration",
  L53: "defense",
  L54: "foreign_policy",
  L55: "publicSafety",
  L56: "trade",
  L57: "social",
  L58: "economic",
  L59: "infrastructure",
  L60: "law_justice",
  L61: "economic",
  L62: "technology",
  L63: "environment",
  L64: "infrastructure",
  L65: "economic",
  L66: "economic",
  L67: "social",
  L68: "economic",
  L69: "economic",
  L70: "economic",
  L71: "economic",
  L72: "economic",
  L73: "trade",
  L74: "economic",
  L75: "environment",
  L76: "environment",
  L77: "agriculture",
  L78: "trade",
  L79: "economic",
  L80: "social",
  L81: "economic",
  L82: "economic",
  L83: "governance",
  L84: "governance",
  L85: "governance",
  L86: "mediaInformation",
  L87: "defense",
  L88: "defense",
  L89: "foreign_policy",
  L90: "healthcare",
  L91: "education",
  L92: "law_justice",
};

export function resetLawPolicyDomain(familyId: string): string {
  return FAMILY_POLICY_DOMAIN[familyId] ?? "governance";
}

export interface ResetLawProgramRow {
  familyId: string;
  /** Law family name, e.g. "Care affordability and prices". */
  familyTitle: string;
  choice: string;
  titleSnapshot: string;
  descriptionSnapshot: string;
  effectiveTurn: number;
  enactedByBillId: string;
  /** Title and signing date of the enacting bill, when the bill row is found. */
  billTitle: string | null;
  enactedAt: Date | null;
  enactedYear: number | null;
  /** Legacy statute ids this program replaced; those rows must leave the book. */
  supersededSourceIds?: readonly string[];
  scope?: "national" | "regional";
}

export function recordIdForResetLaw(familyId: string): string {
  return `${RESET_LAW_RECORD_PREFIX}${familyId}`;
}

export function buildResetLawRecord(row: ResetLawProgramRow): PolicyRecordResponse {
  const choice = resetLawFamilyById(row.familyId)?.levels.find(
    (level) => level.position === row.choice
  )?.position;
  const position = choice ? v2VotePosition({ familyId: row.familyId, choice }) : null;
  const leverNote =
    row.scope !== "regional" ? standingLawLeverNote(row.familyId, row.choice) : null;
  return {
    recordType: "policy",
    legislationTypeId: recordIdForResetLaw(row.familyId),
    name: row.familyTitle,
    policyDomain: resetLawPolicyDomain(row.familyId),
    economic: position?.economic ?? 0,
    social: position?.social ?? 0,
    nationalOnly: false,
    policyOptionName: row.titleSnapshot,
    hasEconomic: position?.economic !== undefined,
    hasSocial: position?.social !== undefined,
    metricEffects: [],
    detailText: `In force from turn ${row.effectiveTurn}`,
    ...(leverNote ? { leverNote } : {}),
    enactedByKind: "bill",
    enactedByBillId: row.enactedByBillId,
  };
}

/** Provenance keyed like the statute book looks it up, so the row shows when and by which bill. */
export function buildResetLawProvenance(
  rows: readonly ResetLawProgramRow[]
): Record<string, PolicyProvenance> {
  const out: Record<string, PolicyProvenance> = {};
  for (const row of rows) {
    if (!row.enactedAt || row.enactedYear == null) continue;
    out[recordIdForResetLaw(row.familyId)] = {
      title: row.billTitle ?? row.titleSnapshot,
      enactedAt: row.enactedAt.toISOString(),
      enactedYear: row.enactedYear,
      annualCost: null,
    };
  }
  return out;
}

/**
 * Drop standing statutes that an enacted reset law replaced. The legacy row keeps
 * its old stored level, so leaving it listed shows two contradictory laws on the
 * same subject.
 */
export function dropSupersededLegacyRecords<T extends { legislationTypeId: string }>(
  records: readonly T[],
  rows: readonly Pick<ResetLawProgramRow, "supersededSourceIds">[]
): T[] {
  const superseded = new Set(rows.flatMap((row) => row.supersededSourceIds ?? []));
  if (superseded.size === 0) return [...records];
  return records.filter((record) => !superseded.has(record.legislationTypeId));
}
