import type { Db } from "mongodb";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { getBucketProfileForRegion } from "@/lib/demographics/bucketProfile";
import { openGermanReferendumWindow, type GermanElectorateRegion } from "./germanReferendums";

/** Called in the opening transaction, with the turn and preset read there too. */
export async function loadGermanElectorates(db: Db, nowTurn: number, preset: string) {
  const [states, demographics, turnout] = await Promise.all([
    statesCollection(db)
      .find(
        { countryId: { $in: ["DE", "DD"] } },
        { projection: { _id: 1, countryId: 1, population: 1, votingEligiblePopulation: 1 } }
      )
      .toArray(),
    stateDemographicsCollection(db)
      .find(
        { countryId: { $in: ["DE", "DD"] } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            layer1PositionOverrides: 1,
            layer1TurnoutOverrides: 1,
          },
        }
      )
      .toArray(),
    stateDemographicTurnoutCollection(db)
      .find({ countryId: { $in: ["DE", "DD"] } })
      .toArray(),
  ]);
  const demos = new Map(demographics.map((row) => [row._id, row]));
  const turnoutById = new Map(turnout.map((row) => [row._id, row]));
  const west: GermanElectorateRegion[] = [];
  const east: GermanElectorateRegion[] = [];
  for (const state of states.sort((a, b) => a._id.localeCompare(b._id))) {
    const demo = demos.get(state._id);
    const participation = turnoutById.get(state._id);
    if (
      !demo ||
      demo.countryId !== state.countryId ||
      (participation && participation.countryId !== state.countryId)
    )
      throw new Error("Missing or mismatched German regional demographics");
    const sections = getBucketProfileForRegion(
      state.countryId,
      state._id,
      preset,
      participation,
      undefined,
      demo.layer1PositionOverrides,
      demo.layer1TurnoutOverrides
    );
    if (!sections?.length) throw new Error("Missing German regional electorate");
    const region = {
      regionId: state._id,
      population: state.votingEligiblePopulation ?? state.population,
      sections,
    };
    (state.countryId === "DE" ? west : east).push(region);
  }
  return openGermanReferendumWindow({ nowTurn, west, east });
}
