import type { CountryEraOverride } from "../../contract";

/**
 * Brazil 2027 — presidential-republic continuity override.
 *
 * The 2027 world begins from the latest completed national election (2022) and
 * the fixed constitutional chamber sizes: 513 Chamber of Deputies seats and 81
 * Senate seats (three per state/federal district), across the five IBGE
 * macro-regions. The game exposes all five modeled 2027 parties as major
 * rosters. No config field changes the inherited 4-year/8-year terms.
 */
export const BR_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    executiveTitle: "President",
    headOfStateTitle: "President",
    governmentType: "presidential",
    governmentTypeLabel: "Presidential Republic",
    coalitionThreshold: 257,
    legislature: {
      name: "National Congress",
      path: "/country/br/legislature",
      bicameral: true,
      lowerChamber: {
        key: "chamber",
        name: "Chamber of Deputies",
        shortName: "Chamber",
        seats: 513,
        description:
          "513 deputies elected by open-list proportional representation from 27 multi-member constituencies. Four-year terms.",
        elected: true,
      },
      upperChamber: {
        key: "senate",
        name: "Federal Senate",
        shortName: "Senate",
        seats: 81,
        description:
          "81 senators - three per state and the federal district - serving eight-year staggered terms. Reviews legislation from the Chamber.",
        elected: true,
      },
    },
    lowerElectionSystem: {
      termYears: 4,
      seatsContested: "all",
      singleMemberConstituencies: false,
      snapElectionsAllowed: false,
    },
    upperElectionSystem: {
      termYears: 8,
      seatsContested: "partial",
      staggeredClasses: 2,
      singleMemberConstituencies: true,
      snapElectionsAllowed: false,
    },
    electionSystems: {
      lowerChamber: "pr_hareQuota",
      upperChamber: "fptp",
      headOfState: "fptp",
    },
    majorPartyIds: ["pt", "pl", "mdb", "uniao", "psd"],
    tagline:
      "South America's largest democracy - a federal presidential republic following the 2022 election.",
    descriptor:
      "A federal presidential republic where the directly elected President governs alongside a National Congress of 513 deputies and 81 senators across five macro-regions.",
  },
};
