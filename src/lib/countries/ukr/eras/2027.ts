import type { CountryEraOverride } from "../../contract";

/**
 * Independent Ukraine 2027 preset (wartime continuity calibration).
 *
 * Semi-presidential republic governed by the President and Prime Minister
 * alongside the unicameral 450-seat Verkhovna Rada, using the hryvnia (UAH)
 * at 41.5 UAH/USD. Cold-War `1953-default` and `1979-default` keep the base
 * Ukrainian SSR (`SUR`, Supreme Soviet, KPU) completely untouched.
 */
export const UKR_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    flagEmoji: "🇺🇦",
    executiveRealmPhrase: "Ukraine",
    regionLabel: "Region",
    regionLabelPlural: "Regions",
    subNationalChamber: undefined,
    hasLeaderConfidenceModel: false,
    confidenceVoteMechanism: false,
    executiveTitle: "President",
    headOfStateTitle: "President",
    governmentType: "presidential",
    governmentTypeLabel: "Semi-Presidential Republic",
    coalitionThreshold: 226,
    legislature: {
      name: "Verkhovna Rada",
      path: "/country/ua/legislature",
      bicameral: false,
      lowerChamber: {
        key: "verkhovnaRada",
        name: "Verkhovna Rada",
        shortName: "Rada",
        seats: 450,
        description:
          "The unicameral 450-seat parliament of Ukraine, operating under wartime continuity.",
        elected: true,
      },
    },
    lowerElectionSystem: {
      termYears: 5,
      seatsContested: "all",
      singleMemberConstituencies: false,
      snapElectionsAllowed: false,
    },
    electionSystems: {
      lowerChamber: "pr_dhondt",
      headOfGovernment: "parliamentary",
      headOfState: "fptp",
    },
    headOfStateSelection: undefined,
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
        key: "primeMinister",
        label: "Prime Minister",
        labelPlural: "Prime Ministers",
        isExecutive: true,
        isSubNational: false,
        actionBonus: 3,
        partyStrengthWeight: 1,
      },
      {
        key: "radaDeputy",
        label: "People's Deputy",
        labelPlural: "People's Deputies",
        chamberKey: "verkhovnaRada",
        isExecutive: false,
        isSubNational: false,
        termYears: 5,
        actionBonus: 1,
        partyStrengthWeight: 0.9,
      },
      {
        key: "centralBankChair",
        label: "Governor of the National Bank of Ukraine",
        labelPlural: "Governors of the National Bank of Ukraine",
        isExecutive: false,
        isSubNational: false,
        termYears: 7,
        actionBonus: 3,
        partyStrengthWeight: 0,
      },
    ],
    rulingPartyId: undefined,
    majorPartyIds: ["sn", "es", "bat", "holos", "pzzh"],
    centralBank: {
      name: "National Bank of Ukraine",
      abbreviation: "NBU",
      chairTitle: "Governor of the National Bank of Ukraine",
      defaultPrimeRate: 13.5,
      heroImage: "https://flagcdn.com/w640/ua.png",
    },
    currencyCode: "UAH",
    usdExchangeRate: 1 / 41.5,
    exchangeName: "Ukrainian Stock Exchange",
    exchangeKind: "market",
    centralGovernmentLabel: "Cabinet of Ministers",
    executiveLabel: "Office of the President",
    heroImage: "https://flagcdn.com/w640/ua.png",
    tagline: "An independent European republic defending its sovereignty on the eastern front.",
    descriptor:
      "A semi-presidential republic governed by the President and Cabinet of Ministers alongside the unicameral 450-seat Verkhovna Rada.",
  },
};
