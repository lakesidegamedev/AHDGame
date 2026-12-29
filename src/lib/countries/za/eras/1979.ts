import type { CountryEraOverride } from "../../contract";

/** South Africa, 1979: the legislature at its size of the time. */
export const ZA_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 0.842022601934943,
    coalitionThreshold: 83,
    legislature: {
      name: "Parliament of South Africa",
      path: "/country/za/legislature",
      bicameral: false,
      upperChamber: {
        key: "ncop",
        name: "Senate",
        shortName: "Senate",
        seats: 51,
        description:
          "Upper chamber representing the four provinces and South West Africa, chosen by electoral colleges and by nomination. Abolished at the end of 1980.",
        elected: false,
      },
      lowerChamber: {
        key: "nationalAssembly",
        name: "House of Assembly",
        shortName: "Assembly",
        seats: 165,
        description:
          "165-member House of Assembly elected in single-member constituencies by white voters only.",
        elected: true,
      },
    },
  },
};
