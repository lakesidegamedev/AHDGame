import type { CountryEraOverride } from "../../contract";

/** Australia, 1979: the legislature at its size of the time. */
export const AU_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 0.894640915666666,
    coalitionThreshold: 63,
    legislature: {
      name: "Parliament of Australia",
      path: "/country/au/legislature",
      bicameral: true,
      upperChamber: {
        key: "auSenate",
        name: "Senate",
        shortName: "Senate",
        seats: 64,
        description:
          "64-member Senate with ten senators for each state and two for each mainland territory.",
        elected: true,
      },
      lowerChamber: {
        key: "houseOfRepresentatives",
        name: "House of Representatives",
        shortName: "House",
        seats: 125,
        description:
          "125-member House of Representatives elected in single-member divisions for three-year terms.",
        elected: true,
      },
    },
  },
};
