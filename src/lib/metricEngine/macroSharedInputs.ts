import type { Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import {
  loadRegionalSupplyBudgets,
  supplyProjection,
} from "@/lib/appropriations/regionalSpendingInputs";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statesCollection } from "@/lib/db/repositories/states";
import { governmentApprovalProvider, sectorRevenueTaxProvider } from "./providers";
import { loadSectorRevenueInputs } from "./sectorRevenueInputs";
import { spendingProvider } from "./spendingProvider";

export type MacroSharedInputs = Awaited<ReturnType<typeof loadMacroSharedInputs>>;

export async function loadMacroSharedInputs(db: Db, forPoliticalDynamics = false, turn?: number) {
  const supplyStart = appropriationsStartTurn();
  const supplyTurn = turn ?? 0;
  const supplyActive = supplyStart !== null && turn !== undefined && turn >= supplyStart;
  const regionalBudgets = supplyActive
    ? loadRegionalSupplyBudgets(db, turn, supplyStart)
    : undefined;
  let sectorInputs = forPoliticalDynamics ? loadSectorRevenueInputs(db) : undefined;
  void sectorInputs?.catch(() => undefined);
  const states = statesCollection(db)
    .find(
      {},
      {
        projection: {
          _id: 1,
          countryId: 1,
          population: 1,
          votingEligiblePopulation: 1,
          workingAgePopulation: 1,
          militaryServicePopulation: 1,
          gdp: 1,
          capitalStock: 1,
          corpGrowthInvestmentAnchor: 1,
          corpGrowthInvestmentTurn: 1,
          outputGap: 1,
          legacyOutputGap: 1,
          outputTrendGrowth: 1,
          realOutputStartTurn: 1,
          conflictCapacityApplied: 1,
          sectorRealizedRevenue: 1,
          sectorRealizedRevenueTurn: 1,
          sectorRealizedRevenueUnit: 1,
          sectorRevenueEma: 1,
          sectorRevenueSnapshots: 1,
          sectorOutputEma: 1,
          sectorOutputSnapshots: 1,
        },
      }
    )
    .toArray();
  const federalBudgets = federalBudgetCollection(db)
    .find({})
    .project<FederalBudget>({
      countryId: 1,
      ...(forPoliticalDynamics ? { departmentAccounts: 1 } : {}),
      stateOwnershipConcentration: 1,
      priceIndex: 1,
      gdp: 1,
      gdpSmoothed: 1,
      lastDefaultTurn: 1,
      crisisChoice: 1,
      "economicFactors.inflationRate": 1,
      "economicFactors.expectedInflation": 1,
      "taxRates.salesTax": 1,
      "taxRates.tariffs": 1,
      "taxRates.foreignCorporateTax": 1,
      "spending.byCategory": 1,
      lawLevers: 1,
      minimumWageKaitzRatio: 1,
      unionLawBias: 1,
      ...(turn !== undefined ? supplyProjection(supplyTurn, supplyStart, false) : {}),
      ...(forPoliticalDynamics && supplyActive
        ? { "treasuryAccrual.turn": 1, "treasuryAccrual.programMetricEffects": 1 }
        : {}),
    })
    .toArray();
  const stateBudgets = stateBudgetsCollection(db)
    .find(
      {},
      {
        projection: {
          stateId: 1,
          "taxRates.salesTax": 1,
          "spending.byCategory": 1,
          lawLevers: 1,
          minimumWageKaitzRatio: 1,
          unionLawBias: 1,
          ...(turn !== undefined ? supplyProjection(supplyTurn, supplyStart, true) : {}),
          ...(forPoliticalDynamics
            ? { regionalProgramSettlements: 1 }
            : { surplus: 1, stateGdp: 1, "financing.principal": 1 }),
        },
      }
    )
    .toArray();

  const [stateRows, federalRows, regionalRows, regionalSupplyRows, spending, governmentApproval] =
    await Promise.all([
      states,
      federalBudgets,
      stateBudgets,
      regionalBudgets,
      spendingProvider(db, {
        states,
        federalBudgets,
        stateBudgets,
        regionalBudgets,
        turn,
      }),
      governmentApprovalProvider(db),
    ]);
  return {
    states: stateRows,
    federalBudgets: federalRows,
    stateBudgets: regionalRows,
    regionalBudgets: regionalSupplyRows,
    spending,
    governmentApproval,
    // Each phase keeps its own valuation turn and FX inputs.
    sectorRevenueTax: (turn: number, inputs: Parameters<typeof sectorRevenueTaxProvider>[2]) =>
      sectorRevenueTaxProvider(db, turn, {
        ...inputs,
        states: stateRows,
        federalBudgets: federalRows,
        stateBudgets: regionalRows,
        sectorInputs: (sectorInputs ??= loadSectorRevenueInputs(db)),
      }),
  } as const;
}
