import { readLawsJsonFile } from "@/lib/politicalLegislation/laws/catalogFile";
import type { PoliticalLaw } from "@/lib/politicalLegislation/types";

/**
 * The DD authored law book. The content is `ddLawCatalog.json`; edit that
 * file, and `validateCatalog` (run by the catalog test) checks its rules.
 */
export const DD_LAWS: PoliticalLaw[] = readLawsJsonFile(
  ["src", "lib", "countries", "dd", "data", "ddLawCatalog.json"],
  "DD"
);
