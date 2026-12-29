import type { CountryEraOverride } from "../../contract";

/** Iran, 1979: the legislature at its size of the time. */
export const IR_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 70.4920309761581,
    coalitionThreshold: 136,
    legislature: {
      name: "Majlis",
      path: "/country/ir/legislature",
      bicameral: false,
      lowerChamber: {
        key: "majlis",
        name: "Islamic Consultative Assembly",
        shortName: "Majlis",
        seats: 270,
        description:
          "270-member unicameral Majlis, including seats reserved for recognized religious minorities, elected for four-year terms.",
        elected: true,
      },
    },
  },
};
