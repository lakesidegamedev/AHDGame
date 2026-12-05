import { productionOrderOutcomes } from "./productionOrderOutcomes";
import {
  attributeCountryBooks,
  carriedStockByBook,
  marketAccountKind,
  withCarriedStock,
} from "./marketAttributionRules";
import { markStateServiceSpill } from "./stateServiceSpillRules";
import { closingProducerCash, ProducerCashChanges } from "./cashChangesRules";
import { settleProducerMarket, type ProducerOffer, type PurchaseOrder } from "./rules";
import { settlePriorProducerPayables } from "./payablesRules";
import { creditRunShare, producerCreditHeadroom } from "./producerCreditRules";
import { COMMODITY_SPOILAGE_PER_TURN } from "../inventory";
import { householdPurchaseOrders } from "./householdRules";
import { settleStoreSales, type StoreCoverageRow } from "./storeSalesRules";
import { storeCoverage, storeRoutedShare } from "@/lib/stores/rules/storeRules";
import { makeDoOutput } from "./makeDoRules";
import type {
  ProducerEconomyInput,
  ProducerEconomyResult,
  ProducerPlanningExecution,
} from "./productionTypes";
import { dampProducerPlanningStep, tightenProducerPlanningOscillation } from "./rules/planningStep";
import {
  producerPlanningSiteChange,
  producerPlanningStop,
  type ProducerPlanningDiagnostics,
} from "./planningRules";
import { spilloverOrders } from "./spilloverRules";
import {
  residualWideEconomyBuyers,
  wideEconomyFallbackOffers,
  withWideEconomyFallback,
  wideEconomySales,
  wideEconomySeededFills,
  withWideEconomyFills,
} from "./wideEconomyRules";
import { markCompetitiveHomeCountryFirst } from "./publicHomeFirstRules";
import { laneKeyOf } from "./laneKey";
import { householdSpendBase } from "./householdSpendRules";
import { expectedInputUnitPrice, salesFundedPlantShares } from "./salesAdvanceRules";
import { restartProbe, RESTART_PROBE_RUN_SHARE } from "./restartProbeRules";
import { addStageTiming, listStageTiming, stageClock, type StageTimings } from "./stageTimings";
import { landedPriceGate } from "./tariffRules";
import { buildProducerInputOrders } from "./productionInputOrders";
import { buildProducerOperatingResults } from "./productionResults";
import { storeRunNeedsReduction } from "./rules/storeRunAdjustment";
import {
  bindPreparedProductionMarket,
  canPrepareRustSettleProducerMarket,
  prepareRustSettleProducerMarket,
} from "./rustPreparedMarket";
import {
  type ProductionPlan,
  idleUpkeep,
  producerRunBudget,
  type ProducerOperatingResult,
  finite,
} from "./productionPlan";
export {
  idleUpkeep,
  producerRunBudget,
  finite,
  indexQuoteVolumes,
  quoteVolumesExcept,
  recentSoldOf,
  type PurchasedStock,
  type ProducedStock,
  type ProductionPlan,
  type RunCutReason,
  type ProducerInputReservation,
  type ProducerOperatingResult,
} from "./productionPlan";

function indexById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const index = new Map<string, T>();
  for (const row of rows) index.set(row.id, row);
  return index;
}

