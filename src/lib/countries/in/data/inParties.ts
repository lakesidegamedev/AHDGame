import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function inParty(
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
    countryId: "IN",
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
 * India's 2027 national political parties (post-2024 Lok Sabha alignment:
 * BJP-led NDA governing coalition vs INC-led INDIA opposition and regional parties).
 */
export const inParties: PartySeed[] = [
  inParty(1, "Bharatiya Janata Party", "BJP", "#F97316", 2, 3, 2_500_000),
  inParty(2, "Indian National Congress", "INC", "#2563EB", -2, -1, 1_800_000, [
    "2027-default",
    "1979-default",
  ]),
  inParty(3, "Samajwadi Party", "SP", "#DC2626", -3, 0, 900_000),
  inParty(4, "All India Trinamool Congress", "AITC", "#10B981", -2, -1, 850_000),
  inParty(5, "Dravida Munnetra Kazhagam", "DMK", "#B91C1C", -3, -2, 800_000, [
    "2027-default",
    "1979-default",
  ]),
  inParty(6, "Telugu Desam Party", "TDP", "#EAB308", 2, 0, 700_000),
  inParty(7, "Janata Dal (United)", "JDU", "#15803D", -1, 1, 600_000),
  inParty(8, "Aam Aadmi Party", "AAP", "#0066B3", -2, -1, 620_000),
  inParty(9, "Communist Party of India (Marxist)", "CPIM", "#991B1B", -5, -2, 480_000, [
    "2027-default",
    "1979-default",
  ]),
  inParty(10, "Other Parties & Independents", "OTH", "#64748B", 0, 0, 400_000),
  inParty(21, "Janata Party", "JNP", "#EAB308", 0, 1, 1_200_000, ["1979-default"]),
  inParty(22, "Communist Party of India", "CPI", "#B91C1C", -3, 0, 650_000, ["1979-default"]),
  inParty(23, "All India Anna Dravida Munnetra Kazhagam", "AIADMK", "#16A34A", 1, 1, 550_000, [
    "1979-default",
  ]),
];

export const IN_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "BJP", presets: ["2027-default"] },
  { abbr: "INC", presets: ["2027-default", "1979-default"] },
  { abbr: "JNP", presets: ["1979-default"] },
];

export default inParties;
