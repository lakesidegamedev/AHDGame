import type { PartySeed } from "@/lib/seeds/reference/politicalParties";
import type { MajorDefaultParty } from "@/lib/seeds/defaultPartyTiers";

function mxParty(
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
    validForPresets: presets,
  };
}

/**
 * Mexico's 2027 party roster (continuity calibration from the 2024 federal election).
 */
export const mxParties: PartySeed[] = [
  mxParty(1, "Morena", "MORENA", "#8B1D2C", -2, -1, 4_500_000),
  mxParty(2, "PAN", "PAN", "#0055A4", 2, 2, 2_800_000, ["2027-default", "1979-default"]),
  mxParty(3, "PRI", "PRI", "#006847", 1, 1, 2_200_000, ["2027-default", "1979-default"]),
  mxParty(4, "Movimiento Ciudadano", "MC", "#F97316", 1, -2, 1_800_000),
  mxParty(5, "PVEM", "PVEM", "#16A34A", -1, 0, 1_600_000),
  mxParty(6, "PT", "PT", "#DC2626", -3, -1, 1_400_000),
  mxParty(7, "PRD Legacy Coalition", "PRD", "#EAB308", -2, -2, 650_000),
  mxParty(8, "Fuerza por Mexico", "FXM", "#DB2777", 0, -1, 500_000),
  mxParty(21, "Partido Popular Socialista", "PPS", "#DC2626", -2, 1, 450_000, ["1979-default"]),
  mxParty(22, "Partido Auténtico de la Revolución Mexicana", "PARM", "#16A34A", 0, 2, 350_000, [
    "1979-default",
  ]),
  mxParty(23, "Partido Comunista Mexicano", "PCM", "#B91C1C", -5, -2, 250_000, ["1979-default"]),
  mxParty(24, "Partido Socialista de los Trabajadores", "PST", "#EAB308", -3, -1, 200_000, [
    "1979-default",
  ]),
];

export const MX_MAJOR_DEFAULT_PARTIES: MajorDefaultParty[] = [
  { abbr: "MORENA", presets: ["2027-default"] },
  { abbr: "PAN", presets: ["2027-default", "1979-default"] },
  { abbr: "PRI", presets: ["2027-default", "1979-default"] },
];

export default mxParties;
