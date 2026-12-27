import type { CountryElections } from "../contract";
import { IR_MAJOR_DEFAULT_PARTIES } from "./data/irParties";

export const IR_ELECTIONS: CountryElections = {
  majorDefaultParties: IR_MAJOR_DEFAULT_PARTIES,
  seats: {
    byChamber: {
      majlis: {
        IR_TEH: 80,
        IR_KHU: 38,
        IR_ISF: 62,
        IR_KHO: 56,
        IR_AZE: 54,
      },
    },
    totals: {
      majlis: 290,
    },
  },
};
