import type { Db } from "mongodb";
import type {
  DepartmentAccount,
  DepartmentProgramState,
  FederalBudget,
} from "@/lib/db/types/budget";
import type {
  DepartmentAccountSettlement,
  DepartmentProgramClaimSettlement,
} from "@/lib/governmentFinance/rules/types";
import {
  createEmptyDepartmentAccount,
  createEmptyUsHealthDepartmentAccount,
} from "@/lib/governmentFinance/departments";
import { DEPARTMENT_DEFINITIONS } from "@/lib/governmentFinance/departmentCatalog";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

function budgets(db: Db) {
  return db.collection<FederalBudget>("federalBudget");
}

export async function ensureDepartmentAccount(
  db: Db,
  countryId: string,
  departmentId: string
): Promise<DepartmentAccount | null> {
  const budget = await budgets(db).findOne(
    { countryId },
    {
      projection: {
        countryId: 1,
        [`departmentAccounts.${departmentId}`]: 1,
      },
    }
  );
  if (!budget) return null;
  const stored = budget.departmentAccounts?.[departmentId];
  if (stored) return stored;
  const definition = DEPARTMENT_DEFINITIONS.find(
    (candidate) => candidate.countryId === countryId && candidate.id === departmentId
  );
  if (!definition?.accountPolicyId) return null;
  const initial =
    countryId === COUNTRY_CONFIGS.US.id && departmentId === "us_health_department"
      ? createEmptyUsHealthDepartmentAccount()
      : createEmptyDepartmentAccount(definition);
  await budgets(db).updateOne(
    { countryId, [`departmentAccounts.${departmentId}`]: { $exists: false } },
    { $set: { [`departmentAccounts.${departmentId}`]: initial } }
  );
  return initial;
}

function generalizedProgramStateFrom(
  settlement: DepartmentProgramClaimSettlement,
  existing: DepartmentProgramState | undefined,
  turn: number
): DepartmentProgramState {
  const cashOutlaid = settlement.outlaid + settlement.encumbrancePaid + settlement.arrearsPaid;
  return {
    programId: settlement.programId,
    legislationTypeId: settlement.legislationTypeId,
    policyOptionId: settlement.policyOptionId,
    status: settlement.status,
    annualDemand: settlement.annualDemand,
    periodDemand: settlement.requested,
    authorityThisTurn: settlement.allocated,
    obligated: cashOutlaid + settlement.closingEncumbered,
    encumbered: settlement.closingEncumbered,
    outlaid: cashOutlaid,
    cumulativeOutlays: (existing?.cumulativeOutlays ?? 0) + cashOutlaid,
    arrears: settlement.closingArrears,
    fundingRatio: settlement.implementation.fundingRatio,
    capacityRatio: settlement.implementation.capacityRatio,
    coverageRatio: settlement.implementation.coverageRatio,
    rampFactor: settlement.implementation.rampFactor,
    implementationFactor: settlement.implementation.implementationFactor,
    ...(settlement.implementation.metricEffectMultiplier !== undefined && {
      metricEffectMultiplier: settlement.implementation.metricEffectMultiplier,
    }),
    bindingConstraint: settlement.implementation.bindingConstraint,
    ...(settlement.jurisdictionMode ? { jurisdictionMode: settlement.jurisdictionMode } : {}),
    ...(settlement.implementationMode ? { implementationMode: settlement.implementationMode } : {}),
    lastSettledTurn: turn,
    ...(settlement.repealTurn !== undefined ? { repealTurn: settlement.repealTurn } : {}),
  };
}

function accountAfterSettlement(
  opening: DepartmentAccount,
  settlement: DepartmentAccountSettlement
): DepartmentAccount {
  const programs = { ...opening.programs };
  for (const program of settlement.programs) {
    programs[program.programId] = generalizedProgramStateFrom(
      program,
      opening.programs[program.programId],
      settlement.turn
    );
  }
  return {
    ...opening,
    ...(settlement.annualAuthority !== undefined
      ? { annualAuthority: settlement.annualAuthority }
      : {}),
    ...(settlement.operatingAuthority !== undefined
      ? { operatingAuthority: settlement.operatingAuthority }
      : {}),
    ...(settlement.capitalAuthority !== undefined
      ? { capitalAuthority: settlement.capitalAuthority }
      : {}),
    ...(settlement.transferAuthority !== undefined
      ? { transferAuthority: settlement.transferAuthority }
      : {}),
    balance: settlement.closingBalance,
    encumbered: settlement.closingEncumbered,
    arrears: settlement.closingArrears,
    accruedThroughTurn: settlement.turn,
    programs,
  };
}

export async function applyDepartmentAccountSettlement(
  db: Db,
  countryId: string,
  opening: DepartmentAccount,
  settlement: DepartmentAccountSettlement
): Promise<boolean> {
  if (settlement.replayed) return false;
  const base = `departmentAccounts.${opening.departmentId}`;
  const filter: Record<string, unknown> = {
    countryId,
    [`${base}.accruedThroughTurn`]: { $lt: settlement.turn },
    [`${base}.balance`]: opening.balance,
    [`${base}.encumbered`]: opening.encumbered,
  };
  filter[`${base}.arrears`] = opening.arrears === undefined ? { $exists: false } : opening.arrears;
  filter[`${base}.lastAllocationChangedTurn`] =
    opening.lastAllocationChangedTurn === undefined
      ? { $exists: false }
      : opening.lastAllocationChangedTurn;
  const result = await budgets(db).updateOne(filter, {
    $set: { [base]: accountAfterSettlement(opening, settlement) },
  });
  return result.modifiedCount > 0;
}

export async function applyCountryDepartmentSettlements(
  db: Db,
  countryId: string,
  openings: Record<string, DepartmentAccount>,
  createdDepartmentIds: ReadonlySet<string>,
  settlements: DepartmentAccountSettlement[],
  historicBudgetId?: string
): Promise<boolean> {
  const filter: Record<string, unknown> = historicBudgetId
    ? { _id: historicBudgetId, countryId: { $exists: false } }
    : { countryId };
  const updates: Record<string, DepartmentAccount> = {};
  for (const settlement of settlements) {
    if (settlement.replayed) continue;
    const opening = openings[settlement.departmentId];
    if (!opening) throw new Error(`missing opening account: ${settlement.departmentId}`);
    const base = `departmentAccounts.${settlement.departmentId}`;
    if (createdDepartmentIds.has(settlement.departmentId)) {
      filter[base] = { $exists: false };
    } else {
      filter[`${base}.accruedThroughTurn`] = { $lt: settlement.turn };
      filter[`${base}.balance`] = opening.balance;
      filter[`${base}.encumbered`] = opening.encumbered;
      filter[`${base}.arrears`] =
        opening.arrears === undefined ? { $exists: false } : opening.arrears;
      filter[`${base}.lastAllocationChangedTurn`] =
        opening.lastAllocationChangedTurn === undefined
          ? { $exists: false }
          : opening.lastAllocationChangedTurn;
    }
    updates[base] = accountAfterSettlement(opening, settlement);
  }
  if (Object.keys(updates).length === 0) return false;
  const result = await budgets(db).updateOne(filter, { $set: updates });
  return result.modifiedCount > 0;
}
