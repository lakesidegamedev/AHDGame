import type { CountryElections } from "../contract";
import { AU_MAJOR_DEFAULT_PARTIES } from "./data/auParties";

export const AU_ELECTIONS: CountryElections = {
  majorDefaultParties: AU_MAJOR_DEFAULT_PARTIES,
  seats: {
    byChamber: {
      houseOfRepresentatives: {
        AU_NSW: 47,
        AU_VIC: 39,
        AU_QLD: 30,
        AU_WA: 15,
        AU_SA: 10,
        AU_TAS: 5,
        AU_ACT: 3,
        AU_NT: 2,
      },
      senate: {
        AU_NSW: 12,
        AU_VIC: 12,
        AU_QLD: 12,
        AU_WA: 12,
        AU_SA: 12,
        AU_TAS: 12,
        AU_ACT: 2,
        AU_NT: 2,
      },
    },
    totals: {
      houseOfRepresentatives: 151,
      senate: 76,
    },
  },
};
