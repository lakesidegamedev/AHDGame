import type { CountryEraOverride } from "../../contract";

/** India, 1979: the legislature at its size of the time. */
export const IN_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 8.12579094635689,
    coalitionThreshold: 272,
    legislature: {
      name: "Parliament of India",
      path: "/country/in/legislature",
      bicameral: true,
      upperChamber: {
        key: "rajyaSabha",
        name: "Rajya Sabha",
        shortName: "Rajya Sabha",
        seats: 244,
        description:
          "244-member Council of States representing India's states and union territories.",
        elected: true,
      },
      lowerChamber: {
        key: "lokSabha",
        name: "Lok Sabha",
        shortName: "Lok Sabha",
        seats: 542,
        description:
          "542-member House of the People elected in single-member constituencies for five-year terms.",
        elected: true,
      },
    },
  },
};
