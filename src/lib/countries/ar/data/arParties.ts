import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function arParty(
  seedOrder: number,
  name: string,
  abbreviation: string,
  color: string,
  economicPosition: number,
  socialPosition: number,
  treasury: number
): PartySeed {
  return {
    seedOrder,
    countryId: "AR",
    name,
    abbreviation,
    color,
    economicPosition,
    socialPosition,
    memberCount: 0,
    isDefault: true,
    treasury,
    nationalTaxRate: 0,
    politicalStrength: 0,
    chairId: null,
    viceChairId: null,
    treasurerId: null,
    committeeIds: [],
    createdBy: null,
    validForPresets: ["2027-default"],
  };
}

/**
 * Argentina's 2027 party roster (continuity calibration from the 2023-2025 cycles).
 */
export const arParties: PartySeed[] = [
  arParty(1, "La Libertad Avanza", "LLA", "#7C3AED", 4, 2, 3_200_000),
  arParty(2, "Union por la Patria", "UxP", "#0284C7", -3, -1, 3_400_000),
  arParty(3, "Propuesta Republicana", "PRO", "#EAB308", 2, 1, 2_200_000),
  arParty(4, "Union Civica Radical", "UCR", "#DC2626", 0, -1, 1_900_000),
];

export const AR_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "LLA", presets: ["2027-default"] },
  { abbr: "UxP", presets: ["2027-default"] },
];

export default arParties;