export function advanceProducerEconomy(
  input: ProducerEconomyInput,
  execution?: ProducerPlanningExecution,
  timings?: StageTimings
): ProducerEconomyResult {
  const blockedAccountPairs = new Map(
    input.blockedAccountPairs?.map(([id, blocked]) => [id, new Set(blocked)])
  );
  const clock = stageClock(timings);
  const carryRates: Readonly<Record<string, number>> =
    input.carryLossByCommodity ?? COMMODITY_SPOILAGE_PER_TURN;
  const countryOfProducer = input.countryOfProducer;
  const carryLoss = (commodity: string) => {
    const rate = carryRates[commodity] ?? 0;
    if (!Number.isFinite(rate) || rate < 0 || rate > 1)
      throw new Error("Invalid inventory carry loss");
    return rate;
  };
  const prior = settlePriorProducerPayables({
    accounts: input.accounts,
    payables: input.payables ?? [],
  });
  const closingPayables = new Map(prior.payables.map((claim) => [claim.id, claim]));
  const oldBillsPaidByProducer = new Map<string, number>();
  const oldBillsRemainingByProducer = new Map<string, number>();
  for (const payment of prior.payments) {
    const key = JSON.stringify([payment.debtorAccountId, payment.producerId]);
    oldBillsPaidByProducer.set(key, (oldBillsPaidByProducer.get(key) ?? 0) + payment.amount);
  }
  for (const claim of prior.payables) {
    const key = JSON.stringify([claim.debtorAccountId, claim.producerId]);
    oldBillsRemainingByProducer.set(
      key,
      (oldBillsRemainingByProducer.get(key) ?? 0) + claim.amount
    );
  }
  const producerIds = new Set<string>();
  const cash = new Map(prior.accounts.map((a) => [a.id, finite(a.cash, "opening operating cash")]));
  const pendingDueByAccount = new Map<string, number>();
  for (const claim of prior.payables)
    pendingDueByAccount.set(
      claim.debtorAccountId,
      (pendingDueByAccount.get(claim.debtorAccountId) ?? 0) + claim.amount
    );
  const heldForPayables = new Map<string, number>();
  // Wages and site bills a company chose to owe this turn on its credit line.
  // They are paid from later turns' cash, so they do not claim the cash it
  // keeps for the inputs of the run they staff.
  const creditDrawn = new Map<string, number>();
  const reserveUnpaidCash = () => {
    for (const [id, due] of pendingDueByAccount) {
      const held = heldForPayables.get(id) ?? 0;
      const added = Math.min(cash.get(id)!, Math.max(0, due - held - (creditDrawn.get(id) ?? 0)));
      cash.set(id, cash.get(id)! - added);
      heldForPayables.set(id, held + added);
    }
  };
  reserveUnpaidCash();
  const payments = new Map<string, { labour: number; operating: number; arrears: number }>();
  const offers: ProducerOffer[] = [...(input.externalOffers ?? [])];
  let plans = [...input.producers].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Reserve fixed bills across a whole corporation pro rata, not by sector id.
  const bills = new Map<string, number>();
  for (const p of plans) {
    if (!p.id || producerIds.has(p.id)) throw new Error("Duplicate producer");
    producerIds.add(p.id);
    for (const id of [p.accountId, p.labourRecipientAccountId, p.operatingRecipientAccountId])
      if (!cash.has(id)) throw new Error("Missing operating account");
    finite(p.capacityUnits, "capacity");
    if (
      !Number.isFinite(p.activeFraction) ||
      p.activeFraction < 0 ||
      p.activeFraction > 1 ||
      !Number.isFinite(p.outputMultiplier) ||
      p.outputMultiplier < 0
    )
      throw new Error("Invalid capacity fraction");
    finite(p.capacityUnits * p.activeFraction * p.outputMultiplier, "physical output");
    if (p.expectedUnitRevenue != null) finite(p.expectedUnitRevenue, "expected unit revenue");
    bills.set(
      p.accountId,
      (bills.get(p.accountId) ?? 0) +
        finite(p.labourCost, "labour cost") +
        finite(p.otherOperatingCost, "operating cost")
    );
    const commodities = new Set<string>();
    for (const recipe of p.inputs) {
      if (commodities.has(recipe.commodity)) throw new Error("Duplicate input recipe");
      commodities.add(recipe.commodity);
      finite(recipe.unitsPerOutput, "input recipe");
      finite(recipe.maximumUnitPrice, "input limit");
    }
    for (const stock of p.inputStock) {
      finite(stock.units, "input stock");
      finite(stock.value, "stock value");
      if (stock.units === 0 && stock.value !== 0) throw new Error("Value without purchased units");
    }
    const outputCommodities = new Set<string>();
    for (const output of p.outputs) {
      if (outputCommodities.has(output.commodity)) throw new Error("Duplicate output recipe");
      outputCommodities.add(output.commodity);
      finite(output.unitsPerOutput, "output recipe");
      finite(output.referenceUnitPrice, "reference price");
      if (output.retainedUnitCost != null) finite(output.retainedUnitCost, "retained quote cost");
      if (
        output.unitsPerOutput === 0 &&
        output.policy.kind === "costPlus" &&
        output.retainedUnitCost == null
      )
        throw new Error("Retained cost-plus stock requires a recorded unit cost");
    }
    for (const stock of p.outputStock) {
      finite(stock.units, "output stock");
      if (stock.quoteUnitCost != null) finite(stock.quoteUnitCost, "stock quote cost");
      // An empty row (a good the plant no longer makes and has sold out of) is
      // harmless; only stock that exists must match an output and its book.
      if (
        stock.units > 0 &&
        (!outputCommodities.has(stock.commodity) ||
          !p.outputs.some(
            (output) => output.commodity === stock.commodity && output.book === stock.book
          ))
      )
        throw new Error(
          `Unrecognized produced stock or market book: ${p.id} ${stock.commodity} ${stock.book} (outputs ${p.outputs.map((o) => `${o.commodity}@${o.book}`).join(",")})`
        );
    }
  }
  // Budget the run, not just the payroll. Cold upkeep on the sites is the
  // fixed cost of owning plants and is paid first. Wages, the running part of
  // the site bill and inputs scale with the share of the plants the remaining
  // cash can staff and supply (inputs at the bid ceiling), so a company short
  // of cash runs smaller instead of paying every wage with nothing left for
  // materials, and owes no wages or running costs for a run that never happened.
  const { fixedBills, variableNeed } = producerRunBudget(plans);
  // The same run with inputs at what they are expected to cost, for the sales
  // advance: a run that pays for itself at market prices is not held to its
  // opening cash because the bid ceiling is several times the market.
  const expectedInputPrice = (recipe: ProductionPlan["inputs"][number]) =>
    expectedInputUnitPrice(
      recipe.maximumUnitPrice,
      input.clearingPriceByLane?.[laneKeyOf(recipe.commodity, recipe.book)]
    );
  // Each plant's own run, so a plant that pays for itself is never cut because
  // another plant of the same company loses money (salesFundedPlantShares).
  const plantRun = (p: ProductionPlan) => ({
    need: producerRunBudget([p]).variableNeed.get(p.accountId) ?? 0,
    ...(input.salesAdvanceAtClearing
      ? {
          expectedNeed:
            producerRunBudget([p], expectedInputPrice).variableNeed.get(p.accountId) ?? 0,
        }
      : {}),
    expectedRevenue:
      (p.expectedUnitRevenue ?? 0) > 0
        ? p.capacityUnits * p.activeFraction * p.outputMultiplier * p.expectedUnitRevenue!
        : 0,
  });
  const plansByAccount = new Map<string, ProductionPlan[]>();
  for (const p of plans) {
    const list = plansByAccount.get(p.accountId);
    if (list) list.push(p);
    else plansByAccount.set(p.accountId, [p]);
  }
  // A private company on the credit line may run past its cash: it buys the
  // inputs with cash and owes the wages and site bills it cannot cover, up to
  // its headroom (producerCreditRules). `inputReserve` is the cash kept back
  // for those inputs; only companies that actually draw credit get one.
  const creditAccounts = new Set(input.credit?.accountIds ?? []);
  // Wages plus site running costs at a full run: the bills a company may owe.
  const fullRunningBills = new Map<string, number>();
  for (const p of plans)
    fullRunningBills.set(
      p.accountId,
      (fullRunningBills.get(p.accountId) ?? 0) + p.labourCost + p.otherOperatingCost - idleUpkeep(p)
    );
  const notShrinkingSince = new Map<string, number>();
  for (const claim of prior.payables)
    if (claim.notShrinkingSince != null)
      notShrinkingSince.set(
        claim.debtorAccountId,
        Math.min(
          notShrinkingSince.get(claim.debtorAccountId) ?? claim.notShrinkingSince,
          claim.notShrinkingSince
        )
      );
  const inputReserve = new Map<string, number>();
  // Cash a company borrows against this turn's own sales to fund its run.
  const salesAdvance = new Map<string, number>();
  // Run share of a plant whose company's plants run on different shares.
  const plantShare = new Map<string, number>();
  const runShare = new Map(
    [...bills.keys()].map((id) => {
      const need = variableNeed.get(id) ?? 0;
      const free = Math.max(0, cash.get(id)! - (fixedBills.get(id) ?? 0));
      const cashOnly = need > 0 ? Math.min(1, free / need) : 1;
      if (cashOnly >= 1) return [id, cashOnly];
      // Sales fund the run: a run that earns more than it costs runs in full,
      // whatever cash the company holds at the open, zero or below.
      const accountPlans = plansByAccount.get(id) ?? [];
      const funded = salesFundedPlantShares({
        free,
        plants: accountPlans.map(plantRun),
        revenueShare: input.salesAdvanceRevenueShare,
        unpaidFixedBills: Math.max(0, (fixedBills.get(id) ?? 0) - cash.get(id)!),
      });
      const split = funded.shares.some((share) => share !== funded.shares[0]);
      const salesFunded = Math.max(cashOnly, split ? 0 : (funded.shares[0] ?? 0));
      const advance = () => {
        if (split) {
          accountPlans.forEach((p, i) =>
            plantShare.set(p.id, Math.max(cashOnly, funded.shares[i]))
          );
          if (funded.advance > 0) salesAdvance.set(id, funded.advance);
          return [id, cashOnly] as const;
        }
        if (salesFunded > cashOnly * (1 + 1e-12) + 1e-15 && funded.advance > 0)
          salesAdvance.set(id, funded.advance);
        return [id, salesFunded] as const;
      };
      // A plant that pays for itself runs on its sales, never on the credit line.
      if (!creditAccounts.has(id) || salesFunded >= 1 || split) return advance();
      const labour = fullRunningBills.get(id) ?? 0;
      const inputs = Math.max(0, need - labour);
      const share = creditRunShare({
        cash: cash.get(id)!,
        fixedBills: fixedBills.get(id) ?? 0,
        labour,
        inputs,
        headroom: producerCreditHeadroom({
          turn: input.turn,
          billsAtFullRun: (fixedBills.get(id) ?? 0) + labour,
          outstanding: pendingDueByAccount.get(id) ?? 0,
          notShrinkingSince: notShrinkingSince.get(id),
          runTurns: input.credit?.runTurns,
          stuckTurns: input.credit?.stuckTurns,
        }),
      });
      if (!(share > salesFunded * (1 + 1e-12) + 1e-15)) return advance();
      if (share > cashOnly * (1 + 1e-12) + 1e-15) inputReserve.set(id, inputs * share);
      return [id, share] as const;
    })
  );
  // Restart probes: a plant of a company that cannot fund even a probe-sized
  // run, with no sales last turn to borrow against, may run a small share of
  // its capacity on credit against its output's market price, when other
  // buyers have funded demand for it there and the probe pays for itself.
  const probeShare = new Map<string, number>();
  if (input.restartProbes) {
    const candidates = plans.filter((p) => {
      const share = plantShare.get(p.id) ?? runShare.get(p.accountId) ?? 1;
      return (
        share < RESTART_PROBE_RUN_SHARE &&
        !inputReserve.has(p.accountId) &&
        !((p.expectedUnitRevenue ?? 0) > 0) &&
        p.capacityUnits * p.activeFraction * p.outputMultiplier > 0
      );
    });
    if (candidates.length > 0) {
      // Highest funded bid per lane and buyer at the open: public and other
      // outside orders, household baskets, and the inputs of other plants.
      const bids = new Map<string, Map<string, number>>();
      const bid = (lane: string, accountId: string, price: number) => {
        if (!((cash.get(accountId) ?? 0) > 0) || !(price > 0)) return;
        const row = bids.get(lane) ?? new Map<string, number>();
        row.set(accountId, Math.max(row.get(accountId) ?? 0, price));
        bids.set(lane, row);
      };
      for (const o of input.externalOrders ?? [])
        if (o.units > 0) bid(laneKeyOf(o.commodity, o.book), o.accountId, o.maximumUnitPrice);
      for (const h of input.households ?? [])
        if (h.spendFraction > 0)
          for (const product of h.products)
            if (product.weight > 0)
              bid(
                laneKeyOf(product.commodity, product.book),
                h.accountId,
                product.maximumUnitPrice
              );
      for (const p of plans)
        if (p.capacityUnits * p.activeFraction * p.outputMultiplier > 0)
          for (const recipe of p.inputs)
            if (recipe.unitsPerOutput > 0)
              bid(laneKeyOf(recipe.commodity, recipe.book), p.accountId, recipe.maximumUnitPrice);
      const fundedBuyers = (lane: string, ownAccount: string, price: number) => {
        for (const [accountId, top] of bids.get(lane) ?? [])
          if (accountId !== ownAccount && top >= price) return true;
        return false;
      };
      for (const p of candidates) {
        const outputs = p.outputs.map((o) => {
          const lane = laneKeyOf(o.commodity, o.book);
          const marketUnitPrice = input.clearingPriceByLane?.[lane];
          return {
            unitsPerOutput: o.unitsPerOutput,
            ...(marketUnitPrice != null ? { marketUnitPrice } : {}),
            fundedBuyers:
              marketUnitPrice != null &&
              marketUnitPrice > 0 &&
              fundedBuyers(lane, p.accountId, marketUnitPrice),
          };
        });
        const probe = restartProbe({
          fullUnits: p.capacityUnits * p.activeFraction * p.outputMultiplier,
          labourCost: p.labourCost,
          runningSiteCost: p.otherOperatingCost - idleUpkeep(p),
          inputs: p.inputs.map((recipe) => {
            const clearingUnitPrice =
              input.clearingPriceByLane?.[laneKeyOf(recipe.commodity, recipe.book)];
            return {
              unitsPerOutput: recipe.unitsPerOutput,
              maximumUnitPrice: recipe.maximumUnitPrice,
              ...(clearingUnitPrice != null ? { clearingUnitPrice } : {}),
              stockUnits: p.inputStock
                .filter((s) => s.commodity === recipe.commodity)
                .reduce((n, s) => n + s.units, 0),
            };
          }),
          outputs,
          priorFailures: p.restartProbeFailures,
        });
        if (!probe) continue;
        probeShare.set(p.id, probe.runShare);
        salesAdvance.set(p.accountId, (salesAdvance.get(p.accountId) ?? 0) + probe.advance);
      }
    }
  }
  const shareOf = (p: ProductionPlan) =>
    probeShare.get(p.id) ?? plantShare.get(p.id) ?? runShare.get(p.accountId) ?? 1;
  // Wages and site running costs follow the run the company can fund; idle
  // capacity keeps its cold upkeep.
  plans = plans.map((p) => {
    const share = shareOf(p);
    if (share >= 1) return p;
    const idle = idleUpkeep(p);
    return {
      ...p,
      labourCost: p.labourCost * share,
      otherOperatingCost: idle + (p.otherOperatingCost - idle) * share,
    };
  });
  bills.clear();
  for (const p of plans)
    bills.set(p.accountId, (bills.get(p.accountId) ?? 0) + p.labourCost + p.otherOperatingCost);
  const funding = new Map(
    [...bills].map(([id, bill]) => {
      const payable = Math.max(0, cash.get(id)! - (inputReserve.get(id) ?? 0));
      return [id, bill > 0 ? Math.min(1, payable / bill) : 1];
    })
  );
  // Wages and site bills a sales-advance company could not pay from cash at
  // the open. Its sales pay them before close; what they cannot stays owed.
  const deferredBills = new Map<string, number>();
  const credits = new Map<string, number>();
  for (const p of plans) {
    const fraction = funding.get(p.accountId)!;
    const labour = p.labourCost * fraction,
      operating = p.otherOperatingCost * fraction;
    cash.set(p.accountId, Math.max(0, cash.get(p.accountId)! - labour - operating));
    credits.set(
      p.labourRecipientAccountId,
      (credits.get(p.labourRecipientAccountId) ?? 0) + labour
    );
    credits.set(
      p.operatingRecipientAccountId,
      (credits.get(p.operatingRecipientAccountId) ?? 0) + operating
    );
    const owed = Math.max(0, p.labourCost - labour) + Math.max(0, p.otherOperatingCost - operating);
    pendingDueByAccount.set(p.accountId, (pendingDueByAccount.get(p.accountId) ?? 0) + owed);
    if (inputReserve.has(p.accountId) || salesAdvance.has(p.accountId))
      creditDrawn.set(p.accountId, (creditDrawn.get(p.accountId) ?? 0) + owed);
    if (salesAdvance.has(p.accountId))
      deferredBills.set(p.accountId, (deferredBills.get(p.accountId) ?? 0) + owed);
    payments.set(p.id, {
      labour,
      operating,
      arrears: Math.max(0, p.labourCost - labour) + Math.max(0, p.otherOperatingCost - operating),
    });
  }
  // Paid wages are actual income, not an invented household demand multiplier.
  for (const [id, amount] of credits) cash.set(id, cash.get(id)! + amount);
  reserveUnpaidCash();
  // The rest of the advance buys inputs on intra-turn credit, settled from the
  // run's sales in the clearing. A company whose sales fall short has its line
  // cut until it closes with cash (settleWithinCredit), never below zero.
  const inputCredit: Record<string, number> = {};
  const excludedBuyers = new Set(input.excludedBuyerAccounts ?? []);
  for (const [id, amount] of salesAdvance) {
    const line = Math.max(0, amount - (deferredBills.get(id) ?? 0));
    if (line > 0 && !excludedBuyers.has(id)) inputCredit[id] = line;
  }
  const buying = (orders: readonly PurchaseOrder[]) =>
    excludedBuyers.size > 0 ? orders.filter((o) => !excludedBuyers.has(o.accountId)) : orders;
  // The cash a household's basket budget is read from (householdSpendRules).
  const householdBudgetCash = (household: { accountId: string; spendFraction: number }) => {
    const held = cash.get(household.accountId)!;
    return input.householdIncomeSpend
      ? householdSpendBase({
          cash: held,
          income: credits.get(household.accountId) ?? 0,
          spendFraction: household.spendFraction,
          savingsDrawShare: input.householdIncomeSpend.savingsDrawShare,
        })
      : held;
  };
  const householdIds = new Set<string>();
  let consumerOrders = [...(input.externalOrders ?? [])];
  // Stores resell goods to the households of their own state. Capacity is what
  // a state's stores could resell at a full run; the share of the store-routed
  // demand it covers is fixed from the opening budgets, and the rest is bought
  // direct from producers.
  const storeMarkup = input.storeMarkup;
  const storeRunUnitsByState = new Map<string, number>();
  const storeCapacityByState = new Map<string, number>();
  const storeSites: {
    storeId: string;
    accountId: string;
    stateId: string;
    capacityValue: number;
  }[] = [];
  if (storeMarkup != null)
    for (const p of plans) {
      if (!p.store || !p.stateId) continue;
      const capacityValue =
        p.capacityUnits * p.activeFraction * p.outputMultiplier * p.store.resaleValuePerRunUnit;
      if (!(capacityValue > 0)) continue;
      storeSites.push({ storeId: p.id, accountId: p.accountId, stateId: p.stateId, capacityValue });
      storeRunUnitsByState.set(
        p.stateId,
        (storeRunUnitsByState.get(p.stateId) ?? 0) +
          p.capacityUnits * p.activeFraction * p.outputMultiplier
      );
      storeCapacityByState.set(
        p.stateId,
        (storeCapacityByState.get(p.stateId) ?? 0) + capacityValue
      );
    }
  const storeCoverageByState: Record<string, StoreCoverageRow> = {};
  if (storeMarkup != null) {
    const routedDemand = new Map<string, number>();
    for (const household of input.households ?? []) {
      if (!household.stateId) continue;
      const total = household.products.reduce((n, pr) => n + Math.max(0, pr.weight), 0);
      if (!(total > 0)) continue;
      // What the routed share will actually spend: an order buys at the clearing
      // price, under its ceiling, so the last clearing over the ceiling is the
      // share of its budget it spends. Coverage on the raw budget would leave a
      // full store's capacity unused.
      const routedWeight = household.products.reduce((n, pr) => {
        const clearing = input.clearingPriceByLane?.[laneKeyOf(pr.commodity, pr.book)];
        const spent =
          clearing != null && clearing > 0 && pr.maximumUnitPrice > 0
            ? Math.min(1, clearing / pr.maximumUnitPrice)
            : 1;
        return n + Math.max(0, pr.weight) * storeRoutedShare(pr.commodity) * spent;
      }, 0);
      routedDemand.set(
        household.stateId,
        (routedDemand.get(household.stateId) ?? 0) +
          householdBudgetCash(household) * household.spendFraction * (routedWeight / total)
      );
    }
    for (const [stateId, routedDemandValue] of routedDemand) {
      const capacityValue = storeCapacityByState.get(stateId) ?? 0;
      storeCoverageByState[stateId] = {
        capacityValue,
        runUnits: storeRunUnitsByState.get(stateId) ?? 0,
        routedDemandValue,
        coverage: storeCoverage(capacityValue, routedDemandValue),
      };
    }
  }
  const householdOrdersFor = (household: NonNullable<typeof input.households>[number]) =>
    householdPurchaseOrders({
      ...household,
      cash: householdBudgetCash(household),
      ...(storeMarkup != null && household.stateId
        ? {
            stores: {
              markup: storeMarkup,
              coverage: storeCoverageByState[household.stateId]?.coverage ?? 0,
            },
          }
        : {}),
    });
  for (const household of input.households ?? []) {
    if (householdIds.has(household.accountId) || !cash.has(household.accountId))
      throw new Error("Duplicate or unknown household wallet");
    householdIds.add(household.accountId);
    consumerOrders.push(...householdOrdersFor(household));
  }
  // Unmet local healthcare demand may buy from neighbouring states (stateServiceSpillRules).
  markStateServiceSpill(consumerOrders);
  const orders = [...consumerOrders];
  const originalCash = new Map(input.accounts.map((a) => [a.id, a.cash]));
  const plannedById = new Map(
    plans.map((p) => [
      p.id,
      p.capacityUnits *
        p.activeFraction *
        p.outputMultiplier *
        shareOf(p) *
        // A run on credit or on its own sales is fully staffed: what cash did
        // not pay is owed until the sales pay it.
        (inputReserve.has(p.accountId) || salesAdvance.has(p.accountId)
          ? 1
          : (funding.get(p.accountId) ?? 1)),
    ])
  );
  // Physical maximum per plant, before the feasibility pre-pass picks a start.
  const physicalMaximum = new Map(plannedById);
  // Find a physically feasible mix before buyers reserve inputs. Otherwise an
  // early final producer can take the energy needed by the steel supplier that
  // makes its own inputs, and a greedy shrink pass strands the entire cycle.
  // Each segment ends when one owned input is exhausted. Its marginal input
  // requirement is constant. This retains partial batches without ever treating
  // private purchased stock as a shared commodity endowment.
  const {
    inputOrders,
    orderIdsForInput: buildOrderIdsForInput,
    internalAccountingAccounts,
    minorByPlan,
    proposedById,
    askBrackets,
    costPlusAsks,
  } = buildProducerInputOrders({
    plans,
    plannedById,
    input,
    countryOfProducer,
    orders,
    cash,
    inputCredit,
    offers,
  });
  const postedOffers = new Map(offers.map((o) => [o.id, o]));
  // Posted prices are fixed from here, so one landed-price gate serves every pass.
  const landedGate = input.importTariffs ? landedPriceGate(offers, input.importTariffs) : null;
  // Units each household order gained from spillover; measurement only.
  let spilloverUnits = new Map<string, number>();
  let trialRuns = 0; // timing only
  // The wider economy's seller: on its own book, a last resort for what real
  // sellers left unmet in every trial, so plants plan with it (wideEconomyRules).
  const skipWide = input.electricityNetwork ? (c: string) => c === "energy" : undefined;
  const wideOffers = wideEconomyFallbackOffers(input.residualOffers ?? [], skipWide);
  const wideBoostOffers = wideEconomyFallbackOffers(input.residualBoostOffers ?? [], skipWide);
  const wideExportTo = new Set(input.residualExportBuyers ?? []);
  // Plant inputs fall back on the base share only; final buyers and exports
  // may also take a short lane's extra units. Input order ids, prices and
  // routes are fixed for the turn (only units change per trial), so both
  // landed-price gating and wide-economy fallback lists are computed once per
  // input order id instead of rebuilt on every trial.
  const seedInputOrders = orders.slice(consumerOrders.length);
  const inputIds = new Set(seedInputOrders.map((o) => o.id));
  const finalBuyerFallback = new WeakMap<PurchaseOrder, PurchaseOrder>();
  const plantInputFallbackById = new Map<string, readonly string[] | undefined>();
  const withWideFallback = (orders: readonly PurchaseOrder[]) => {
    if (wideOffers.length + wideBoostOffers.length === 0) return [...orders];
    const plantInputs: PurchaseOrder[] = [];
    const others: PurchaseOrder[] = [];
    const unseenOthers: PurchaseOrder[] = [];
    const unseenPlants: PurchaseOrder[] = [];
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      if (inputIds.has(o.id)) {
        plantInputs.push(o);
        if (!plantInputFallbackById.has(o.id)) unseenPlants.push(o);
      } else {
        others.push(o);
        if (!finalBuyerFallback.has(o)) unseenOthers.push(o);
      }
    }
    if (unseenOthers.length > 0) {
      const mapped = withWideEconomyFallback(
        unseenOthers,
        [...wideOffers, ...wideBoostOffers],
        laneKeyOf,
        wideExportTo
      );
      for (let i = 0; i < unseenOthers.length; i++) {
        const o = mapped[i];
        finalBuyerFallback.set(
          unseenOthers[i],
          o.fallbackOfferIds ? { ...o, fallbackCashOnly: true } : o
        );
      }
    }
    if (unseenPlants.length > 0) {
      const mapped = withWideEconomyFallback(unseenPlants, wideOffers, laneKeyOf);
      for (let i = 0; i < unseenPlants.length; i++) {
        plantInputFallbackById.set(unseenPlants[i].id, mapped[i].fallbackOfferIds);
      }
    }
    const out: PurchaseOrder[] = new Array(others.length + plantInputs.length);
    let w = 0;
    for (let i = 0; i < others.length; i++) out[w++] = finalBuyerFallback.get(others[i])!;
    for (let i = 0; i < plantInputs.length; i++) {
      const o = plantInputs[i];
      const fb = plantInputFallbackById.get(o.id);
      out[w++] = fb ? { ...o, fallbackOfferIds: fb } : o;
    }
    return out;
  };
  // The landed-price gate depends only on the order's fixed route/price fields,
  // so final buyers reuse the gated object and plant inputs reuse eligibleOfferIds by id.
  const gated = new WeakMap<PurchaseOrder, PurchaseOrder>();
  const gatedEligibleByInputId = new Map<string, readonly string[] | undefined>();
  const gateOrders = (orders: readonly PurchaseOrder[]) => {
    if (!landedGate) return [...orders];
    const unseenRef: PurchaseOrder[] = [];
    const unseenInput: PurchaseOrder[] = [];
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      if (inputIds.has(o.id)) {
        if (!gatedEligibleByInputId.has(o.id)) unseenInput.push(o);
      } else if (!gated.has(o)) {
        unseenRef.push(o);
      }
    }
    if (unseenRef.length > 0) {
      const mapped = landedGate(unseenRef);
      for (let i = 0; i < unseenRef.length; i++) gated.set(unseenRef[i], mapped[i]);
    }
    if (unseenInput.length > 0) {
      const mapped = landedGate(unseenInput);
      for (let i = 0; i < unseenInput.length; i++) {
        gatedEligibleByInputId.set(unseenInput[i].id, mapped[i].eligibleOfferIds);
      }
    }
    const out: PurchaseOrder[] = new Array(orders.length);
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      if (inputIds.has(o.id)) {
        const elig = gatedEligibleByInputId.get(o.id);
        out[i] = elig !== o.eligibleOfferIds ? { ...o, eligibleOfferIds: elig } : o;
      } else {
        out[i] = gated.get(o)!;
      }
    }
    return out;
  };
  // Precompute output offer templates and static external/wide prefix once so
  // each trial updates only `units` without JSON.stringify or stock filtering.
  const staticOffers: ProducerOffer[] = [
    ...(input.externalOffers ?? []),
    ...wideOffers,
    ...wideBoostOffers,
  ];
  const outputOfferTemplates: Array<{
    planId: string;
    unitsPerOutput: number;
    stock: number;
    posted: ProducerOffer;
  }> = [];
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i];
    for (let j = 0; j < p.outputs.length; j++) {
      const output = p.outputs[j];
      let stock = 0;
      for (let k = 0; k < p.outputStock.length; k++) {
        const s = p.outputStock[k];
        if (s.commodity === output.commodity && s.book === output.book) stock += s.units;
      }
      outputOfferTemplates.push({
        planId: p.id,
        unitsPerOutput: output.unitsPerOutput,
        stock,
        posted: offers[(input.externalOffers?.length ?? 0) + outputOfferTemplates.length],
      });
    }
  }
  const compareTrialOrders = (a: PurchaseOrder, b: PurchaseOrder) =>
    (b.priority ?? 0) - (a.priority ?? 0) ||
    Number(!!b.supplierOfferId) - Number(!!a.supplierOfferId) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const preparedBuyerCache = new WeakMap<readonly PurchaseOrder[], PurchaseOrder[]>();
  const prepareBuyerOrders = (buyerOrders: readonly PurchaseOrder[]): PurchaseOrder[] => {
    let cached = preparedBuyerCache.get(buyerOrders);
    if (!cached) {
      cached = withWideFallback(buying(gateOrders(buyerOrders))).sort(compareTrialOrders);
      preparedBuyerCache.set(buyerOrders, cached);
    }
    return cached;
  };
  // Input orders are emitted in the same template order on every trial.
  const sortedInputIndices = seedInputOrders
    .map((_, i) => i)
    .sort((a, b) => compareTrialOrders(seedInputOrders[a], seedInputOrders[b]));
  // Pre-compute static gated/fallback attributes for every input order id once.
  const preparedSeedInputs = markCompetitiveHomeCountryFirst(
    withWideFallback(buying(gateOrders(seedInputOrders))),
    offers
  );
  const preparedInputMeta = indexById(preparedSeedInputs);
  const hasExcludedBuyers = excludedBuyers.size > 0;
  const buildTrialInput = (
    track: boolean,
    buyerOrders: readonly PurchaseOrder[],
    omitReceiptFills: boolean
  ) => {
    const proposedOffers: ProducerOffer[] = new Array(
      staticOffers.length + outputOfferTemplates.length
    );
    let ow = 0;
    for (let i = 0; i < staticOffers.length; i++) proposedOffers[ow++] = staticOffers[i];
    for (let i = 0; i < outputOfferTemplates.length; i++) {
      const t = outputOfferTemplates[i];
      proposedOffers[ow++] = {
        ...t.posted,
        units: t.stock + plannedById.get(t.planId)! * t.unitsPerOutput,
      };
    }
    const preparedBuyers = prepareBuyerOrders(buyerOrders);
    const rawInputs = inputOrders();
    const sortedInputs: PurchaseOrder[] = [];
    for (const index of sortedInputIndices) {
      const o = rawInputs[index];
      if (hasExcludedBuyers && excludedBuyers.has(o.accountId)) continue;
      const meta = preparedInputMeta.get(o.id);
      if (meta) {
        if (meta.eligibleOfferIds !== o.eligibleOfferIds)
          o.eligibleOfferIds = meta.eligibleOfferIds;
        if (meta.fallbackOfferIds !== undefined) o.fallbackOfferIds = meta.fallbackOfferIds;
        if (meta.homeCountryFirst) o.homeCountryFirst = true;
      }
      sortedInputs.push(o);
    }
    const combinedOrders: PurchaseOrder[] = new Array(preparedBuyers.length + sortedInputs.length);
    let bi = 0;
    let ii = 0;
    let cw = 0;
    // Buyers precede inputs on equal keys to preserve stable settlement order.
    while (bi < preparedBuyers.length && ii < sortedInputs.length) {
      combinedOrders[cw++] =
        compareTrialOrders(preparedBuyers[bi], sortedInputs[ii]) <= 0
          ? preparedBuyers[bi++]
          : sortedInputs[ii++];
    }
    while (bi < preparedBuyers.length) combinedOrders[cw++] = preparedBuyers[bi++];
    while (ii < sortedInputs.length) combinedOrders[cw++] = sortedInputs[ii++];
    const accountList: Array<{ id: string; cash: number }> = [];
    for (const [id, value] of cash) accountList.push({ id, cash: value });
    return {
      checkBudget: execution?.checkBudget,
      ...(blockedAccountPairs.size ? { blockedAccountPairs } : {}),
      ...(input.electricityNetwork ? { electricityNetwork: input.electricityNetwork } : {}),
      turn: input.turn,
      accounts: accountList,
      offers: proposedOffers,
      orders: combinedOrders,
      deferWholePurchasesOnOverdraft: true,
      ...(omitReceiptFills ? { omitReceiptFills: true } : {}),
      ...(track ? { trackCountryBooks: true } : {}),
      ...(track && spilloverUnits.size > 0 ? { spilloverUnitsByOrder: spilloverUnits } : {}),
      ...(Object.keys(inputCredit).length > 0 ? { credit: { ...inputCredit } } : {}),
      ...(input.ownSitesFirst ? { ownSitesFirst: true } : {}),
      ...(input.demandCurve ? { demandCurve: input.demandCurve } : {}),
      ...(input.marketFirstAccounts?.length
        ? { marketFirstAccounts: input.marketFirstAccounts }
        : {}),
      ...(input.captiveMarketValue || input.ownSiteValuationCredit
        ? { trackInternalDeliveries: true }
        : {}),
    };
  };
  const usePrepared = canPrepareRustSettleProducerMarket(input);
  let prepared: ReturnType<typeof bindPreparedProductionMarket> | null = null;
  let preparedBuyers: readonly PurchaseOrder[] | undefined;
  let preparedSpillover: ReadonlyMap<string, number> | undefined;
  const reservedUnitsById = new Map(
    input.inputReservations?.map((r) => [
      JSON.stringify([JSON.stringify([r.producerId, "input", r.commodity]), "reservation", r.id]),
      r.units,
    ])
  );
  const preparedFor = (buyerOrders: readonly PurchaseOrder[]) => {
    if (!usePrepared) return null;
    execution?.checkBudget?.();
    const spillover = spilloverUnits.size > 0 ? spilloverUnits : undefined;
    if (preparedBuyers !== buyerOrders || preparedSpillover !== spillover) {
      prepared = null;
      const base = prepareRustSettleProducerMarket(buildTrialInput(true, buyerOrders, false));
      if (base) {
        prepared = bindPreparedProductionMarket(base, {
          cash,
          credit: inputCredit,
          excludedBuyers,
          plannedById,
          plans,
          planInputs: planPlanningInputs,
          reservedUnitsById,
          staticOfferCount: staticOffers.length,
          outputOffers: outputOfferTemplates,
        });
      }
      preparedBuyers = buyerOrders;
      preparedSpillover = spillover;
    }
    return prepared;
  };
  const trial = (track = false, buyerOrders = consumerOrders, omitReceiptFills = false) => {
    trialRuns++;
    const ready = preparedFor(buyerOrders);
    return ready
      ? ready.settleFullPass({ trackCountryBooks: track, omitReceiptFills })
      : settleProducerMarket(buildTrialInput(track, buyerOrders, omitReceiptFills));
  };
  // Short sales cut the credit available to the next pass.
  const cutCredit = (id: string, closingCash: number) => {
    const line = inputCredit[id];
    if (line == null || !(closingCash < 0)) return false;
    const next = Math.max(0, line + closingCash * (1 + 1e-9) - 1e-9);
    if (next > 0) inputCredit[id] = next;
    else delete inputCredit[id];
    return true;
  };
  const cutShortCredit = (settled: ReturnType<typeof settleProducerMarket>) => {
    let cut = false;
    for (const account of settled.accounts) if (cutCredit(account.id, account.cash)) cut = true;
    return cut;
  };
  // Settle at the current plan with every company closing on cash: a line its
  // sales did not cover is cut and the clearing repeated. Without credit no
  // buyer can spend past its cash, so the last resort always closes.
  const settleWithinCredit = (track = false, omitReceiptFills = false) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const settled = trial(track, consumerOrders, omitReceiptFills);
      if (!cutShortCredit(settled)) return settled;
    }
    // Clear any remaining negative accounts' credit lines directly so a tiny
    // multi-hop shortfall chain does not burn 8+ full market clearings.
    const check = trial(track, consumerOrders, omitReceiptFills);
    let anyNegative = false;
    for (const account of check.accounts) {
      if (account.cash < 0 && inputCredit[account.id] != null) {
        delete inputCredit[account.id];
        anyNegative = true;
      }
    }
    if (!anyNegative) return check;
    const afterZero = trial(track, consumerOrders, omitReceiptFills);
    if (!cutShortCredit(afterZero)) return afterZero;
    for (const id of Object.keys(inputCredit)) delete inputCredit[id];
    return trial(track, consumerOrders, omitReceiptFills);
  };
  const passes = input.maximumPlanningPasses ?? 128;
  if (!Number.isSafeInteger(passes) || passes < 1 || passes > 1024)
    throw new Error("Invalid planning-pass limit");
  if (execution && (!Number.isFinite(execution.maximumElapsedMs) || execution.maximumElapsedMs < 0))
    throw new Error("Invalid planning runtime budget");
  const planning: ProducerPlanningDiagnostics = {
    passes: 0,
    maximumPasses: passes,
    converged: false,
    stopReason: "pass_limit",
    siteChanges: [],
  };
  const referenceUnitValues = new Map(
    plans.map((p) => [
      p.id,
      p.outputs.reduce((sum, output) => sum + output.unitsPerOutput * output.referenceUnitPrice, 0),
    ])
  );
  // Make do with short inputs (makeDoRules.ts): each pass reads every input's
  // fill rate at the current plan and sets output from its physical maximum, so
  // shortages settle at a proportional cut instead of compounding to zero.
  // Rises are damped; a run that has not settled keeps its last plan.
  // The pre-pass result is the starting plan: it allocates scarce inputs so
  // supplier cycles stay alive, and a plant it fed never rises above it (a
  // rise would starve that cycle). A plant it zeroed (its inputs net short, or
  // no local supplier) rises toward what make-do allows from its physical
  // maximum.
  const originalPlan = new Map(
    plans.map((p) => {
      const start = plannedById.get(p.id)!;
      return [p.id, start > 0 ? start : physicalMaximum.get(p.id)!] as const;
    })
  );
  // A zeroed plant tries: it orders at its physical maximum on the first pass
  // and settles by fill rate like everyone else.
  for (const p of plans)
    if (!(plannedById.get(p.id)! > 0)) plannedById.set(p.id, physicalMaximum.get(p.id)!);
  clock.lap("economySetupMs");
  // A store sizes its run to the goods households buy through it.
  const storeSiteById = new Map(storeSites.map((s) => [s.storeId, s]));
  const storeResaleRunUnits = (
    costOf?: (id: string) => number | undefined,
    orders = consumerOrders
  ): Map<string, number> => {
    const out = new Map<string, number>();
    if (!costOf || storeSiteById.size === 0) return out;
    const routedByState = new Map<string, number>();
    for (const order of orders)
      if (order.storeRouted && order.stateId)
        routedByState.set(
          order.stateId,
          (routedByState.get(order.stateId) ?? 0) + Math.max(0, costOf(order.id) ?? 0)
        );
    for (const p of plans) {
      const site = storeSiteById.get(p.id);
      const stateCapacity = site ? (storeCapacityByState.get(site.stateId) ?? 0) : 0;
      if (!site || !p.store || !(p.store.resaleValuePerRunUnit > 0) || !(stateCapacity > 0))
        continue;
      const resold = ((routedByState.get(site.stateId) ?? 0) * site.capacityValue) / stateCapacity;
      out.set(p.id, resold / p.store.resaleValuePerRunUnit);
    }
    return out;
  };
  const planningRoutedOrders =
    storeSiteById.size > 0 ? consumerOrders.filter((o) => o.storeRouted && o.stateId) : [];
  const planningBuyers = () =>
    consumerOrders.some((order) => order.wholeUnits)
      ? consumerOrders.map((order) =>
          order.wholeUnits ? { ...order, wholeUnits: undefined } : order
        )
      : consumerOrders;
  let planningBuyerOrders: PurchaseOrder[] | undefined;
  const inputIdsByProducer = new Map<string, Map<string, string[]>>();
  const planPlanningInputs = plans.map((p) => {
    const byCommodity = new Map<string, string[]>();
    inputIdsByProducer.set(p.id, byCommodity);
    return p.inputs.map((recipe) => {
      let stock = 0;
      for (const item of p.inputStock) if (item.commodity === recipe.commodity) stock += item.units;
      const orderIds = buildOrderIdsForInput(p.id, recipe.commodity);
      byCommodity.set(recipe.commodity, orderIds);
      return { ...recipe, stock, orderIds };
    });
  });
  const orderIdsForInput = (id: string, commodity: string) =>
    inputIdsByProducer.get(id)!.get(commodity)!;
  const previousPlanningDeltas = new Float64Array(plans.length);
  const reversalCount = new Uint8Array(plans.length);
  const oscillationBound = new Float64Array(plans.length);
  for (let pass = 0; pass < passes; pass++) {
    const passStarted = performance.now();
    const ready = preparedFor(consumerOrders);
    const passResult = ready?.settlePlanningPass();
    const settled = passResult
      ? undefined
      : trial(false, (planningBuyerOrders ??= planningBuyers()), true);
    if (passResult) trialRuns++;
    clock.lap("planningTrialMs");
    let deliveredOf: (id: string) => number | undefined;
    let costOf: ((id: string) => number | undefined) | undefined;
    let changed = false;
    if (ready && passResult) {
      deliveredOf = (id) => {
        const index = ready.orderIndex(id);
        return index === undefined ? undefined : passResult.deliveredUnits(index);
      };
      costOf = (id) => {
        const index = ready.orderIndex(id);
        return index === undefined ? undefined : passResult.cost(index);
      };
      for (const { id, index } of ready.creditAccounts)
        if (inputCredit[id] != null && cutCredit(id, passResult.accountCash(index))) changed = true;
    } else {
      const bought = new Map<string, number>();
      for (const o of settled!.orders) if (inputIds.has(o.id)) bought.set(o.id, o.deliveredUnits);
      deliveredOf = (id) => bought.get(id);
      if (storeSiteById.size > 0) {
        const results = indexById(settled!.orders);
        costOf = (id) => results.get(id)?.cost;
      }
      changed = cutShortCredit(settled!);
    }
    const storeResale = storeResaleRunUnits(costOf, planningRoutedOrders);
    planning.siteChanges = [];
    for (let pi = 0; pi < plans.length; pi++) {
      const p = plans[pi];
      const previous = plannedById.get(p.id)!;
      const pInputs = planPlanningInputs[pi];
      const fills = new Array<{ unitsPerOutput: number; unitValue: number; fill: number }>(
        pInputs.length
      );
      for (let ri = 0; ri < pInputs.length; ri++) {
        const rec = pInputs[ri];
        let have = rec.stock;
        for (let oi = 0; oi < rec.orderIds.length; oi++) {
          have += deliveredOf(rec.orderIds[oi]) ?? 0;
        }
        const need = previous * rec.unitsPerOutput;
        fills[ri] = {
          unitsPerOutput: rec.unitsPerOutput,
          unitValue: rec.maximumUnitPrice,
          // A plan already at zero ordered nothing; it stays at zero.
          fill: need > 0 ? Math.min(1, have / need) : previous > 0 ? 1 : 0,
        };
      }
      const madeDo = makeDoOutput(originalPlan.get(p.id)!, fills);
      const resale = storeResale.get(p.id);
      const target = resale == null ? madeDo : Math.min(madeDo, resale);
      const previousDelta = previousPlanningDeltas[pi];
      const oscillation = tightenProducerPlanningOscillation(
        target - previous,
        previousDelta,
        reversalCount[pi],
        oscillationBound[pi]
      );
      if (oscillation) {
        reversalCount[pi] = oscillation.reversalCount;
        oscillationBound[pi] = oscillation.oscillationBound;
      }
      const damped = dampProducerPlanningStep(
        previous,
        target,
        previousDelta,
        reversalCount[pi],
        oscillationBound[pi]
      );
      // A plan that has decayed to a negligible share of the original is zero.
      const next = damped < originalPlan.get(p.id)! * 1e-9 ? 0 : damped;
      const siteChange = producerPlanningSiteChange(
        p.id,
        previous,
        next,
        referenceUnitValues.get(p.id)!
      );
      if (siteChange) {
        changed = true;
        planning.siteChanges.push(siteChange);
      }
      const planned = Math.max(0, Math.min(originalPlan.get(p.id)!, next));
      previousPlanningDeltas[pi] = planned - previous;
      plannedById.set(p.id, planned);
    }
    planning.passes = pass + 1;
    clock.lap("planningOtherMs");
    listStageTiming(timings, "planningPassMs", performance.now() - passStarted);
    listStageTiming(timings, "planningPassChangedSites", planning.siteChanges.length);
    const elapsedMs = execution?.elapsedMs() ?? 0;
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0)
      throw new Error("Invalid planning elapsed time");
    const stop = producerPlanningStop({
      changed,
      passes: planning.passes,
      maximumPasses: passes,
      deadlineReached: execution != null && elapsedMs >= execution.maximumElapsedMs,
    });
    if (stop) {
      planning.stopReason = stop;
      planning.converged = stop === "converged";
      break;
    }
  }
  // Bills follow output (owner decision 2026-10-30). Wages and site running
  // costs were sized and paid for the funded run, before short inputs cut it.
  // The plant pays for the share it made; idle capacity keeps its cold upkeep.
  // The unused share goes back to the company before the final clearing, so no
  // household spends wages that were never earned. Cash cuts and productivity
  // are in the funded run already and are billed as before.
  const billedRunShare = new Map<string, number>();
  const billRun = (i: number, p: ProductionPlan) => {
    const maximum = physicalMaximum.get(p.id)!;
    const share = maximum > 0 ? Math.min(1, Math.max(0, plannedById.get(p.id)! / maximum)) : 1;
    const priorShare = billedRunShare.get(p.id) ?? 1;
    if (!(share < priorShare - 1e-12)) return;
    const labourRatio = share / priorShare;
    billedRunShare.set(p.id, share);
    const paid = payments.get(p.id)!;
    const refund = (recipient: string, amount: number) => {
      const taken = Math.min(cash.get(recipient)!, Math.max(0, amount));
      cash.set(recipient, cash.get(recipient)! - taken);
      cash.set(p.accountId, cash.get(p.accountId)! + taken);
      credits.set(recipient, Math.max(0, (credits.get(recipient) ?? 0) - taken));
      return taken;
    };
    const labourArrears = Math.max(0, p.labourCost - paid.labour);
    const labour =
      paid.labour - refund(p.labourRecipientAccountId, paid.labour * (1 - labourRatio));
    const idle =
      p.idleOperatingCost != null
        ? Math.min(p.otherOperatingCost, Math.max(0, finite(p.idleOperatingCost, "idle upkeep")))
        : null;
    const operatingRatio =
      idle != null && p.otherOperatingCost > 0
        ? (idle + (p.otherOperatingCost - idle) * labourRatio) / p.otherOperatingCost
        : 1;
    const operatingArrears = Math.max(0, p.otherOperatingCost - paid.operating);
    const operating =
      paid.operating - refund(p.operatingRecipientAccountId, paid.operating * (1 - operatingRatio));
    const arrearsCut = labourArrears * (1 - labourRatio) + operatingArrears * (1 - operatingRatio);
    pendingDueByAccount.set(
      p.accountId,
      Math.max(0, (pendingDueByAccount.get(p.accountId) ?? 0) - arrearsCut)
    );
    payments.set(p.id, {
      labour,
      operating,
      arrears: paid.arrears - arrearsCut,
    });
    plans[i] = {
      ...p,
      labourCost: labour + labourArrears * labourRatio,
      otherOperatingCost: operating + operatingArrears * operatingRatio,
    };
  };
  for (const [i, p] of plans.entries()) billRun(i, p);
  const rebuildConsumerOrders = () => {
    consumerOrders = [
      ...(input.externalOrders ?? []),
      ...(input.households ?? []).flatMap((household) => householdOrdersFor(household)),
    ];
    markStateServiceSpill(consumerOrders);
  };
  if (billedRunShare.size > 0 && householdIds.size > 0) rebuildConsumerOrders();
  // Clear once more at the settled plan so every sale is backed by what is
  // actually produced (the last pass may have lowered plans after clearing).
  clock.lap("billingMs");
  addStageTiming(timings, "planningTrialRuns", trialRuns);
  const clearFinalMarket = (track: boolean, keepReceipt = true, provisional = false) => {
    spilloverUnits = new Map();
    const hasSpillover = (input.spilloverShare ?? 0) > 0 && householdIds.size > 0;
    const trialsBeforeFinal = trialRuns;
    let creditCut = false;
    // When spillover is enabled, the pre-spillover clearing is replaced if any
    // spillover orders are generated; omit non-wide fills and country-book
    // tracking on the provisional pass (wideEconomySeededFills only reads
    // spillBook fills, which fillLocalOffers always records).
    // During provisional store-reconciliation passes, run one trial + one
    // credit cut so inputCredit and store runs converge together instead of
    // nesting an 8-attempt credit loop inside every store pass.
    let market: ReturnType<typeof settleProducerMarket>;
    if (provisional) {
      market = trial(false, consumerOrders, true);
      if (cutShortCredit(market)) creditCut = true;
      clock.lap("finalClearingMs");
      addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeFinal);
      return { market, spillover: undefined, creditCut };
    }
    market = settleWithinCredit(hasSpillover ? false : track, hasSpillover || !keepReceipt);
    clock.lap("finalClearingMs");
    addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeFinal);
    let spillover: { strandedSpend: number; extraRequested: number; recovered: number } | undefined;
    if (hasSpillover) {
      const maxHouseholdBid = new Map<string, number>();
      for (const o of consumerOrders) {
        if (!householdIds.has(o.accountId) || (o.demandStep && o.demandStep > 0)) continue;
        const lane = laneKeyOf(o.commodity, o.book);
        maxHouseholdBid.set(lane, Math.max(maxHouseholdBid.get(lane) ?? 0, o.maximumUnitPrice));
      }
      const offerInfo = new Map(
        [...(input.externalOffers ?? []), ...offers].map((o) => [
          o.id,
          { lane: laneKeyOf(o.commodity, o.book), unitPrice: o.unitPrice },
        ])
      );
      const unsoldUnits = new Map<string, number>();
      for (const o of market.offers) {
        const info = offerInfo.get(o.id);
        if (!info) continue;
        const maxBid = maxHouseholdBid.get(info.lane);
        if (maxBid == null || !(info.unitPrice <= maxBid)) continue;
        unsoldUnits.set(
          info.lane,
          (unsoldUnits.get(info.lane) ?? 0) + (o.offeredUnits - o.deliveredUnits)
        );
      }
      // What the wider economy's seller filled still counts as stranded here,
      // so spillover moves that spend to real stock first and the seller only
      // gets what is left (its fallback clears after the spillover orders).
      const seeded = wideEconomySeededFills(market.tradeReceipt.fills);
      const first = new Map(
        market.orders.map((o) => {
          const s = seeded.get(o.id);
          return [
            o.id,
            {
              cost: o.cost - (s?.cost ?? 0),
              deliveredUnits: o.deliveredUnits - (s?.units ?? 0),
            },
          ];
        })
      );
      const next = spilloverOrders({
        orders: consumerOrders,
        accounts: householdIds,
        outcomes: first,
        unsoldUnits,
        laneKey: laneKeyOf,
        share: input.spilloverShare as number,
      });
      if (next.stats.extraRequested > 0) {
        const spend = (orders: ReturnType<typeof settleProducerMarket>["orders"]) => {
          const ids = new Set(
            consumerOrders.filter((o) => householdIds.has(o.accountId)).map((o) => o.id)
          );
          return orders.filter((o) => ids.has(o.id)).reduce((sum, o) => sum + o.cost, 0);
        };
        const before = spend(market.orders);
        consumerOrders = next.orders;
        spilloverUnits = next.extraUnits;
        const trialsBeforeSpillover = trialRuns;
        clock.lap("spilloverPrepMs");
        if (provisional) {
          market = trial(false, consumerOrders, true);
          if (cutShortCredit(market)) creditCut = true;
        } else {
          market = settleWithinCredit(track, !keepReceipt);
        }
        clock.lap("spilloverClearingMs");
        addStageTiming(timings, "spilloverTrialRuns", trialRuns - trialsBeforeSpillover);
        spillover = { ...next.stats, recovered: spend(market.orders) - before };
      } else if (!provisional && (track || keepReceipt)) {
        // Rare path: spillover generated zero extra units, so rebuild full
        // receipt and country books for the kept pre-spillover market.
        const trialsBeforeRebuild = trialRuns;
        market = settleWithinCredit(track, !keepReceipt);
        clock.lap("finalClearingMs");
        addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeRebuild);
      }
    }
    return { market, spillover, creditCut };
  };
  const trackCountryBooks = input.trackCountryBooks === true;
  const reconcileStores = billedRunShare.size > 0 && householdIds.size > 0 && storeSites.length > 0;
  const willHaveResidual = (input.residualOrders?.length ?? 0) > 0;
  let hasFullSettlement = !reconcileStores && !willHaveResidual;
  let settlement = clearFinalMarket(
    hasFullSettlement ? trackCountryBooks : false,
    hasFullSettlement,
    reconcileStores
  );
  if (reconcileStores) {
    // Refunding another slice of store wages can lower household sales again.
    // Only reduce runs here so this pass cannot expand their input commitments.
    // Run provisional single-trial passes (without spillover) so store runs
    // and inputCredit converge together, then settle spillover + credit once.
    const maximumStoreAdjustments = 4;
    for (let pass = 0; pass < maximumStoreAdjustments; pass++) {
      const orderResults = indexById(settlement.market.orders);
      const resale = storeResaleRunUnits((id) => orderResults.get(id)?.cost);
      let adjusted = false;
      for (const [i, p] of plans.entries()) {
        const sold = resale.get(p.id);
        const planned = plannedById.get(p.id)!;
        if (sold == null || !storeRunNeedsReduction(planned, sold)) continue;
        plannedById.set(p.id, sold);
        billRun(i, p);
        adjusted = true;
      }
      if (!adjusted) break;
      rebuildConsumerOrders();
      settlement = clearFinalMarket(false, false, true);
      hasFullSettlement = false;
    }
    // Now run full final clearing + spillover once on the converged store plans.
    rebuildConsumerOrders();
    settlement = clearFinalMarket(false, false, false);
    hasFullSettlement = false;
  }
  let market = settlement.market;
  let { spillover } = settlement;
  // Residual buyers use stock left by real buyers. Retail runs and wages
  // depend on real purchases, so settle residual demand after those runs reconcile.
  const wideBuyers = residualWideEconomyBuyers({
    buyerLines: input.residualOrders ?? [],
    plantOffers: offers,
    offerResults: indexById(market.offers),
    laneKey: laneKeyOf,
    ...(skipWide ? { skip: skipWide } : {}),
  });
  if (wideBuyers.length > 0) {
    consumerOrders = [...consumerOrders, ...wideBuyers];
    const trialsBeforeResidual = trialRuns;
    market = settleWithinCredit(trackCountryBooks);
    clock.lap("residualClearingMs");
    addStageTiming(timings, "residualTrialRuns", trialRuns - trialsBeforeResidual);
  } else if (!hasFullSettlement) {
    // No residual clearing replaced the provisional settlement, so build the
    // full receipt and country books once on the converged store plans.
    rebuildConsumerOrders();
    settlement = clearFinalMarket(trackCountryBooks, true);
    market = settlement.market;
    spillover = settlement.spillover;
  }
  const wideSellers = [...wideOffers, ...wideBoostOffers];
  market = withWideEconomyFills(market, wideSellers);
  const wideSales = wideSellers.length > 0 ? wideEconomySales(market, wideSellers) : [];
  const orderResults =
    market.countryBooks || storeMarkup != null ? indexById(market.orders) : undefined;
  let finalInputs: PurchaseOrder[] | undefined;
  // Who every unit of the country books came from and went to.
  const attribution = market.countryBooks
    ? attributeCountryBooks({
        orders: market.tradeReceipt.orders,
        offers: market.tradeReceipt.offers,
        orderResults: orderResults!,
        offerResults: indexById(market.offers),
        kindOf: marketAccountKind,
      })
    : null;
  const results: ProducerOperatingResult[] = [];
  const cashChanges = new ProducerCashChanges(input.accounts.map((account) => account.id));
  for (const payment of prior.payments)
    cashChanges.transfer(payment.debtorAccountId, payment.creditorAccountId, payment.amount);
  const sellerById = indexById(market.tradeReceipt.offers);
  const buyerById = indexById(market.tradeReceipt.orders);
  for (const offer of market.offers)
    cashChanges.add(sellerById.get(offer.id)!.accountId, offer.revenue);
  for (const order of market.orders)
    cashChanges.add(buyerById.get(order.id)!.accountId, -order.cost);
  clock.lap("attributionMs");
  const { closingAccounts } = buildProducerOperatingResults({
    market,
    input,
    postedOffers,
    askBrackets,
    costPlusAsks,
    plans,
    internalAccountingAccounts,
    physicalMaximum,
    storeResale: storeResaleRunUnits((id) => orderResults?.get(id)?.cost),
    orderIdsForInput,
    payments,
    salesAdvance,
    plannedById,
    minorByPlan,
    closingPayables,
    carryLoss,
    oldBillsPaidByProducer,
    oldBillsRemainingByProducer,
    probeShare,
    results,
    proposedById,
    billedRunShare,
    shareOf,
    inputReserve,
    funding,
    creditAccounts,
    heldForPayables,
    originalCash,
    inputOrders: () => (finalInputs ??= inputOrders()),
    cashChanges,
  });
  for (const plan of plans) {
    const paid = payments.get(plan.id)!;
    cashChanges.transfer(plan.accountId, plan.labourRecipientAccountId, paid.labour);
    cashChanges.transfer(plan.accountId, plan.operatingRecipientAccountId, paid.operating);
  }
  const storeSales =
    storeMarkup != null && (storeSites.length > 0 || householdIds.size > 0)
      ? settleStoreSales({
          markup: storeMarkup,
          orders: consumerOrders,
          results: orderResults!,
          householdAccountIds: householdIds,
          stores: storeSites,
          coverageByState: storeCoverageByState,
        })
      : undefined;
  for (const t of storeSales?.transfers ?? [])
    cashChanges.transfer(t.fromAccountId, t.toAccountId, t.amount);
  // A store's turn: the markup is its revenue, the goods it resold are its
  // throughput. Wholesale value is bought by the household at the producer's
  // price, so it adds nothing to the store's own cash or profit.
  if (storeSales?.stores?.length) {
    const resultById = new Map(results.map((r) => [r.id, r]));
    const planById = new Map(plans.map((p) => [p.id, p]));
    for (const row of storeSales.stores) {
      const result = resultById.get(row.storeId);
      const plan = planById.get(row.storeId);
      if (!result || !plan?.store) continue;
      const runUnits = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
      const soldRunUnits =
        plan.store.resaleValuePerRunUnit > 0
          ? Math.min(runUnits, row.goodsBoughtWholesale / plan.store.resaleValuePerRunUnit)
          : 0;
      result.store = {
        goodsBoughtWholesale: row.goodsBoughtWholesale,
        markupEarned: row.markupEarned,
        wholesaleByCommodity: row.wholesaleByCommodity,
      };
      result.offeredUnits = runUnits;
      result.soldUnits = soldRunUnits;
      result.deliveredUnits = soldRunUnits;
      result.revenue += row.markupEarned;
      result.profit += row.markupEarned;
      result.cashFlow += row.markupEarned;
    }
  }
  const movements = cashChanges.rows();
  clock.lap("resultsMs");
  return {
    accounts: closingProducerCash(input.accounts, movements, closingAccounts),
    cashChanges: movements,
    payables: [...closingPayables.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    ),
    payablePayments: prior.payments,
    producers: results,
    planning,
    tradeReceipt: market.tradeReceipt,
    ...(market.electricity ? { electricity: market.electricity } : {}),
    prices: market.prices,
    ...(spillover ? { spillover } : {}),
    ...(market.countryBooks ? { countryBooks: market.countryBooks } : {}),
    ...(market.regionalBooks ? { regionalBooks: market.regionalBooks } : {}),
    ...(attribution
      ? {
          countryBookAttribution: withCarriedStock(
            attribution.books,
            carriedStockByBook(results, (id) => countryOfProducer?.(id))
          ),
          companyBooks: attribution.companies,
        }
      : {}),
    ...(wideSales.length > 0 ? { wideEconomySales: wideSales } : {}),
    ...(storeSales ? { storeSales } : {}),
    orderOutcomes: productionOrderOutcomes(
      hasExcludedBuyers
        ? [...consumerOrders, ...(finalInputs ?? inputOrders())]
        : market.tradeReceipt.orders,
      market.orders,
      spilloverUnits
    ),
  };
}
