/**
 * Westminster chooses a separate constitutional stance for each devolved region.
 * changeWestminsterStance is the UK entry point over the country-agnostic
 * national stance writer and enforces a regional cooldown atomically.
 */
import type { Db } from "mongodb";
import type { DevolutionPolicy } from "@/lib/db/types/governorOfficeState";
import { changeFederalStance } from "./changeFederalStance";

export function changeWestminsterStance(
  db: Db,
  input: {
    stateId: "SCO" | "WAL" | "NIR";
    policy: DevolutionPolicy;
  }
) {
  return changeFederalStance(db, { countryId: "UK", stateId: input.stateId, policy: input.policy });
}
