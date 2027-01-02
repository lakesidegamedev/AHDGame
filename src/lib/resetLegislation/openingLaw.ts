/** Descriptive 1991 current-law references, never enactment authority. */
import { readOpeningLawReferencesJson } from "./openingLawReferencesFile";
import type { ResetCountry } from "./fundingOwner";
import { fitReviewedOpeningClaims1991 } from "@/lib/resetFinance/rules/openingSourceClaims1991";
import { buildIeOpeningLawReferences1991 } from "@/lib/countries/ie/resetLegislation/openingIeReferences1991";
import { RESET_V2_OPENING_COUNTRIES } from "@/lib/resetVersions/rules";

export interface OpeningLawReference {
  key: string;
  country: ResetCountry;
  scope: "national" | "regional";
  familyId: string;
  status: string;
  currentLaw: string;
  legalNote: string;
  sourceComponents: readonly {
    sourceId: string;
    selectedOption: string;
    optionIndex: number;
    historicalDisposition: string;
    fiscalOwner: string;
    fiscalRole: string;
    annualBooked: number;
    treatment: string;
    replacementRestriction?: "protected-transfer";
  }[];
}

const reviewedReferences = [
  ...readOpeningLawReferencesJson<OpeningLawReference>(),
  ...buildIeOpeningLawReferences1991(),
];

const sourceAllocations = Object.fromEntries(
  RESET_V2_OPENING_COUNTRIES.map((country) => [
    country,
    fitReviewedOpeningClaims1991(country, reviewedReferences).sourceAllocations,
  ])
) as Record<(typeof RESET_V2_OPENING_COUNTRIES)[number], Record<string, number>>;

// Keep the original reviewed cost weights in the JSON crosswalk. Every
// consumer uses this same funded national amount, including later enactment
// and legal-lineage copies. Regional service pools retain their own books.
export const openingLawReferences: readonly OpeningLawReference[] = reviewedReferences.map(
  (reference) => {
    if (reference.scope !== "national") return reference;
    return {
      ...reference,
      sourceComponents: reference.sourceComponents.map((component) => {
        if (component.annualBooked === 0) return { ...component };
        const allocations = sourceAllocations[reference.country as keyof typeof sourceAllocations];
        const annualBooked = allocations?.[component.sourceId];
        if (annualBooked === undefined && component.annualBooked > 0) {
          throw new Error(
            `Unowned 1991 opening fiscal source ${reference.key}:${component.sourceId}`
          );
        }
        return { ...component, annualBooked: annualBooked ?? component.annualBooked };
      }),
    };
  }
);

const UNIVERSAL_AND_STATE_TAX_REFERENCES: Readonly<
  Record<string, { currentLaw: string; legalNote: string }>
> = {
  T10: {
    currentLaw: "National excise duties on fuel, alcohol, tobacco, and excisable goods",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T11: {
    currentLaw: "Production-method-weighted carbon emissions levy",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T12: {
    currentLaw: "Resource extraction and energy windfall profits surcharge",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T13: {
    currentLaw: "Digital services and platform turnover tax",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T14: {
    currentLaw: "Financial transaction tax and stamp duty",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T15: {
    currentLaw: "Systemic bank and financial sector balance-sheet levy",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T16: {
    currentLaw: "National estate and inheritance transfer tax",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T17: {
    currentLaw: "Annual net wealth tax on top-tier household net worth",
    legalNote: "Standalone universal tax instrument governed directly by national budget taxRates.",
  },
  T18: {
    currentLaw: "State excise and motor fuel tax",
    legalNote: "Regional tax instrument governed directly by state budget taxRates.",
  },
  T19: {
    currentLaw: "State natural resource severance tax",
    legalNote: "Regional tax instrument governed directly by state budget taxRates.",
  },
  T20: {
    currentLaw: "State estate and inheritance tax",
    legalNote: "Regional tax instrument governed directly by state budget taxRates.",
  },
};

export function openingLawReference(
  country: ResetCountry,
  scope: "national" | "regional",
  familyId: string
): OpeningLawReference | undefined {
  if (/^T01_capital_(low|middle|high)$/.test(familyId))
    return {
      key: country + ":" + scope + ":" + familyId,
      country,
      scope,
      familyId,
      status: "game-mechanic",
      currentLaw: "Tiered Capital Gains Tax on long-term direct share income",
      legalNote:
        "Initialized from the income-tax tier in this world. Actual player receipts are collected separately from historical macro tax projections.",
      sourceComponents: [],
    };
  const taxRef = UNIVERSAL_AND_STATE_TAX_REFERENCES[familyId];
  if (taxRef) {
    return {
      key: country + ":" + scope + ":" + familyId,
      country,
      scope,
      familyId,
      status: "game-mechanic",
      currentLaw: taxRef.currentLaw,
      legalNote: taxRef.legalNote,
      sourceComponents: [],
    };
  }
  if (/^T01_(low|middle|high)$/.test(familyId)) familyId = "T01";
  return openingLawReferences.find(
    (reference) =>
      reference.country === country && reference.scope === scope && reference.familyId === familyId
  );
}
