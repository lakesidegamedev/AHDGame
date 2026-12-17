import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

export function usCandidacyKind(
  country: string,
  electionType: string
): "us_senate" | "us_presidential_primary" | null {
  if (country !== COUNTRY_CONFIGS.US.id) return null;
  if (electionType === "senate") return "us_senate";
  if (electionType === "president") return "us_presidential_primary";
  return null;
}
