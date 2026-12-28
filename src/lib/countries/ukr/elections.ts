import type { CountryElections } from "../contract";
import type { CountryElectionPhaseEntry } from "@/lib/turn/countryPhases";
import {
  ensureUKRElections,
  ensureUKRPresidentialElection,
  ensureUKRRadaElections,
} from "@/lib/elections/scheduling";

/**
 * SERVER ONLY: spawners reach getDb.
 * No `spawn` and nothing relocated: Ukraine is absent from SPAWN_ELECTIONS_REGISTRY;
 * these phases run via COUNTRY_ELECTION_PHASES in order. A `spawn` would run them twice
 * per turn. Spawners stay put because their files are shared across countries.
 * No `seats`: apportionment reads from live regions (no seat table exists).
 */
const phases: CountryElectionPhaseEntry[] = [
  { name: "ukrSupremeSovietElections", fn: ensureUKRElections },
  { name: "ukrRadaElections", fn: ensureUKRRadaElections },
  { name: "ukrPresidentialElection", fn: ensureUKRPresidentialElection },
];

export const UKR_ELECTIONS: CountryElections = {
  electionPhases: phases,
};
