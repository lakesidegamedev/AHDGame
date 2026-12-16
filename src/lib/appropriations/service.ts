import { resolveFallbackNationalSupplyPrograms } from "./fallbackSupplyPrograms";
import type { Db, Collection } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { resolveAppropriationsStartTurn } from "./runtimeFlag";
import { resolveNationalElectionCycle } from "./delegation";
import { loadSupplyStatement } from "./statement";
import { usesNationalOmnibus } from "./rules/countryBudgetProfile";
import { loadSupplyPrograms, type SupplyScope } from "./programs";
import type { SupplyBudgetLine } from "./rules/programFunding";
import {
  activeSupplyGrant,
  combinedEconomicEscalationRate,
  grantSupply,
  grantYearIndex,
  nextPresidentialElection,
  renewalPercent,
  staggeredOmnibusDeadline,
  supplyPercent,
  supplyStatus,
  validateSupplyPlan,
  type SupplyEscalation,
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
  economicFactors?: {
    gdpGrowth?: number;
    inflationRate?: number;
  };
}

export interface OmnibusDocketMeta {
  enabled: true;
  durationYears?: number;
  electionCycleTurns?: number;
  presidentialAnchorTurn: number | null;
  nextPresidentialElectionTurn: number | null;
  staggeredCycleDeadlineTurn: number | null;
  economicFactors: {
    gdpGrowth: number;
    inflationRate: number;
    combinedAnnualRate: number;
  };
  activeGrant: {
    billId: string;
    kind: SupplyPlan["kind"];
    periodStart: number;
    through: number;
    yearNumber: number;
    durationYears: number;
    escalation: SupplyEscalation;
    baselineEconomicRate: number | null;
  } | null;
}

async function owningBudget(db: Db, scope: SupplyScope) {
  let collection: Collection<SupplyBudget>;
  const options = {
    projection: {
      _id: 1,
      countryId: 1,
      legislativeSupply: 1,
      "economicFactors.gdpGrowth": 1,
      "economicFactors.inflationRate": 1,
    },
  };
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

export async function loadSupplyDocket(
  db: Db,
  scope: SupplyScope,
  turn: number,
  fallbackSupplyPrograms?: readonly SupplyBudgetLine[]
) {
  const start = await resolveAppropriationsStartTurn(db);
  if (start === null || turn < start)
    throw new SupplyDocketUnavailable("Appropriations have not opened in this world.");
  const nationalOmnibus = usesNationalOmnibus(scope);
  const [{ budget }, catalog, cycle] = await Promise.all([
    owningBudget(db, scope),
    loadSupplyPrograms(db, scope, turn, fallbackSupplyPrograms),
    nationalOmnibus ? resolveNationalElectionCycle(db, scope.countryId) : Promise.resolve(null),
  ]);
  const fiscalStart = getFiscalCalendarConfig(scope.countryId).startTurnInYear;
  const anchor = cycle?.anchorTurn ?? budget.legislativeSupply?.presidentialAnchorTurn;
  const cycleTurns = budget.legislativeSupply?.electionCycleTurns ?? cycle?.cycleTurns;
  const status = supplyStatus(
    budget.legislativeSupply,
    turn,
    start,
    fiscalStart,
    undefined,
    anchor,
    cycleTurns
  );
  const gdpGrowth =
    typeof budget.economicFactors?.gdpGrowth === "number" &&
    Number.isFinite(budget.economicFactors.gdpGrowth)
      ? budget.economicFactors.gdpGrowth
      : 0;
  const inflationRate =
    typeof budget.economicFactors?.inflationRate === "number" &&
    Number.isFinite(budget.economicFactors.inflationRate)
      ? budget.economicFactors.inflationRate
      : 0;
  const combinedAnnualRate = combinedEconomicEscalationRate(gdpGrowth, inflationRate);
  const active = activeSupplyGrant(budget.legislativeSupply, turn);
  const omnibus: OmnibusDocketMeta | undefined =
    nationalOmnibus && cycle
      ? {
          enabled: true,
          durationYears: cycle.durationYears,
          electionCycleTurns: cycleTurns ?? cycle.cycleTurns,
          presidentialAnchorTurn: anchor ?? null,
          nextPresidentialElectionTurn: nextPresidentialElection(turn, anchor, cycleTurns),
          staggeredCycleDeadlineTurn: staggeredOmnibusDeadline(
            turn,
            fiscalStart,
            anchor,
            cycleTurns
          ),
          economicFactors: { gdpGrowth, inflationRate, combinedAnnualRate },
          activeGrant: active
            ? {
                billId: active.billId,
                kind: active.kind,
                periodStart: active.periodStart,
                through: active.through,
                yearNumber: grantYearIndex(active, turn) + 1,
                durationYears: active.durationYears ?? 1,
                escalation: active.escalation ?? { mode: "none" },
                baselineEconomicRate: active.baselineEconomicRate ?? null,
              }
            : null,
        }
      : undefined;
  const programs = catalog.map((program) => ({
    ...program,
    percent: supplyPercent(
      budget.legislativeSupply,
      turn,
      start,
      fiscalStart,
      program.programId,
      program.protected,
      anchor,
      cycleTurns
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
  const statement = await loadSupplyStatement(
    db,
    scope,
    turn,
    undefined,
    programs,
    fallbackSupplyPrograms
  );
  return {
    ...status,
    programs,
    statement,
    ...(omnibus ? { omnibus } : {}),
  };
}

export async function enactSupplyBill(
  db: Db,
  scope: SupplyScope,
  turn: number,
  billId: string,
  plan: SupplyPlan
): Promise<"enacted" | "alreadyEnacted" | "ineligible"> {
  const start = await resolveAppropriationsStartTurn(db);
  if (start === null || turn < start) return "ineligible";
  const nationalOmnibus = usesNationalOmnibus(scope);
  if (plan.packageId !== undefined) return "ineligible";
  if (nationalOmnibus && plan.kind === "annual") return "ineligible";
  if (!nationalOmnibus && plan.kind === "omnibus") return "ineligible";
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
  const [programs, cycle] = await Promise.all([
    resolveFallbackNationalSupplyPrograms(db, scope).then((lines) =>
      loadSupplyPrograms(db, scope, turn, lines)
    ),
    nationalOmnibus ? resolveNationalElectionCycle(db, scope.countryId) : Promise.resolve(null),
  ]);
  const fiscalStart = getFiscalCalendarConfig(scope.countryId).startTurnInYear;
  if (validateSupplyPlan(plan, turn, start, fiscalStart, programs, cycle?.durationYears))
    return "ineligible";
  const baselineEconomicRate = combinedEconomicEscalationRate(
    budget.economicFactors?.gdpGrowth,
    budget.economicFactors?.inflationRate
  );
  const state = grantSupply(prior, plan, turn, fiscalStart, billId, {
    presidentialAnchorTurn: cycle?.anchorTurn,
    electionCycleTurns: cycle?.cycleTurns,
    baselineEconomicRate,
  });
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
