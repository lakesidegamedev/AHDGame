import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function saParty(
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
    countryId: "SA",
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
 * Saudi Arabia's 2027 governing blocs/factions within the Royal Council &
 * Consultative Assembly (Majlis al-Shura).
 */
export const saParties: PartySeed[] = [
  saParty(1, "Royal Council Bloc", "RCB", "#15803D", 1, 3, 4_000_000),
  saParty(2, "Vision Technocrat Faction", "VTF", "#0284C7", 2, 1, 1_600_000),
  saParty(3, "Conservative Consultative Bloc", "CCB", "#78716C", 0, 4, 1_200_000),
  saParty(4, "Eastern Industrial Forum", "EIF", "#0F766E", 2, 2, 950_000),
  saParty(5, "Hejaz Mercantile Council", "HMC", "#B45309", 3, 0, 900_000),
  saParty(6, "National Defense Establishment", "NDE", "#334155", 1, 4, 850_000),
  saParty(21, "House of Saud", "SAUD", "#15803D", 2, 5, 3_000_000, ["1979-default"]),
  saParty(22, "Senior Ulema", "ULEMA", "#166534", 0, 5, 1_000_000, ["1979-default"]),
  saParty(23, "Tribal Confederations", "TRIBES", "#78716C", 1, 3, 900_000, ["1979-default"]),
  saParty(24, "Oil Technocrats", "TECH", "#0284C7", 2, 1, 800_000, ["1979-default"]),
];

export const SA_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "RCB", presets: ["2027-default"] },
  { abbr: "VTF", presets: ["2027-default"] },
  { abbr: "SAUD", presets: ["1979-default"] },
  { abbr: "ULEMA", presets: ["1979-default"] },
];

export default saParties;
