import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function krParty(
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
    countryId: "KR",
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
 * South Korea's 2027 national political parties (22nd National Assembly
 * alignment: DPK majority vs PPP opposition, RKP, NRP, and crossbench).
 */
export const krParties: PartySeed[] = [
  krParty(1, "Democratic Party of Korea", "DPK", "#2563EB", -2, -1, 2_200_000),
  krParty(2, "People Power Party", "PPP", "#DC2626", 2, 2, 1_900_000),
  krParty(3, "Rebuilding Korea Party", "RKP", "#0EA5E9", -3, -2, 650_000),
  krParty(4, "New Reform Party", "NRP", "#F97316", 3, -1, 450_000),
  krParty(5, "Progressive Party", "PP", "#BE123C", -4, -3, 320_000),
  krParty(6, "Basic Income Party", "BIP", "#00897B", -3, -3, 220_000),
  krParty(7, "Social Democratic Party", "SDP", "#EA580C", -3, -2, 210_000),
  krParty(8, "Other Parties & Independents", "OTH", "#64748B", 0, 0, 300_000),
];

export const KR_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "DPK", presets: ["2027-default"] },
  { abbr: "PPP", presets: ["2027-default"] },
];

export default krParties;
