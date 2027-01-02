import type { CountryGameState } from "@/lib/db/types/gameState";
import type { CountryElections } from "../contract";
import type { CountryElectionPhaseEntry } from "@/lib/turn/countryPhases";
import { getDb } from "@/lib/mongodb";
import { getCurrentTurnAndCtx } from "@/lib/elections/scheduling/engine";
import {
  easternBlocElectionsLive,
  ensureEasternBlocAssemblyElections,
  ensureRegionalDelegateElections,
  seatsFromRegionField,
} from "@/lib/elections/scheduling/shared";
import { ensureROPresidentialElection } from "@/lib/elections/scheduling/countries/rp2027ExpandedSpecs";
import { roElectionSeatsForPreset } from "./rules/parliament1992";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";

/** Romania's bicameral parliament in 1991 and 2027; Cold War assembly otherwise. */
export async function ensureROElections(now: Date, inFlightTurn?: number): Promise<void> {
  const db = await getDb();
  const { ctx } = await getCurrentTurnAndCtx(db);
  if (ctx.preset === "1991-default") {
    const country = await countryGameStatesCollection(db).findOne(
      { _id: "RO" },
      { projection: { roElectoralLaw1992SinceTurn: 1, roParliament1992SinceTurn: 1 } }
    );
    const authorized =
      country?.roElectoralLaw1992SinceTurn != null || country?.roParliament1992SinceTurn != null;
    for (const [electionType, field, label, chamber] of [
      ["chamberOfDeputies", "houseDistricts", "Assembly of Deputies", "deputies"],
      ["senat", "stateSenateSeats", "Senate", "senate"],
    ] as const) {
      await ensureRegionalDelegateElections(
        {
          countryId: "RO",
          electionType,
          seatsForRegions: (regions, preset, cycleContext) =>
            roElectionSeatsForPreset(
              seatsFromRegionField(regions, field),
              chamber,
              preset,
              cycleContext.preIterationActive === true,
              authorized
            ),
          preserveLiveSeatCounts: true,
          openPrimaryImmediately: true,
          statusGated: true,
          electionsLiveGate: easternBlocElectionsLive,
          label,
        },
        now,
        inFlightTurn
      );
    }
    return;
  }
  if (ctx.preset === "2027-default") {
    for (const [electionType, field, label] of [
      ["chamberOfDeputies", "houseDistricts", "Chamber of Deputies"],
      ["senat", "stateSenateSeats", "Senate"],
    ] as const) {
      await ensureRegionalDelegateElections(
        {
          countryId: "RO",
          electionType,
          seatsForRegions: (regions) => seatsFromRegionField(regions, field),
          openPrimaryImmediately: true,
          statusGated: true,
          electionsLiveGate: easternBlocElectionsLive,
          label,
        },
        now,
        inFlightTurn
      );
    }
    return;
  }
  await ensureEasternBlocAssemblyElections(
    "RO",
    "grandNationalAssembly",
    "Grand National Assembly",
    now,
    inFlightTurn
  );
}

/**
 * Romania's elections. SERVER ONLY: spawners reach getDb.
 * No spawn: RO has no SPAWN_ELECTIONS_REGISTRY row, so these phases run via
 * COUNTRY_ELECTION_PHASES; adding spawn would double-run them each turn.
 * No seats: apportionment reads from live regions, not a seat table.
 * Empty byChamber would mean a chamber with no seats, not seats elsewhere.
 */
const phases: CountryElectionPhaseEntry[] = [
  { name: "roGrandNationalAssemblyElections", fn: ensureROElections },
  { name: "roPresidentialElection", fn: ensureROPresidentialElection },
];

export const RO_ELECTIONS: CountryElections = {
  electionPhases: phases,
};
