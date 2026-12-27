import type { CountryElections } from "../contract";
import { ZA_MAJOR_DEFAULT_PARTIES } from "./data/zaParties";

export const ZA_ELECTIONS: CountryElections = {
  majorDefaultParties: ZA_MAJOR_DEFAULT_PARTIES,
  seats: {
    byChamber: {
      nationalAssembly: {
        ZA_GAU: 104,
        ZA_WCP: 48,
        ZA_KZN: 80,
        ZA_ECP: 57,
        ZA_NOR: 111,
      },
    },
    totals: {
      nationalAssembly: 400,
    },
  },
};
