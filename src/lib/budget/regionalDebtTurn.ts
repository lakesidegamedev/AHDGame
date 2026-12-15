import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { regionalFundedCosts } from "@/lib/appropriations/rules/regionalPolicies";
import { loadSupplySources, type SupplySources } from "@/lib/appropriations/supplySources";
import {
  fiscalSupply,
  legacyProgramProtected,
  regionalSupplyLine,
  suppliedCategories,
  type FiscalSupply,
} from "@/lib/appropriations/rules/programFunding";
import { settleSuppliedRegionalBudget } from "@/lib/appropriations/rules/regionalSettlement";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { MoneyMoveRecordLeg } from "@/lib/banking/moneyMove";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import type { StateBudget } from "@/lib/db/types/budget";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { loadCountryTiers } from "@/lib/country/countryTier";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { settleRegionalDebt } from "./rules/regionalDebt";
import { isPoliticalEconomyV2Enabled } from "@/lib/politicalEconomy/runtimeFlag";
import { statesCollection } from "@/lib/db/repositories/states";

async function loadPaidRegionalTransport(db: Db, worldEpoch: string, turn: number) {
  const ranges = ["funding", "return"].map((kind) => {
    const prefix = `producer-state-public-${kind}:${worldEpoch}:${turn}:`;
    return { _id: { $gte: prefix, $lt: prefix + "\uFFFF" } };
  });
  const rows = await bankMoneyMovesCollection<{ _id: string; legs: MoneyMoveRecordLeg[] }>(db)
    .find({ $or: ranges, status: "applied" }, { projection: { legs: 1 } })
    .toArray();
  const paid = new Map<string, number>();
  for (const { legs } of rows) {
    for (const leg of legs) {
      if (
        !leg.applied ||
        (leg.collection !== "stateBudgets" && leg.collection !== "regionalBudgets") ||
        (leg.kind !== "credit" && leg.kind !== "debit") ||
        typeof leg.filter?._id !== "string"
      )
        continue;
      const key = `${leg.collection}:${leg.filter._id}`;
      const amount = leg.kind === "debit" ? leg.amount : -leg.amount;
      paid.set(key, (paid.get(key) ?? 0) + amount);
    }
  }
  return paid;
}

