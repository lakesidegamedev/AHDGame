import type { CountryEraOverride } from "../../contract";

/**
 * IT, 2027. Generated; regenerate with gen-country-eras.ts IT --force.
 * Differences only; everything not named here comes from base modules.
 * No per-era orders of battle: falls back to the base set.
 *
 * `usdExchangeRate` anchors one unit of the seeded currency. Base is
 * per-lira; 2027 seeds in EUR, so it is scaled by the cross rate:
 * 0.0012 x 833 / 0.92. Unset, anchor normalization and seeded EUR budget
 * disagree ~900x.
 */
export const IT_2027: CountryEraOverride = {
  preset: "2027-default",
  config: {
    currencyCode: "EUR",
    usdExchangeRate: 1.0869565217391304,
    exchangeName: "Borsa Italiana",
    exchangeKind: "market",
    majorPartyIds: ["fdi", "pd", "m5s", "lega", "fi", "avs"],
    centralBank: {
      name: "European Central Bank",
      abbreviation: "ECB",
      chairTitle: "President of the ECB",
      defaultPrimeRate: 2.75,
      sharedBankId: "ECB",
      heroImage: "/api/images/hero/ecb",
    },
    coalitionThreshold: 201,
    legislature: {
      name: "Parliament",
      path: "/country/it/legislature",
      bicameral: true,
      upperChamber: {
        key: "senato",
        name: "Senate of the Republic",
        shortName: "Senato",
        seats: 200,
        description:
          "200 elected senators (plus senators-for-life), elected on a regional basis for five-year terms following the 2020 constitutional reform.",
        elected: true,
      },
      lowerChamber: {
        key: "cameraDeputati",
        name: "Chamber of Deputies",
        shortName: "Camera",
        seats: 400,
        description:
          "400 deputies elected under a mixed-member system for five-year terms following the 2020 constitutional reform.",
        elected: true,
      },
    },
    electionSystems: {
      lowerChamber: "ams",
      upperChamber: "ams",
      headOfGovernment: "parliamentary",
      headOfState: "ceremonial",
    },
    tagline:
      "A G7 Eurozone manufacturing power balancing coalition stability, aging demographics, and high sovereign debt.",
    descriptor:
      "A parliamentary republic where a Prime Minister governs at the confidence of a 400-seat Chamber and a 200-seat Senate following the 2020 constitutional reform.",
  },
};
