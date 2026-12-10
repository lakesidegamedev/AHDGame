import {
  applyAnnualDepartmentAppropriation,
  type DepartmentAppropriation,
} from "@/lib/budget/rules/annualAppropriations";
import {
  activeDepartmentProgramFundingControl,
  type CurrentNationalLawProgram,
} from "@/lib/resetCabinet/rules/programRoster";
import type { ResetDepartmentAccountSnapshot } from "./liveDepartmentAccount";

export type AnnualAppropriationAccount = Pick<
  ResetDepartmentAccountSnapshot,
  "_id" | "countryId" | "departmentId" | "externallySettled" | "familyAnnualDemand"
>;

export function planAnnualDepartmentAppropriations(
  accounts: readonly AnnualAppropriationAccount[],
  currentPrograms: readonly CurrentNationalLawProgram[],
  limits: readonly DepartmentAppropriation[]
) {
  const byDepartment = new Map(
    limits.map((limit) => [limit.departmentId, limit.discretionaryLimit])
  );
  const demandByAccount = new Map<string, Record<string, number>>();
  let annualReduction = 0;
  for (const account of accounts) {
    const limit = byDepartment.get(account.departmentId);
    if (limit === undefined || account.externallySettled) continue;
    const controls = Object.fromEntries(
      Object.keys(account.familyAnnualDemand).map((familyId) => [
        familyId,
        activeDepartmentProgramFundingControl(account, familyId, currentPrograms),
      ])
    );
    const demand = applyAnnualDepartmentAppropriation(account.familyAnnualDemand, controls, limit);
    demandByAccount.set(account._id, demand);
    annualReduction += Object.entries(account.familyAnnualDemand).reduce(
      (total, [familyId, amount]) => total + amount - (demand[familyId] ?? 0),
      0
    );
  }
  return { demandByAccount, annualReduction };
}
