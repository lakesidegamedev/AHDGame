import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { resolveAnnualAppropriationsEnforcement } from "@/lib/appropriations/runtimeFlag";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resetDepartmentAccountsCollection } from "@/lib/db/repositories/resetDepartmentAccounts";
import { resetLawProgramsCollection } from "@/lib/db/repositories/resetLawPrograms";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import type { CurrentNationalLawProgram } from "@/lib/resetCabinet/rules/programRoster";
import {
  planAnnualDepartmentAppropriations,
  type AnnualAppropriationAccount,
} from "@/lib/resetFinance/rules/annualDepartmentAppropriations";
import { findEnactedAnnualBudget } from "./annualBudgetRecords";
import { isAnnualAppropriationCountry } from "./rules/annualAppropriations";

export async function loadNationalAppropriationReduction(
  db: Db,
  countryId: CountryId,
  fiscalYear: number
) {
  if (
    !(await resolveAnnualAppropriationsEnforcement(db)) ||
    !isAnnualAppropriationCountry(countryId)
  )
    return 0;
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        currentTurn: 1,
        processingTargetTurn: 1,
        preset: 1,
        resetWorldId: 1,
        resetVersionSeeds: 1,
        metricsSystemVersion: 1,
        cabinetSystemVersion: 1,
      },
    }
  );
  if (
    !state?.resetWorldId ||
    resetSystemVersionsForCountry(state, RESET_V2_READY, countryId).cabinet !== "v2"
  )
    return 0;
  const worldId = state.resetWorldId;
  const budget = await findEnactedAnnualBudget(
    db,
    worldId,
    countryId,
    fiscalYear,
    state.processingTargetTurn ?? state.currentTurn + 1
  );
  if (!budget?.limits.length) return 0;
  const [accounts, programs] = await Promise.all([
    resetDepartmentAccountsCollection<AnnualAppropriationAccount>(db)
      .find(
        {
          worldId,
          countryId,
          departmentId: { $in: budget.limits.map((limit) => limit.departmentId) },
          externallySettled: false,
        },
        {
          projection: {
            countryId: 1,
            departmentId: 1,
            familyAnnualDemand: 1,
            externallySettled: 1,
          },
        }
      )
      .toArray(),
    resetLawProgramsCollection<CurrentNationalLawProgram>(db)
      .find(
        { worldId, country: countryId, scope: "national" },
        {
          projection: { country: 1, scope: 1, familyId: 1, choice: 1, fundingAccountId: 1 },
        }
      )
      .toArray(),
  ]);
  return planAnnualDepartmentAppropriations(accounts, programs, budget.limits).annualReduction;
}
