import type { CountryId } from "@/lib/constants/countries";

/**
 * Countries enforcing the 2027 Western sanctions investment lockout against RU
 * until bilateral sanctions are explicitly lifted.
 */
export const WESTERN_SANCTIONS_BLOC: ReadonlySet<string> = new Set([
  "US",
  "UK",
  "CA",
  "AU",
  "NZ",
  "JP",
  "KR",
  "DE",
  "FR",
  "IT",
  "ES",
  "NL",
  "BE",
  "PL",
  "SE",
  "FI",
  "DK",
  "NO",
  "IE",
  "AT",
  "CZ",
  "PT",
  "GR",
  "RO",
  "HU",
  "BG",
  "SK",
  "HR",
  "LT",
  "LV",
  "EE",
  "SI",
  "LU",
  "CY",
  "MT",
  "CH",
  "UA",
  "UKR",
]);

export type InvestmentSanctionsReason = "bilateral_embargo" | "ru_2027_sanctions_lockout";

export interface InvestmentSanctionsEmbargoFact {
  sourceCountry: string;
  targetCountry: string;
  commodity: string;
  mode: string;
  expiresTurn?: number;
}

export interface InvestmentSanctionsInput {
  originCountryId: CountryId | string;
  targetCountryId: CountryId | string;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
  /** Comprehensive embargo rows covering this country pair (active or lifted tombstones). */
  pairEmbargoes: readonly InvestmentSanctionsEmbargoFact[];
}

export type InvestmentSanctionsVerdict =
  | { blocked: false; reason: null; message: null }
  | { blocked: true; reason: InvestmentSanctionsReason; message: string };

const OPEN: InvestmentSanctionsVerdict = { blocked: false, reason: null, message: null };

export function isComprehensiveEmbargoActive(
  embargo: InvestmentSanctionsEmbargoFact,
  currentTurn: number
): boolean {
  if (embargo.commodity !== "all" || embargo.mode !== "block") return false;
  return embargo.expiresTurn === undefined || embargo.expiresTurn >= currentTurn;
}

/** True when a tombstone proves an embargo covering this pair was explicitly lifted. */
export function hasLiftedPairEmbargoTombstone(embargo: InvestmentSanctionsEmbargoFact): boolean {
  return embargo.commodity === "all" && embargo.mode === "block" && embargo.expiresTurn === -1;
}

/** Player-facing explanation when bilateral sanctions block cross-border investment. */
export function investmentSanctionsMessage(
  originCountryId: string,
  targetCountryId: string,
  reason: InvestmentSanctionsReason
): string {
  if (reason === "ru_2027_sanctions_lockout") {
    return `Active 2027 sanctions block ${originCountryId}-based corporations from opening or expanding operations in ${targetCountryId}. Sanctions must be lifted before investing there.`;
  }
  return `Active comprehensive trade sanctions between ${originCountryId} and ${targetCountryId} block new foreign investment. Sanctions must be lifted before opening or expanding operations there.`;
}

/**
 * Pure rule determining whether bilateral sanctions lock out a corporation from
 * `originCountryId` opening or expanding a plant/sector in `targetCountryId`.
 * Domestic investments (`originCountryId === targetCountryId`) are never blocked.
 */
export function evaluateInvestmentSanctions(
  input: InvestmentSanctionsInput
): InvestmentSanctionsVerdict {
  const origin = input.originCountryId.toUpperCase();
  const target = input.targetCountryId.toUpperCase();
  if (!origin || !target || origin === target) return OPEN;

  const relevant = input.pairEmbargoes.filter(
    (row) =>
      row.commodity === "all" &&
      row.mode === "block" &&
      ((row.sourceCountry === origin && row.targetCountry === target) ||
        (row.sourceCountry === target && row.targetCountry === origin))
  );

  if (relevant.some((row) => isComprehensiveEmbargoActive(row, input.currentTurn))) {
    return {
      blocked: true,
      reason: "bilateral_embargo",
      message: investmentSanctionsMessage(origin, target, "bilateral_embargo"),
    };
  }

  const is2027World =
    input.preset === "2027-default" ||
    (input.preset == null && typeof input.currentYear === "number" && input.currentYear >= 2027);
  if (is2027World && target === "RU" && WESTERN_SANCTIONS_BLOC.has(origin)) {
    // Allow investment once a covering comprehensive embargo has been explicitly lifted.
    if (relevant.some((row) => hasLiftedPairEmbargoTombstone(row))) {
      return OPEN;
    }
    return {
      blocked: true,
      reason: "ru_2027_sanctions_lockout",
      message: investmentSanctionsMessage(origin, target, "ru_2027_sanctions_lockout"),
    };
  }

  return OPEN;
}
