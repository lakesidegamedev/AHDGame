import type { CountryEraOverride } from "../../contract";

/** Saudi Arabia, 1979: the legislature at its size of the time. Game approximation: no national Shura sat in 1979. 60 is the size of the first modern one, appointed in 1993. */
export const SA_1979: CountryEraOverride = {
  preset: "1979-default",
  config: {
    // Reciprocal of INITIAL_RATES_1979, so stored local GDP converts at the 1979 rate.
    usdExchangeRate: 1 / 3.36083666566666,
    coalitionThreshold: 31,
    legislature: {
      name: "Majlis al-Shura",
      path: "/country/sa/legislature",
      bicameral: false,
      lowerChamber: {
        key: "majlisAlShura",
        name: "Majlis al-Shura",
        shortName: "Shura",
        seats: 60,
        description:
          "Consultative Assembly appointed by royal decree to advise the King and Council of Ministers.",
        elected: false,
      },
    },
  },
};
