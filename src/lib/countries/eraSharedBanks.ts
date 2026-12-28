import type { CountryId } from "@/lib/constants/countriesCore";

/**
 * Era-scoped shared central bank overrides keyed by preset then country code.
 * FR and IT route through the ECB in 2027-default while keeping their pre-Euro
 * national central banks in earlier eras.
 */
export const ERA_SHARED_BANK_IDS: Readonly<Record<string, Partial<Record<CountryId, string>>>> = {
  "2027-default": {
    FR: "ECB",
    IT: "ECB",
  },
};

export function getEraSharedBankId(countryId: CountryId, preset?: string): string | undefined {
  return preset ? ERA_SHARED_BANK_IDS[preset]?.[countryId] : undefined;
}
