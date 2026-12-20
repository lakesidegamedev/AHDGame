import { readLawsJsonFile } from "@/lib/politicalLegislation/laws/catalogFile";
import type { PoliticalLaw } from "@/lib/politicalLegislation/types";

/**
 * The US authored law book. The content is `usLawCatalog.json`; edit that
 * file, and `validateCatalog` (run by the catalog test) checks its rules.
 */
export const US_LAWS: PoliticalLaw[] = readLawsJsonFile(
  ["src", "lib", "countries", "us", "data", "usLawCatalog.json"],
  "US"
);
