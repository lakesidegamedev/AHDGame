import type { CountryElections } from "../contract";
import { ensureIRMajlisElections, ensureIRPresidentialElection } from "@/lib/elections/scheduling";
import { IR_MAJOR_DEFAULT_PARTIES } from "./data/irParties";

export const IR_ELECTIONS: CountryElections = {
  majorDefaultParties: IR_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "irMajlisElections", fn: ensureIRMajlisElections },
    { name: "irPresidentialElection", fn: ensureIRPresidentialElection },
  ],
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
