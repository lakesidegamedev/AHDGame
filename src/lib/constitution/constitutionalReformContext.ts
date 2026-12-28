import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getCountryState } from "@/lib/countryState";
import { getCurrentTurn } from "@/lib/currentTurn";
import type {
  ConstitutionalReformProvision,
  ConstitutionalReformTarget,
} from "@/lib/db/types/legislation";
import { isMonarchySystem } from "./constitutionalReformRules";
import { oppositionAt } from "./rules/monarchyTransition";

/** What legislators weigh beyond ideology: the system they have, and any push to undo the last change. */
export async function constitutionalReformContext(
  db: Db,
  countryId: CountryId,
  target: ConstitutionalReformTarget
): Promise<Pick<ConstitutionalReformProvision, "fromGovernmentType" | "reversalSupport">> {
  const state = await getCountryState(db, countryId);
  const transition = state.monarchyTransition;
  const undoes =
    transition != null &&
    (transition.change === "abolished") === isMonarchySystem(target) &&
    isMonarchySystem(target) !== isMonarchySystem(state.governmentType);
  if (!undoes) return { fromGovernmentType: state.governmentType };
  const turn = await getCurrentTurn(db);
  return {
    fromGovernmentType: state.governmentType,
    reversalSupport: Math.round(oppositionAt(transition, turn) * 1000) / 1000,
  };
}
