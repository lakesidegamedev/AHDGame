import type { CountryEraOverride } from "../../contract";

/** Taiwan, 1979: the legislature at its size of the time. The count is the seats filled at the 1980 supplementary election. */
export const TW_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 36,
    coalitionThreshold: 49,
    legislature: {
      name: "Legislative Yuan",
      path: "/country/tw/legislature",
      bicameral: false,
      lowerChamber: {
        key: "legislativeYuan",
        name: "Legislative Yuan",
        shortName: "Yuan",
        seats: 97,
        description:
          "97 seats of the Legislative Yuan open to election. Members elected on the mainland in 1948 keep the rest and do not stand again.",
        elected: true,
      },
    },
  },
};
