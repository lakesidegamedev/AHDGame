import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function krParty(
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
    validForPresets: presets,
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
  krParty(8, "Other Parties & Independents", "OTH", "#64748B", 0, 0, 300_000, [
    "2027-default",
    "1979-default",
  ]),
  krParty(21, "Democratic Republican Party", "DRP", "#DC2626", 3, 2, 1_200_000, ["1979-default"]),
  krParty(22, "New Democratic Party", "NDP", "#2563EB", -2, -1, 800_000, ["1979-default"]),
  krParty(23, "Democratic Unification Party", "DUP", "#7C3AED", 0, 1, 300_000, ["1979-default"]),
];

export const KR_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "DPK", presets: ["2027-default"] },
  { abbr: "PPP", presets: ["2027-default"] },
  { abbr: "DRP", presets: ["1979-default"] },
  { abbr: "NDP", presets: ["1979-default"] },
];

export default krParties;
