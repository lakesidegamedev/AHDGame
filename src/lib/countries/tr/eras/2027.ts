import type { CountryEraOverride } from "../../contract";

/**
 * TR, 2027.
 *
 * ⚠ DIFFERENCES ONLY. Everything not named here comes from the base modules.
 *
 * The 2027 world prices Turkey in the modern lira (TRY), which replaced the
 * old lira at 1,000,000 to 1 on 1 January 2005. The national budget and
 * bonds seed in TRY (see `getSeedCurrencyCode`), so the country page names
 * the same currency. `usdExchangeRate` stays on the base config: it prices
 * the regional GDP anchors, which keep their existing game units.
 *
 * No per-era orders of battle: this era falls back to the base set rather
 * than inventing an empty one.
 */
export const TR_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    currencyCode: "TRY",
    exchangeName: "Borsa Istanbul",
    exchangeKind: "market",
    majorPartyIds: ["akp", "chp", "dem", "mhp", "iyi", "yrp"],
    centralBank: {
      name: "Central Bank of the Republic of Turkey",
      abbreviation: "TCMB",
      chairTitle: "Governor of the Central Bank of Turkey",
      defaultPrimeRate: 30,
      heroImage: "https://flagcdn.com/w640/tr.png",
    },
    executiveTitle: "President",
    headOfStateTitle: "President",
    governmentType: "presidential",
    governmentTypeLabel: "Presidential Republic",
    coalitionThreshold: 301,
    legislature: {
      name: "Grand National Assembly",
      path: "/country/tr/legislature",
      bicameral: false,
      lowerChamber: {
        key: "milletMeclisi",
        name: "Grand National Assembly",
        shortName: "TBMM",
        seats: 600,
        description:
          "600 deputies elected by proportional representation across multi-member districts to five-year terms (2018 constitutional reform).",
        elected: true,
      },
    },
    lowerElectionSystem: {
      termYears: 5,
      seatsContested: "all",
      singleMemberConstituencies: false,
      snapElectionsAllowed: true,
    },
    upperElectionSystem: undefined,
    electionSystems: {
      lowerChamber: "pr_dhondt",
      headOfGovernment: "fptp",
      headOfState: "fptp",
    },
    officeTypes: [
      {
        key: "president",
        label: "President",
        labelPlural: "Presidents",
        isExecutive: true,
        isHeadOfState: true,
        isSubNational: false,
        termYears: 5,
        actionBonus: 4,
        partyStrengthWeight: 1,
      },
      {
        key: "deputy",
        label: "Deputy",
        labelPlural: "Deputies",
        chamberKey: "milletMeclisi",
        isExecutive: false,
        isSubNational: false,
        termYears: 5,
        actionBonus: 1,
        partyStrengthWeight: 0.9,
      },
      {
        key: "centralBankChair",
        label: "Governor of the Central Bank of Turkey",
        labelPlural: "Governors of the Central Bank of Turkey",
        isExecutive: false,
        isSubNational: false,
        termYears: 5,
        actionBonus: 3,
        partyStrengthWeight: 0,
      },
    ],
    majorPartyIds: ["AKP", "CHP", "MHP", "İYİ", "DEM", "YRP"],
    tagline:
      "A Eurasian G20 republic balancing a large industrial base, persistent inflation, and regional security commitments.",
    executiveLabel: "Presidential Complex",
    descriptor:
      "A presidential republic anchored by a directly elected President and the unicameral 600-seat Grand National Assembly (TBMM), following the 2023 general election roster.",
  },
};
