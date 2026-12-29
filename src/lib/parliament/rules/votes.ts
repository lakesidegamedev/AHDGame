import { CA_NO_CONFIDENCE_QUORUM } from "@/lib/countries/ca/institutionsFacts";

const NO_CONFIDENCE_QUORUM_BY_COUNTRY: Readonly<Record<string, number | undefined>> = {
  CA: CA_NO_CONFIDENCE_QUORUM,
};

export function noConfidenceQuorum(countryId: string | undefined): number | null {
  return NO_CONFIDENCE_QUORUM_BY_COUNTRY[countryId?.toUpperCase() ?? ""] ?? null;
}
