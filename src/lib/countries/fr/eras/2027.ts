import type { CountryEraOverride } from "../../contract";

/**
 * France 2027 — Fifth Republic continuity override.
 *
 * The National Assembly is the modern 577-seat chamber (post-1986 boundaries;
 * 577 seats in the 2024 election) and the Senate has 348 seats. The 2027 seed
 * is a continuity calibration from the latest completed national election, not
 * a forecast. `usdExchangeRate` anchors one euro: EUR 0.92 per USD; the base
 * FRF rate is the ~1979 legacy row and must be rescaled for the EUR-denominated
 * 2027 budget and regions. `majorPartyIds` list the five modeled 2027 rosters.
 */
export const FR_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    executiveTitle: "President",
    headOfStateTitle: "President",
    governmentType: "presidential",
    governmentTypeLabel: "Semi-Presidential Republic",
    coalitionThreshold: 289,
    legislature: {
      name: "Parliament",
      path: "/country/fr/legislature",
      bicameral: true,
      lowerChamber: {
        key: "assembleeNationale",
        name: "National Assembly",
        shortName: "Assemblée",
        seats: 577,
        description:
          "577 deputies elected from single-member constituencies by two-round majority vote for five-year terms.",
        elected: true,
      },
      upperChamber: {
        key: "senat",
        name: "Senate",
        shortName: "Sénat",
        seats: 348,
        description:
          "348 senators elected indirectly by an electoral college of local officials for nine-year terms.",
        elected: true,
      },
    },
    lowerElectionSystem: {
      termYears: 5,
      seatsContested: "all",
      singleMemberConstituencies: true,
      snapElectionsAllowed: true,
    },
    upperElectionSystem: {
      termYears: 9,
      seatsContested: "all",
      singleMemberConstituencies: false,
      snapElectionsAllowed: false,
    },
    electionSystems: {
      lowerChamber: "twoRound",
      upperChamber: "pr_hareQuota",
      headOfGovernment: "parliamentary",
      headOfState: "fptp",
    },
    majorPartyIds: ["rn", "re", "lfi", "ps", "lr", "eelv", "pcf"],
    currencyCode: "EUR",
    usdExchangeRate: 1 / 0.92,
    exchangeName: "Euronext Paris",
    exchangeKind: "market",
    centralBank: {
      name: "European Central Bank",
      abbreviation: "ECB",
      chairTitle: "President of the ECB",
      defaultPrimeRate: 2.75,
      sharedBankId: "ECB",
      heroImage: "/api/images/hero/ecb",
    },
    centralGovernmentLabel: "State Budget",
    executiveLabel: "Élysée Palace",
    tagline: "The Fifth Republic - a semi-presidential power following the 2024 election.",
    descriptor:
      "A semi-presidential republic: a directly-elected President leads alongside a Prime Minister answerable to the 577-seat National Assembly, with a 348-seat indirectly-elected Senate.",
  },
};
