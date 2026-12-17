import type { Db } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry, type ResetVersionState } from "@/lib/resetVersions/rules";
import type { SupplyState } from "./rules";

/** Cabinet already applies annual limits. Only apply a voted percentage on the older program books. */
export async function annualFundingOwners(
  db: Db,
  budgets: readonly { _id: string; countryId?: string; legislativeSupply?: SupplyState }[],
  start: number | null,
  preloaded?: ResetVersionState | null
): Promise<Set<string>> {
  const owners = new Set<string>();
  if (start === null) return owners;
  const voted = new Set<string>();
  for (const budget of budgets) {
    const id = budget.countryId || (budget._id === "federal" ? "US" : budget._id);
    if (!isAnnualAppropriationCountry(id)) continue;
    if (budget.legislativeSupply?.grants.length) voted.add(id);
    else owners.add(id);
  }
  if (!voted.size) return owners;
  const state =
    preloaded !== undefined
      ? preloaded
      : await gameStateCollection(db).findOne(
          { _id: "current" },
          {
            projection: {
              preset: 1,
              resetWorldId: 1,
              resetVersionSeeds: 1,
              metricsSystemVersion: 1,
              cabinetSystemVersion: 1,
            },
          }
        );
  for (const id of voted) {
    if (
      state?.resetWorldId &&
      resetSystemVersionsForCountry(state, RESET_V2_READY, id).cabinet === "v2"
    )
      owners.add(id);
  }
  return owners;
}
