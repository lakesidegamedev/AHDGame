import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function irParty(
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
    countryId: "IR",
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
 * Iran's 2027 political factions in the Islamic Consultative Assembly (Majlis):
 * Principlist majority, Reformist opposition (holding the Presidency),
 * Moderate & Development bloc, and independents/minorities.
 */
export const irParties: PartySeed[] = [
  irParty(1, "Principlist Coalition", "PRN", "#1E3A8A", 0, 4, 1_800_000),
  irParty(2, "Reformist Front", "REF", "#0D9488", -1, -1, 1_200_000),
  irParty(3, "Moderate & Development Bloc", "MOD", "#D97706", 1, 1, 900_000),
  irParty(4, "Independents & Minorities", "IND", "#64748B", 0, 1, 400_000),
];

export const IR_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "PRN", presets: ["2027-default"] },
  { abbr: "REF", presets: ["2027-default"] },
];

export default irParties;
