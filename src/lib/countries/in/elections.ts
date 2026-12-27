import type { CountryElections } from "../contract";
import { ensureINLokSabhaElections, ensureINRajyaSabhaElections } from "@/lib/elections/scheduling";
import { IN_MAJOR_DEFAULT_PARTIES } from "./data/inParties";

export const IN_ELECTIONS: CountryElections = {
  majorDefaultParties: IN_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "inLokSabhaElections", fn: ensureINLokSabhaElections },
    { name: "inRajyaSabhaElections", fn: ensureINRajyaSabhaElections },
  ],
  seats: {
    byChamber: {
      lokSabha: {
        IN_NOR: 151,
        IN_WES: 76,
        IN_SOU: 129,
        IN_EAS: 122,
        IN_CEN: 40,
        IN_NE: 25,
      },
      rajyaSabha: {
        IN_NOR: 68,
        IN_WES: 34,
        IN_SOU: 58,
        IN_EAS: 53,
        IN_CEN: 18,
        IN_NE: 14,
      },
    },
    totals: {
      lokSabha: 543,
      rajyaSabha: 245,
    },
  },
};
