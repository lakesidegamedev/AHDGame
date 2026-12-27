import type { CountryElections } from "../contract";
import {
  ensureKRNationalAssemblyElections,
  ensureKRPresidentialElection,
} from "@/lib/elections/scheduling";
import { KR_MAJOR_DEFAULT_PARTIES } from "./data/krParties";

export const KR_ELECTIONS: CountryElections = {
  majorDefaultParties: KR_MAJOR_DEFAULT_PARTIES,
  electionPhases: [
    { name: "krNationalAssemblyElections", fn: ensureKRNationalAssemblyElections },
    { name: "krPresidentialElection", fn: ensureKRPresidentialElection },
  ],
  seats: {
    byChamber: {
      nationalAssembly: {
        KR_SEO: 74,
        KR_GYE: 78,
        KR_BUS: 72,
        KR_JEO: 34,
        KR_CHU: 32,
        KR_GAN: 10,
      },
    },
    totals: {
      nationalAssembly: 300,
    },
  },
};
