import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function mxParty(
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
    countryId: "MX",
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
 * Mexico's 2027 party roster (continuity calibration from the 2024 federal election).
 */
export const mxParties: PartySeed[] = [
  mxParty(1, "Morena", "MORENA", "#8B1D2C", -2, -1, 4_500_000),
  mxParty(2, "PAN", "PAN", "#0055A4", 2, 2, 2_800_000),
  mxParty(3, "PRI", "PRI", "#006847", 1, 1, 2_200_000),
  mxParty(4, "Movimiento Ciudadano", "MC", "#F97316", 1, -2, 1_800_000),
  mxParty(5, "PVEM", "PVEM", "#16A34A", -1, 0, 1_600_000),
  mxParty(6, "PT", "PT", "#DC2626", -3, -1, 1_400_000),
  mxParty(7, "PRD Legacy Coalition", "PRD", "#EAB308", -2, -2, 650_000),
  mxParty(8, "Fuerza por Mexico", "FXM", "#DB2777", 0, -1, 500_000),
];

export const MX_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "MORENA", presets: ["2027-default"] },
  { abbr: "PAN", presets: ["2027-default"] },
];

export default mxParties;
