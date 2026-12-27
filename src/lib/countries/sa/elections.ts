import type { CountryElections } from "../contract";
import { SA_MAJOR_DEFAULT_PARTIES } from "./data/saParties";

export const SA_ELECTIONS: CountryElections = {
  majorDefaultParties: SA_MAJOR_DEFAULT_PARTIES,
  seats: {
    byChamber: {
      majlisAlShura: {
        SA_RIY: 40,
        SA_MEK: 36,
        SA_EAS: 28,
        SA_MAD: 24,
        SA_NOR: 22,
      },
    },
    totals: {
      majlisAlShura: 150,
    },
  },
};
