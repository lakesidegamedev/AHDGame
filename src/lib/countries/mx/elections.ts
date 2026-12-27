import type { CountryElections } from "../contract";
import {
  ensureMXDeputiesElections,
  ensureMXPresidentialElection,
  ensureMXSenateElections,
} from "@/lib/elections/scheduling";
import { MX_MAJOR_DEFAULT_PARTIES } from "./data/mxParties";

export const MX_ELECTIONS: CountryElections = {
  majorDefaultParties: MX_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "mxDeputiesElections", fn: ensureMXDeputiesElections },
    { name: "mxSenateElections", fn: ensureMXSenateElections },
    { name: "mxPresidentialElection", fn: ensureMXPresidentialElection },
  ],
  seats: {
    byChamber: {
      chamberOfDeputies: {
        MX_CEN: 142,
        MX_NOR: 94,
        MX_OCC: 112,
        MX_SUR: 84,
        MX_PEN: 68,
      },
      mxSenate: {
        MX_CEN: 32,
        MX_NOR: 24,
        MX_OCC: 28,
        MX_SUR: 24,
        MX_PEN: 20,
      },
    },
    totals: {
      chamberOfDeputies: 500,
      mxSenate: 128,
    },
  },
};
