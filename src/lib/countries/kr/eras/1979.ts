import type { CountryEraOverride } from "../../contract";

/** South Korea, 1979: the legislature at its size of the time. */
export const KR_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 484,
    coalitionThreshold: 116,
    legislature: {
      name: "National Assembly",
      path: "/country/kr/legislature",
      bicameral: false,
      lowerChamber: {
        key: "nationalAssembly",
        name: "National Assembly",
        shortName: "Assembly",
        seats: 231,
        description:
          "231-member unicameral National Assembly: 154 elected in two-member districts and 77 chosen on the president's nomination under the Yushin constitution.",
        elected: true,
      },
    },
  },
};