export async function processRegionalDebt(db: Db, turn: number, transportWorldEpoch?: string) {
  const countries = (await loadCountryTiers(db)).fullSimulationIds;
  if (!countries.length) return { regionsProcessed: 0 };
  const supplyStart = appropriationsStartTurn();
  const supplyProjection = supplyStart === null ? {} : { legislativeSupply: 1 };
  const filter = { countryId: { $in: countries } };
  const [states, regions, paidTransport, sources, politicalEconomyV2Enabled] = await Promise.all([
    stateBudgetsCollection(db)
      .find(
        countries.includes("US") ? { $or: [filter, { countryId: { $exists: false } }] } : filter,
        {
          projection: {
            _id: 1,
            countryId: 1,
            stateGdp: 1,
            wageWithholdingReceiptsLocal: 1,
            revenue: 1,
            spending: 1,
            authorizedSpending: 1,
            ...supplyProjection,
            regionalProgramSettlements: 1,
            balance: 1,
            financing: 1,
          },
        }
      )
      .toArray(),
    regionalBudgetsCollection(db)
      .find(filter, {
        projection: {
          _id: 1,
          countryId: 1,
          totalBudget: 1,
          enactedBillCosts: 1,
          ...supplyProjection,
          programSettlements: 1,
          financing: 1,
        },
      })
      .toArray(),
    transportWorldEpoch ? loadPaidRegionalTransport(db, transportWorldEpoch, turn) : null,
    loadSupplySources(db, "regional"),
    isPoliticalEconomyV2Enabled(db),
  ]);
  const regionGdpById = new Map<string, number>();
  if (politicalEconomyV2Enabled && regions.length > 0) {
    const stateDocs = await statesCollection(db)
      .find({ _id: { $in: regions.map((r) => String(r._id)) } }, { projection: { _id: 1, gdp: 1 } })
      .toArray();
    for (const s of stateDocs) {
      if (typeof s.gdp === "number" && Number.isFinite(s.gdp) && s.gdp > 0) {
        regionGdpById.set(String(s._id), s.gdp * 1_000_000);
      }
    }
  }
  const authoritativeRegions = new Set(regions.map((r) => `${r.countryId}:${r._id}`));
  const stateOps: AnyBulkWriteOperation<StateBudget>[] = [];
  const regionOps: AnyBulkWriteOperation<RegionalBudget>[] = [];
  for (const budget of states) {
    const countryId = budget.countryId ?? "US";
    if (
      authoritativeRegions.has(`${countryId}:${budget._id}`) ||
      (budget.financing?.lastSettledTurn ?? 0) >= turn
    )
      continue;
    const authorized = budget.authorizedSpending ?? budget.spending;
    const supply = fiscalSupply(countryId, budget.legislativeSupply, turn, supplyStart);
    const booked = authorized.byCategory ?? {};
    const programs = regionalFundingSources(
      budget.regionalProgramSettlements ?? {},
      sources,
      countryId,
      String(budget._id)
    );
    const actual = suppliedCategories(
      booked,
      Object.values(programs).map(regionalSupplyLine),
      supply
    );
    const delta = Object.entries(actual).reduce(
      (sum, [key, amount]) => sum + amount - (booked[key] ?? 0),
      0
    );
    const spending = { ...authorized, byCategory: actual, total: authorized.total + delta };
    const financing = settleRegionalDebt({
      previous: budget.financing,
      openingCash: budget.balance ?? 0,
      annualRevenue: budget.revenue.total,
      annualIncomeTax: budget.revenue.incomeTax,
      incomeTaxAlreadyPaid:
        budget.wageWithholdingReceiptsLocal?.turn === turn
          ? budget.wageWithholdingReceiptsLocal.amountLocal
          : 0,
      annualPrimarySpending: spending.total - (spending.interestPayments ?? 0),
      primarySpendingAlreadyPaid: paidTransport?.get(`stateBudgets:${budget._id}`),
      turn,
      turnsPerYear: TURNS_PER_YEAR,
      stateAnnualGdp: budget.stateGdp,
      politicalEconomyV2Enabled,
    });
    const total = spending.total - (spending.interestPayments ?? 0) + financing.annualInterest;
    stateOps.push({
      updateOne: {
        filter: {
          _id: budget._id,
          countryId: budget.countryId ?? { $exists: false },
          "financing.lastSettledTurn": budget.financing?.lastSettledTurn ?? { $exists: false },
          balance: budget.balance,
          "revenue.total": budget.revenue.total,
          spending: budget.spending,
          authorizedSpending: budget.authorizedSpending ?? { $exists: false },
          ...(supply ? { legislativeSupply: budget.legislativeSupply ?? { $exists: false } } : {}),
          regionalProgramSettlements: budget.regionalProgramSettlements ?? { $exists: false },
        },
        update: {
          $set: {
            financing,
            balance: financing.cash,
            spending: { ...spending, interestPayments: financing.annualInterest, total },
            ...(supply && !budget.authorizedSpending ? { authorizedSpending: authorized } : {}),
            regionalProgramSettlements: fundPrograms(programs, turn, supply),
            surplus: budget.revenue.total - total,
          },
        },
      },
    });
  }
  for (const budget of regions) {
    if (
      !authoritativeRegions.has(`${budget.countryId}:${budget._id}`) ||
      (budget.financing?.lastSettledTurn ?? 0) >= turn
    )
      continue;
    const supply = fiscalSupply(budget.countryId, budget.legislativeSupply, turn, supplyStart);
    const programs = regionalFundingSources(
      budget.programSettlements ?? {},
      sources,
      budget.countryId,
      String(budget._id)
    );
    const settlements = fundPrograms(programs, turn, supply);
    const programCosts = Object.values(settlements);
    const funded = supply
      ? regionalFundedCosts(budget.enactedBillCosts, programCosts, supply)
      : budget.enactedBillCosts;
    const financing = settleRegionalDebt({
      previous: budget.financing,
      openingCash: budget.financing?.cash ?? 0,
      annualRevenue: budget.totalBudget,
      annualPrimarySpending: funded,
      primarySpendingAlreadyPaid: paidTransport?.get(`regionalBudgets:${budget._id}`),
      turn,
      turnsPerYear: TURNS_PER_YEAR,
      stateAnnualGdp: regionGdpById.get(String(budget._id)),
      politicalEconomyV2Enabled,
    });
    const surplus = budget.totalBudget - funded - financing.annualInterest;
    regionOps.push({
      updateOne: {
        filter: {
          _id: budget._id,
          countryId: budget.countryId,
          "financing.lastSettledTurn": budget.financing?.lastSettledTurn ?? { $exists: false },
          financing: budget.financing ?? { $exists: false },
          enactedBillCosts: budget.enactedBillCosts,
          totalBudget: budget.totalBudget,
          programSettlements: budget.programSettlements ?? { $exists: false },
          ...(supply ? { legislativeSupply: budget.legislativeSupply ?? { $exists: false } } : {}),
        },
        update: {
          $set: {
            financing,
            interestPayments: financing.annualInterest,
            fundedBillCosts: funded,
            unfundedBillCosts: Math.max(0, budget.enactedBillCosts - funded),
            programSettlements: settlements,
            surplus,
            isOverBudget: surplus < 0,
          },
        },
      },
    });
  }
  if (stateOps.length) {
    const result = await stateBudgetsCollection(db).bulkWrite(stateOps);
    if (result.matchedCount !== stateOps.length)
      throw new Error("Regional state financing changed during settlement; retry required");
  }
  if (regionOps.length) {
    const result = await regionalBudgetsCollection(db).bulkWrite(regionOps);
    if (result.matchedCount !== regionOps.length)
      throw new Error("Regional financing changed during settlement; retry required");
  }
  return { regionsProcessed: stateOps.length + regionOps.length };
}

