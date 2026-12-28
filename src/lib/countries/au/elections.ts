import type { CountryElections } from "../contract";
import { ensureAUHouseElections, ensureAUSenateElections } from "@/lib/elections/scheduling";
import { AU_MAJOR_DEFAULT_PARTIES } from "./data/auParties";

export const AU_ELECTIONS: CountryElections = {
  majorDefaultParties: AU_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "auHouseElections", fn: ensureAUHouseElections },
    { name: "auSenateElections", fn: ensureAUSenateElections },
  ],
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
      auSenate: {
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
      auSenate: 76,
    },
  },
};
