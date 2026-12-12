import {
  activeDepartmentProgramFamilyIds,
  activeDepartmentProgramFundingControl,
} from "@/lib/resetCabinet/rules/programRoster";
import type {
  ResetDepartmentAccountSnapshot,
  ResetDepartmentContinuitySnapshot,
} from "@/lib/resetFinance/rules/liveDepartmentAccount";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import type { ResetLawProgramDocument } from "@/lib/resetLegislation/program";
import { externalSupplyProgram } from "./programFunding";
import { nationalStatementBook, type StatementSpending } from "./statementBooks";
import { statementLabel, type StatementBook, type StatementInputLine } from "./statement";

export function departmentStatementBook(
  spending: StatementSpending | undefined,
  accounts: readonly ResetDepartmentAccountSnapshot[],
  reserve: ResetDepartmentContinuitySnapshot | undefined,
  laws: readonly ResetLawProgramDocument[]
): StatementBook {
  const reference = nationalStatementBook(spending && { ...spending, supplyPrograms: [] });
  const bookedReference = {
    total: reference.baselineTotal,
    lines: reference.lines.map((line) => ({ title: line.title, annual: line.baselineAnnual! })),
  };
  const lines: StatementInputLine[] = [];
  let complete = !!reserve && !!accounts.length && spending?.debtInterest !== undefined;

  for (const account of accounts) {
    const families = activeDepartmentProgramFamilyIds(account, laws);
    const category = statementLabel(account.departmentId);
    let assigned = 0;
    for (const id of families) {
      const annual = account.familyAnnualDemand[id];
      const external = account.externallySettled || externalSupplyProgram(id);
      const control = activeDepartmentProgramFundingControl(account, id, laws);
      const fixed = external || control !== "adjustable";
      const unpriced = annual === undefined || control === "no_separate_allocation";
      const law = laws.find((law) => law.country === account.countryId && law.familyId === id);
      lines.push({
        id: "department:" + account.departmentId + ":" + id,
        programId: id,
        title: law?.titleSnapshot ?? resetLawFamilyById(id)?.title ?? id,
        category,
        kind: unpriced ? "unpriced" : external ? "external" : fixed ? "standing" : "annual",
        source: unpriced ? "unpriced" : "program",
        baselineAnnual: unpriced ? null : annual,
        fixed,
        departmentRequest: true,
      });
      if (annual === undefined) complete = false;
      assigned += annual ?? 0;
    }
    if (assigned !== account.annualAuthority) {
      complete = false;
      const residual = account.annualAuthority - assigned;
      lines.push({
        id: "department-reconciliation:" + account.departmentId,
        programId: null,
        title: "Unitemized departmental authority",
        category,
        kind: residual < 0 ? "credit" : "unitemized",
        source: "reconciliation",
        fixed: true,
        baselineAnnual: residual,
      });
    }
  }

  const fixed = (
    id: string,
    title: string,
    category: string,
    amount: number,
    separatelySet = false
  ) => {
    lines.push({
      id,
      programId: null,
      title,
      category,
      baselineAnnual: amount,
      kind: separatelySet ? "external" : "standing",
      source: "obligation",
      fixed: true,
    });
  };
  if (reserve) {
    fixed("continuity", "Continuity reserve", "Continuity reserve", reserve.annualAuthority, true);
    fixed(
      "grants",
      "Intergovernmental grants",
      "Grants",
      accounts.reduce((sum, account) => sum + account.grantReservation, reserve.grantReservation),
      true
    );
  }
  if (spending?.debtInterest !== undefined)
    fixed("interest", "Debt interest", "Debt service", spending.debtInterest);
  return {
    basis: "department-authority",
    lines,
    bookedReference,
    baselineTotal: complete ? lines.reduce((sum, row) => sum + (row.baselineAnnual ?? 0), 0) : null,
  };
}
