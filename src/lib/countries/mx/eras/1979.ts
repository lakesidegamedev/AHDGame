import type { CountryEraOverride } from "../../contract";

/** Mexico, 1979: the legislature at its size of the time. */
export const MX_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 22.8,
    coalitionThreshold: 201,
    legislature: {
      name: "Congress of the Union",
      path: "/country/mx/legislature",
      bicameral: true,
      upperChamber: {
        key: "mxSenate",
        name: "Senate of the Republic",
        shortName: "Senate",
        seats: 64,
        description:
          "64-member Senate with two senators for each state and the Federal District, elected for six-year terms.",
        elected: true,
      },
      lowerChamber: {
        key: "chamberOfDeputies",
        name: "Chamber of Deputies",
        shortName: "Deputies",
        seats: 400,
        description:
          "400-member Chamber of Deputies combining 300 single-member districts and 100 proportional seats for three-year terms.",
        elected: true,
      },
    },
  },
};
