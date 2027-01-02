/** Shared mapping from reset law families to real state budget spending categories. */
import { resetLawFamilyById, type LawFamilyDefinition } from "../catalog";

export type StateBudgetCategory =
  | "education"
  | "healthcare"
  | "transportation"
  | "publicSafety"
  | "welfareAndHousing"
  | "pensionsAndBenefits"
  | "environmentAndEnergy"
  | "other";

const EDUCATION_FAMILIES: ReadonlySet<string> = new Set(["L10", "L11", "L12", "L13", "L14", "L91"]);
const HEALTHCARE_FAMILIES: ReadonlySet<string> = new Set([
  "L16",
  "L17",
  "L18",
  "L19",
  "L20",
  "L21",
  "L51",
  "L90",
]);
const TRANSPORTATION_FAMILIES: ReadonlySet<string> = new Set(["L25", "L26"]);
const PUBLIC_SAFETY_FAMILIES: ReadonlySet<string> = new Set([
  "L34",
  "L35",
  "L36",
  "L40",
  "L46",
  "L49",
  "L50",
  "L55",
  "L60",
  "L92",
]);
const WELFARE_AND_HOUSING_FAMILIES: ReadonlySet<string> = new Set([
  "L01",
  "L22",
  "L23",
  "L24",
  "L37",
  "L38",
  "L64",
  "L77",
  "L80",
]);
const PENSIONS_AND_BENEFITS_FAMILIES: ReadonlySet<string> = new Set(["L02", "L67"]);
const ENVIRONMENT_AND_ENERGY_FAMILIES: ReadonlySet<string> = new Set([
  "L28",
  "L29",
  "L30",
  "L31",
  "L32",
  "L33",
  "L63",
  "L75",
  "L76",
]);

/** Resolve the real state budget spending category for a v2 law family. */
export function regionalStateBudgetCategory(
  familyOrId: string | Pick<LawFamilyDefinition, "id" | "ownerCode" | "domain">
): StateBudgetCategory {
  const familyId = typeof familyOrId === "string" ? familyOrId : familyOrId.id;
  if (EDUCATION_FAMILIES.has(familyId)) return "education";
  if (HEALTHCARE_FAMILIES.has(familyId)) return "healthcare";
  if (TRANSPORTATION_FAMILIES.has(familyId)) return "transportation";
  if (PUBLIC_SAFETY_FAMILIES.has(familyId)) return "publicSafety";
  if (WELFARE_AND_HOUSING_FAMILIES.has(familyId)) return "welfareAndHousing";
  if (PENSIONS_AND_BENEFITS_FAMILIES.has(familyId)) return "pensionsAndBenefits";
  if (ENVIRONMENT_AND_ENERGY_FAMILIES.has(familyId)) return "environmentAndEnergy";

  const family = typeof familyOrId === "string" ? resetLawFamilyById(familyOrId) : familyOrId;
  switch (family?.ownerCode) {
    case "EDU":
      return "education";
    case "HLT":
      return "healthcare";
    case "TRN":
      return "transportation";
    case "JUS":
    case "HSC":
      return "publicSafety";
    case "HOU":
      return "welfareAndHousing";
    case "ENE":
    case "ENV":
      return "environmentAndEnergy";
    default:
      return "other";
  }
}
