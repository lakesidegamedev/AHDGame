import type { CountryElections } from "../contract";
import {
  ensureARDeputiesElections,
  ensureARPresidentialElection,
  ensureARSenateElections,
} from "@/lib/elections/scheduling";
import { AR_MAJOR_DEFAULT_PARTIES } from "./data/arParties";

export const AR_ELECTIONS: CountryElections = {
  majorDefaultParties: AR_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "arDeputiesElections", fn: ensureARDeputiesElections },
    { name: "arSenateElections", fn: ensureARSenateElections },
    { name: "arPresidentialElection", fn: ensureARPresidentialElection },
  ],
  seats: {
    byChamber: {
      arDeputy: {
        AR_BA: 100,
        AR_COR: 18,
        AR_SFE: 28,
        AR_CUY: 21,
        AR_NOA: 39,
        AR_NEA: 26,
        AR_PAT: 25,
      },
      arSenate: {
        AR_BA: 9,
        AR_COR: 3,
        AR_SFE: 6,
        AR_CUY: 9,
        AR_NOA: 18,
        AR_NEA: 12,
        AR_PAT: 15,
      },
    },
    totals: {
      arDeputy: 257,
      arSenate: 72,
    },
  },
};
