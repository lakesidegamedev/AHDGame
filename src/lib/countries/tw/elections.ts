import type { CountryElections } from "../contract";
import {
  ensureTWLegislativeYuanElections,
  ensureTWPresidentialElection,
} from "@/lib/elections/scheduling";
import { TW_MAJOR_DEFAULT_PARTIES } from "./data/twParties";

export const TW_ELECTIONS: CountryElections = {
  majorDefaultParties: TW_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "twLegislativeYuanElections", fn: ensureTWLegislativeYuanElections },
    { name: "twPresidentialElection", fn: ensureTWPresidentialElection },
  ],
  seats: {
    byChamber: {
      legislativeYuan: {
        TW_NOR: 52,
        TW_CEN: 28,
        TW_SOU: 26,
        TW_EAS: 5,
        TW_OFF: 2,
      },
    },
    totals: {
      legislativeYuan: 113,
    },
  },
};
