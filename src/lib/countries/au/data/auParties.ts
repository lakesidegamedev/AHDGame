import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function auParty(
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
    countryId: "AU",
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
 * Australia's 2027 federal political parties (ALP government vs Liberal-National
 * Coalition, Australian Greens, and crossbench/independents).
 */
export const auParties: PartySeed[] = [
  auParty(1, "Australian Labor Party", "ALP", "#DC2626", -1, -2, 1_400_000, [
    "2027-default",
    "1979-default",
  ]),
  auParty(2, "Liberal-National Coalition", "LNP", "#1D4ED8", 3, 2, 1_300_000),
  auParty(3, "Australian Greens", "GRN", "#16A34A", -3, -4, 650_000),
  auParty(4, "Pauline Hanson's One Nation", "PHON", "#EA580C", 3, 4, 340_000),
  auParty(5, "Katter's Australian Party", "KAP", "#7C1D2E", -1, 3, 260_000),
  auParty(6, "Centre Alliance", "CA", "#0F766E", 0, -1, 220_000),
  auParty(7, "Jacqui Lambie Network", "JLN", "#1E3A5F", -1, 1, 210_000),
  auParty(8, "Crossbench & Independents", "IND", "#0EA5E9", 0, -1, 450_000, [
    "2027-default",
    "1979-default",
  ]),
  auParty(21, "Liberal Party of Australia", "LP", "#1D4ED8", 3, 2, 1_100_000, ["1979-default"]),
  auParty(22, "National Country Party", "NCP", "#15803D", 2, 2, 450_000, ["1979-default"]),
  auParty(23, "Australian Democrats", "AD", "#F59E0B", 0, -1, 150_000, ["1979-default"]),
];

export const AU_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "ALP", presets: ["2027-default", "1979-default"] },
  { abbr: "LNP", presets: ["2027-default"] },
  { abbr: "LP", presets: ["1979-default"] },
];

export default auParties;
