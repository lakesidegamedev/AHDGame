/**
 * The national government chooses a separate constitutional stance for each
 * independence bid in its country. changeFederalStance spends national office
 * AP and enforces a per-bid cooldown atomically.
 *
 * The stance is stored on the country's national office row under the
 * referendum key (a bloc id such as NE_BLOC, or the region itself) so one
 * decision covers every state that votes together.
 */
import { loadWestminsterGovernment } from "./westminsterGovernment";
import type { Db, Filter } from "mongodb";
import type { DevolutionPolicy, GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  DEVOLUTION_POLICY_CHANGE_AP_COST,
  resolveWestminsterPolicy,
  westminsterStanceChangeError,
} from "./rules";
import { statesCollection } from "@/lib/db/repositories/states";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { entryRegionIds, sovereigntyRegionIn } from "@/lib/referendum/rules/sovereigntyRegions";

export interface ChangeFederalStanceInput {
  countryId: CountryId;
  /** The independence bid: a region id or the bloc id that stands for it. */
  stateId: string;
  policy: DevolutionPolicy;
}

export async function changeFederalStance(db: Db, input: ChangeFederalStanceInput) {
  const stateId = input.stateId.toUpperCase();
  const entry = sovereigntyRegionIn(input.countryId, stateId);
  // A member of a bloc has no separate bid: its stance is the bloc's.
  if (!entry || entry.regionId !== stateId) {
    return { status: 404, body: { error: "This region has no national sovereignty stance." } };
  }
  const members = entryRegionIds(entry);
  const collection = governorOfficeStateCollection(db);
  const key = { countryId: input.countryId, stateId: getNationalStateId(input.countryId) };
  const [office, currentTurn, government, present] = await Promise.all([
    collection.findOne(key),
    getCurrentTurn(db),
    // Only the UK resolves a Westminster ministry to inherit its first changes.
    input.countryId === "UK" ? loadWestminsterGovernment(db) : Promise.resolve(null),
    countPresentRegions(db, input.countryId, members),
  ]);
  if (present !== members.length)
    return { status: 404, body: { error: "The region is no longer part of this country." } };
  if (!office) return { status: 409, body: { error: "National office state is missing." } };
  const stance = office.westminsterStances?.[stateId];
  const error = westminsterStanceChangeError({
    currentPolicy: resolveWestminsterPolicy(stance?.policy),
    policy: input.policy,
    changedAtTurn: stance?.changedAtTurn,
    currentTurn,
    actions: office.gubernatorialActions,
    changedUnderGovernment: stance?.changedUnderGovernment,
    government,
  });
  if (error) return { status: 400, body: { error } };
  const path = `westminsterStances.${stateId}`;
  // Compare the state we validated, and check the shared AP pool in the same write.
  // Two submissions cannot spend one balance or bypass the bid's cooldown.
  const filter: Filter<GovernorOfficeState> = {
    ...key,
    gubernatorialActions: { $gte: DEVOLUTION_POLICY_CHANGE_AP_COST },
    [`${path}.policy`]: stance?.policy ?? { $exists: false },
    [`${path}.changedAtTurn`]: stance?.changedAtTurn ?? { $exists: false },
    [`${path}.changedUnderGovernment`]: stance?.changedUnderGovernment ?? { $exists: false },
  };
  const result = await collection.updateOne(filter, {
    $set: {
      [path]: {
        policy: input.policy,
        changedAtTurn: currentTurn,
        ...(government ? { changedUnderGovernment: government.key } : {}),
      },
      updatedAt: new Date(),
    },
    $inc: { gubernatorialActions: -DEVOLUTION_POLICY_CHANGE_AP_COST },
  });
  if (result.modifiedCount !== 1)
    return {
      status: 409,
      body: { error: "Office policy or action points changed. Refresh and try again." },
    };
  return { status: 200, body: { policy: input.policy, changedAtTurn: currentTurn } };
}

/** How many of the bid's states still exist in the country (a departed region has none). */
async function countPresentRegions(
  db: Db,
  countryId: CountryId,
  members: readonly string[]
): Promise<number> {
  const states = statesCollection(db);
  if (members.length === 1) {
    const row = await states.findOne(
      { _id: members[0] as never, countryId },
      { projection: { _id: 1 } }
    );
    return row ? 1 : 0;
  }
  const rows = await states
    .find({ _id: { $in: members as never[] }, countryId }, { projection: { _id: 1 } })
    .toArray();
  return rows.length;
}
