import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function irParty(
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
    validForPresets: presets,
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
  irParty(5, "Stability Front", "STB", "#312E81", -1, 5, 1_100_000),
  irParty(6, "Executives of Construction", "ECP", "#0284C7", 2, -1, 800_000),
  irParty(7, "Islamic Coalition Party", "ICP", "#166534", 2, 4, 700_000),
  irParty(8, "Unity & Justice Bloc", "UJB", "#7C2D12", -2, 3, 600_000),
  irParty(21, "Islamic Republican Party", "IRP", "#166534", 0, 5, 1_200_000, ["1979-default"]),
  irParty(22, "Freedom Movement of Iran", "FMI", "#0D9488", -1, 2, 450_000, ["1979-default"]),
  irParty(23, "National Front", "NF", "#1E3A8A", -1, 0, 400_000, ["1979-default"]),
  irParty(24, "Tudeh Party", "TUDEH", "#B91C1C", -5, -2, 350_000, ["1979-default"]),
];

export const IR_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "PRN", presets: ["2027-default"] },
  { abbr: "REF", presets: ["2027-default"] },
  { abbr: "IRP", presets: ["1979-default"] },
  { abbr: "NF", presets: ["1979-default"] },
];

export default irParties;
