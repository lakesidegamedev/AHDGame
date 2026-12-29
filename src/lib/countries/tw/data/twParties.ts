import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function twParty(
  seedOrder: number,
  name: string,
  abbreviation: string,
  color: string,
  economicPosition: number,
  socialPosition: number,
  treasury: number,
  presets: PartySeed["validForPresets"] = ["2027-default"]
): PartySeed {
  return {
    seedOrder,
    countryId: "TW",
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
    validForPresets: presets,
  };
}

/**
 * Taiwan's 2027 national political parties (11th Legislative Yuan balance:
 * DPP presidency vs KMT plurality, TPP pivot bloc, and independents).
 */
export const twParties: PartySeed[] = [
  twParty(1, "Democratic Progressive Party", "DPP", "#16A34A", -1, -2, 1_800_000),
  twParty(2, "Kuomintang", "KMT", "#2563EB", 2, 2, 1_750_000, ["2027-default", "1979-default"]),
  twParty(3, "Taiwan People's Party", "TPP", "#06B6D4", 1, -1, 650_000),
  twParty(4, "New Power Party", "NPP", "#FACC15", -3, -3, 280_000),
  twParty(5, "Taiwan Statebuilding Party", "TSP", "#991B1B", -2, -2, 210_000),
  twParty(6, "People First Party", "PFP", "#F97316", 1, 2, 220_000),
  twParty(7, "Independents", "IND", "#64748B", 0, 0, 250_000, ["2027-default", "1979-default"]),
];

export const TW_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "DPP", presets: ["2027-default"] },
  { abbr: "KMT", presets: ["2027-default", "1979-default"] },
];

export default twParties;
