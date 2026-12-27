import type { CountryElections } from "../contract";
import type { CountryElectionPhaseEntry } from "@/lib/turn/countryPhases";
import { ensureFRElections, ensureFRSenateElections } from "@/lib/elections/scheduling";
import { ensureFRPresidentialElection } from "./elections/perpetual";

/**
 * Server only: spawners reach getDb.
 * No spawn: phases run via COUNTRY_ELECTION_PHASES; adding spawn would rerun them.
 * Shared spawner files stay put to avoid affecting other countries.
 * No seats: apportionment is read from live regions.
 */
const phases: CountryElectionPhaseEntry[] = [
  { name: "frElections", fn: ensureFRElections },
  { name: "frSenateElections", fn: ensureFRSenateElections },
  { name: "frPresidentialElection", fn: ensureFRPresidentialElection },
];

export const FR_ELECTIONS: CountryElections = {
  electionPhases: phases,
};

export { ensureFRPresidentialElection };
