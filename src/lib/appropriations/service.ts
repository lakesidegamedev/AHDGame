import type { Db, Collection } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { appropriationsStartTurn } from "./config";
import { loadSupplyStatement } from "./statement";
import { usesUSAppropriations } from "./rules/usAppropriations";
import { loadSupplyPrograms, type SupplyScope } from "./programs";
import {
  federalSupplyPackages,
  grantSupply,
  renewalPercent,
  supplyPercent,
  supplyStatus,
  validateSupplyPlan,
  type SupplyPlan,
  type SupplyState,
} from "./rules";
export type { SupplyScope } from "./programs";
export type SupplyDocket = Awaited<ReturnType<typeof loadSupplyDocket>>;
export class SupplyDocketUnavailable extends Error {}

export interface SupplyBudget {
  _id: string;
  countryId?: string;
  legislativeSupply?: SupplyState;
}

async function owningBudget(db: Db, scope: SupplyScope) {
  let collection: Collection<SupplyBudget>;
  const options = { projection: { _id: 1, countryId: 1, legislativeSupply: 1 } };
  if (scope.stateId) {
    const filter = { _id: scope.stateId, countryId: scope.countryId };
    collection = regionalBudgetsCollection<SupplyBudget>(db);
    const regional = await collection.findOne(filter, options);
    if (regional) return { collection, budget: regional };
    collection = stateBudgetsCollection<SupplyBudget>(db);
    const state = await collection.findOne(
      scope.countryId === COUNTRY_CONFIGS.US.id
        ? { _id: scope.stateId, $or: [{ countryId: "US" }, { countryId: { $exists: false } }] }
        : filter,
      options
    );
    if (state) return { collection, budget: state };
  } else {
    collection = federalBudgetCollection<SupplyBudget>(db);
    const national = await collection.findOne(
      { _id: getNationalBudgetId(scope.countryId) },
      options
    );
    if (national && (!national.countryId || national.countryId === scope.countryId))
      return { collection, budget: national };
  }
  throw new SupplyDocketUnavailable("No budget exists for this jurisdiction.");
}

export async function loadSupplyDocket(db: Db, scope: SupplyScope, turn: number) {
  const start = appropriationsStartTurn();
  if (start === null || turn < start)
    throw new SupplyDocketUnavailable("Appropriations have not opened in this world.");
  const { budget } = await owningBudget(db, scope);
  const fiscalStart = getFiscalCalendarConfig(scope.countryId).startTurnInYear;
  const catalog = await loadSupplyPrograms(db, scope, turn);
  const status = supplyStatus(budget.legislativeSupply, turn, start, fiscalStart);
  const packages = usesUSAppropriations(scope)
    ? federalSupplyPackages(budget.legislativeSupply, turn, start, fiscalStart)
    : undefined;
  const programs = catalog.map((program) => ({
    ...program,
    percent: supplyPercent(
      budget.legislativeSupply,
      turn,
      start,
      fiscalStart,
      program.programId,
      program.protected
    ),
    currentPeriodPercent: renewalPercent(
      budget.legislativeSupply,
      status.periodStart,
      turn,
      program.programId,
      program.protected
    ),
    nextPeriodPercent: renewalPercent(
      budget.legislativeSupply,
      status.nextPeriodStart,
      turn,
      program.programId,
      program.protected
    ),
  }));
  const statement = await loadSupplyStatement(db, scope, turn, undefined, programs);
  return { ...status, programs, statement, ...(packages ? { packages } : {}) };
}

export async function enactSupplyBill(
  db: Db,
  scope: SupplyScope,
  turn: number,
  billId: string,
  plan: SupplyPlan
): Promise<"enacted" | "alreadyEnacted" | "ineligible"> {
  const start = appropriationsStartTurn();
  if (start === null || turn < start) return "ineligible";
  if (plan.packageId && !usesUSAppropriations(scope)) return "ineligible";
  let owner;
  try {
    owner = await owningBudget(db, scope);
  } catch (error) {
    if (error instanceof SupplyDocketUnavailable) return "ineligible";
    throw error;
  }
  const { collection, budget } = owner;
  const prior = budget.legislativeSupply;
  if (prior?.grants.some((grant) => grant.billId === billId)) return "alreadyEnacted";
  const programs = await loadSupplyPrograms(db, scope, turn);
  const fiscalStart = getFiscalCalendarConfig(scope.countryId).startTurnInYear;
  if (validateSupplyPlan(plan, turn, start, fiscalStart, programs)) return "ineligible";
  const state = grantSupply(prior, plan, turn, fiscalStart, billId);
  const write = await collection.updateOne(
    {
      _id: budget._id,
      ...(budget.countryId ? { countryId: budget.countryId } : {}),
      "legislativeSupply.revision": prior?.revision ?? { $exists: false },
    },
    { $set: { legislativeSupply: state } }
  );
  if (write.matchedCount !== 1)
    throw new Error("The appropriation changed during enactment. Retry the bill transaction.");
  return "enacted";
}