function regionalFundingSources(
  programs: NonNullable<StateBudget["regionalProgramSettlements"]>,
  sources: SupplySources | null,
  country: string,
  region: string
) {
  if (!sources) return programs;
  const owners = sources.owners.get(`${country}:${region}`);
  return Object.fromEntries(
    Object.entries(programs).map(([id, p]) => {
      const owner = owners?.get(p.legislationTypeId);
      const type = sources.types.get(p.legislationTypeId);
      const option = type?.policyOptions?.find((option) => option.id === p.policyOptionId);
      const category = p.budgetCategory ?? type?.budgetCategory;
      return [
        id,
        {
          ...p,
          ...(category ? { budgetCategory: category } : {}),
          ...(owner
            ? { supplyProgramId: owner.programId, standingSupply: owner.protected }
            : type
              ? {
                  standingSupply: legacyProgramProtected(
                    p.legislationTypeId,
                    category,
                    option?.implementation?.fundingSemantics ??
                      type.administration?.fundingSemantics
                  ),
                }
              : {}),
        },
      ];
    })
  );
}

function fundPrograms(
  programs: NonNullable<StateBudget["regionalProgramSettlements"]>,
  turn: number,
  supply?: FiscalSupply
) {
  const result = settleSuppliedRegionalBudget(
    {
      availableBudget: 0,
      allowBorrowing: true,
      claims: Object.values(programs).map((p) => ({
        ...p,
        category: p.budgetCategory,
        fundingSemantics: p.standingSupply ? "standing_mandatory" : "appropriation_included",
        continuing: true,
      })),
    },
    supply,
    programs
  );
  return Object.fromEntries(
    result.programs.map((p) => [
      p.programId,
      {
        ...(programs[p.programId]?.supplyProgramId && {
          supplyProgramId: programs[p.programId].supplyProgramId,
        }),
        ...(programs[p.programId]?.standingSupply !== undefined && {
          standingSupply: programs[p.programId].standingSupply,
        }),
        ...p,
        lastSettledTurn: turn,
        validThroughTurn: turn,
      },
    ])
  );
}
