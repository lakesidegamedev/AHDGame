import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function zaParty(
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
    countryId: "ZA",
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
 * South Africa's 2027 party roster (continuity calibration from the 2024 GNU).
 */
export const zaParties: PartySeed[] = [
  zaParty(1, "African National Congress", "ANC", "#166534", -2, 0, 3_500_000),
  zaParty(2, "Democratic Alliance", "DA", "#005BA6", 2, -1, 2_800_000),
  zaParty(3, "MK Party", "MK", "#16A34A", -3, 2, 1_800_000),
  zaParty(4, "Economic Freedom Fighters", "EFF", "#B91C1C", -4, 0, 1_600_000),
  zaParty(5, "Inkatha Freedom Party", "IFP", "#DC2626", 0, 3, 1_100_000),
  zaParty(6, "Patriotic Alliance", "PA", "#2563EB", 1, 2, 900_000),
  zaParty(7, "Freedom Front Plus", "FFP", "#EA580C", 3, 3, 750_000),
  zaParty(8, "ActionSA", "ASA", "#65A30D", 2, 0, 700_000),
  zaParty(9, "United Democratic Movement", "UDM", "#CA8A04", -1, 1, 450_000),
];

export const ZA_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "ANC", presets: ["2027-default"] },
  { abbr: "DA", presets: ["2027-default"] },
];

export default zaParties;
