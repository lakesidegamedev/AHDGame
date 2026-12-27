/**
 * National head-of-government office keys across all countries (rank 8 in
 * `deriveHighestOffice.ts`). Kept dependency-free so hot achievement trigger
 * paths never pull the full country config tree at module load.
 */
export const HEAD_OF_GOVERNMENT_OFFICE_KEYS: ReadonlySet<string> = new Set([
  "president",
  "primeMinister",
  "chancellor",
  "taoiseach",
  "premier",
  "generalSecretary",
  "firstSecretary",
  "supremeLeader",
  "king",
]);

export function isHeadOfGovernmentOfficeType(officeType: string | null | undefined): boolean {
  return Boolean(officeType && HEAD_OF_GOVERNMENT_OFFICE_KEYS.has(officeType));
}
