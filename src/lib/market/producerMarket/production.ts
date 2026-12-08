import { markTrustedPlainRows, MAX_INLINE_RECEIPT_ROWS } from "./receiptPlainRows";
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
import {
  buildOutputOfferTemplates,
  buildPlanningTables,
  createPlanningSiteCache,
  indexSpilloverDemand,
  planningMakeDoOutput,
  planningStoreResale,
  planningBuyers,
  mergeTrialOrders,
  updatePlanningPlan,
  storeResaleRunUnits as calculateStoreResaleRunUnits,
} from "./planningTables";
import type {
  ProducerEconomyInput,
  ProducerEconomyResult,
  ProducerPlanningExecution,
} from "./productionTypes";
import { producerPlanningStop, type ProducerPlanningDiagnostics } from "./planningRules";
import { spilloverOrders } from "./spilloverRules";
import { spilloverOrderOutcomes } from "./productionSpillover";
import {
  residualWideEconomyBuyers,
  wideEconomyFallbackOffers,
  wideEconomyFallbackOrder,
  wideEconomySales,
  withWideEconomyFills,
} from "./wideEconomyRules";
import { markCompetitiveHomeCountryFirst } from "./publicHomeFirstRules";
import { laneKeyOf } from "./laneKey";
import { householdSpendBase } from "./householdSpendRules";
import { expectedInputUnitPrice, salesFundedPlantShares } from "./salesAdvanceRules";
import { restartProbe, RESTART_PROBE_RUN_SHARE } from "./restartProbeRules";
import {
  addStageTiming,
  listStageTiming,
  recordPlanningPass,
  stageClock,
  type StageTimings,
} from "./stageTimings";
import { landedPriceOrderGate } from "./tariffRules";
import {
  buildProducerInputOrders,
  inputOrderId,
  inputReservationId,
} from "./productionInputOrders";
import { buildProducerOperatingResults } from "./productionResults";
import { settlePreparedCompactWithinCredit, settleWithinProducerCredit } from "./creditClearing";
import {
  closePlanningCreditAndCheckSites,
  cutShortCreditAccounts,
  planningCreditCutter,
} from "./planningCreditClosure";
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
  patchDirtyConsumerOrders,
  indexHouseholdOrderPositions,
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
  const setupClock = stageClock(timings);
  if (timings) timings.preparedRebuilds = 0;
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
    const key = `${payment.debtorAccountId}\0${payment.producerId}`;
    oldBillsPaidByProducer.set(key, (oldBillsPaidByProducer.get(key) ?? 0) + payment.amount);
  }
  for (const claim of prior.payables) {
    const key = `${claim.debtorAccountId}\0${claim.producerId}`;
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
  const { fixedBills, variableNeed } = producerRunBudget(plans);
  const expectedInputPrice = (recipe: ProductionPlan["inputs"][number]) =>
    expectedInputUnitPrice(
      recipe.maximumUnitPrice,
      input.clearingPriceByLane?.[laneKeyOf(recipe.commodity, recipe.book)]
    );
  const plantRun = (p: ProductionPlan) => {
    const full = p.capacityUnits * p.activeFraction * p.outputMultiplier;
    let need = p.labourCost + (p.otherOperatingCost - idleUpkeep(p));
    let expectedNeed = need;
    for (const recipe of p.inputs) {
      let stock = 0;
      for (const item of p.inputStock) if (item.commodity === recipe.commodity) stock += item.units;
      const units = Math.max(0, full * recipe.unitsPerOutput - stock);
      need += units * recipe.maximumUnitPrice;
      if (input.salesAdvanceAtClearing) expectedNeed += units * expectedInputPrice(recipe);
    }
    return {
      need: finite(need, "run budget"),
      ...(input.salesAdvanceAtClearing ? { expectedNeed: finite(expectedNeed, "run budget") } : {}),
      expectedRevenue: (p.expectedUnitRevenue ?? 0) > 0 ? full * p.expectedUnitRevenue! : 0,
    };
  };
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
  const salesAdvance = new Map<string, number>();
  const plantShare = new Map<string, number>();
  const runShare = new Map(
    [...bills.keys()].map((id) => {
      const need = variableNeed.get(id) ?? 0;
      const free = Math.max(0, cash.get(id)! - (fixedBills.get(id) ?? 0));
      const cashOnly = need > 0 ? Math.min(1, free / need) : 1;
      if (cashOnly >= 1) return [id, cashOnly];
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
  for (const [id, amount] of credits) cash.set(id, cash.get(id)! + amount);
  reserveUnpaidCash();
  const inputCredit: Record<string, number> = {};
  const excludedBuyers = new Set(input.excludedBuyerAccounts ?? []);
  for (const [id, amount] of salesAdvance) {
    const line = Math.max(0, amount - (deferredBills.get(id) ?? 0));
    if (line > 0 && !excludedBuyers.has(id)) inputCredit[id] = line;
  }
  const buying = (orders: readonly PurchaseOrder[]) =>
    excludedBuyers.size > 0 ? orders.filter((o) => !excludedBuyers.has(o.accountId)) : orders;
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
  markStateServiceSpill(consumerOrders);
  const householdsById = new Map(
    (input.households ?? []).map((household) => [household.accountId, household])
  );
  let householdOrderPositions = indexHouseholdOrderPositions(consumerOrders, householdIds);
  setupClock.lap("setupPayablesHouseholdsMs");
  const orders = [...consumerOrders];
  const originalCash = new Map(input.accounts.map((a) => [a.id, a.cash]));
  const plannedById = new Map(
    plans.map((p) => [
      p.id,
      p.capacityUnits *
        p.activeFraction *
        p.outputMultiplier *
        shareOf(p) *
        (inputReserve.has(p.accountId) || salesAdvance.has(p.accountId)
          ? 1
          : (funding.get(p.accountId) ?? 1)),
    ])
  );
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
    inputOrderRows,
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
  setupClock.lap("setupInputOrdersMs");
  const postedOffers = new Map(offers.map((o) => [o.id, o]));
  const landedGate = input.importTariffs ? landedPriceOrderGate(offers, input.importTariffs) : null;
  let spilloverUnits = new Map<string, number>();
  let trialRuns = 0; // timing only
  const skipWide = input.electricityNetwork ? (c: string) => c === "energy" : undefined;
  const wideOffers = wideEconomyFallbackOffers(input.residualOffers ?? [], skipWide);
  const wideBoostOffers = wideEconomyFallbackOffers(input.residualBoostOffers ?? [], skipWide);
  const wideExportTo = new Set(input.residualExportBuyers ?? []);
  // Plants fall back on the base share. Final buyers can also take a short lane's extra units.
  // Trial orders reuse the landed-price and wide-economy routes for their fixed order ids.
  const seedInputOrders = orders.slice(consumerOrders.length);
  const inputIds = new Set(seedInputOrders.map((o) => o.id));
  const hasWideFallback = wideOffers.length + wideBoostOffers.length > 0;
  const routeBuyer = wideEconomyFallbackOrder(
    [...wideOffers, ...wideBoostOffers],
    laneKeyOf,
    wideExportTo
  );
  const routePlant = wideEconomyFallbackOrder(wideOffers, laneKeyOf);
  const buyerRoutes = new Map<
    string,
    {
      gated: PurchaseOrder;
      first?: PurchaseOrder;
      fallback?: PurchaseOrder;
    }
  >();
  const plantRoutes = new Map<
    string,
    {
      eligible: PurchaseOrder["eligibleOfferIds"];
      fallback?: PurchaseOrder["fallbackOfferIds"];
      routed?: true;
    }
  >();
  const routeOrders = (orders: readonly PurchaseOrder[]) => {
    const buyers: PurchaseOrder[] = [];
    const plants: PurchaseOrder[] = [];
    for (const order of orders) {
      if (inputIds.has(order.id)) {
        let route = plantRoutes.get(order.id);
        if (!route) {
          route = {
            eligible: (landedGate?.(order) ?? order).eligibleOfferIds,
            fallback: undefined,
          };
          plantRoutes.set(order.id, route);
        }
        let current =
          landedGate && route.eligible !== order.eligibleOfferIds
            ? { ...order, eligibleOfferIds: route.eligible }
            : order;
        if (excludedBuyers.has(current.accountId)) continue;
        if (hasWideFallback) {
          if (!route.routed) {
            route.fallback = routePlant(current).fallbackOfferIds;
            route.routed = true;
          }
          if (route.fallback && route.fallback !== current.fallbackOfferIds)
            current = { ...current, fallbackOfferIds: route.fallback };
        }
        (hasWideFallback ? plants : buyers).push(current);
      } else {
        let route = buyerRoutes.get(order.id);
        if (!route) {
          route = { gated: landedGate?.(order) ?? order };
          buyerRoutes.set(order.id, route);
        }
        const { gated } = route;
        const current =
          !landedGate ||
          (Object.is(gated.units, order.units) &&
            (order.maximumSpend === undefined ||
              Object.is(gated.maximumSpend, order.maximumSpend)) &&
            (!order.spendGroup || gated.spendGroup === order.spendGroup))
            ? landedGate
              ? gated
              : order
            : {
                ...gated,
                units: order.units,
                ...(order.maximumSpend !== undefined ? { maximumSpend: order.maximumSpend } : {}),
                ...(order.spendGroup ? { spendGroup: order.spendGroup } : {}),
              };
        if (excludedBuyers.has(current.accountId)) continue;
        if (!hasWideFallback) {
          buyers.push(current);
          continue;
        }
        if (!route.fallback) {
          const fallback = routeBuyer(current);
          route.first = current;
          route.fallback =
            fallback.fallbackOfferIds && !fallback.fallbackCashOnly
              ? { ...fallback, fallbackCashOnly: true }
              : fallback;
        }
        buyers.push(
          current === route.first && route.fallback === route.first
            ? current
            : { ...route.fallback, ...current }
        );
      }
    }
    return buyers.concat(plants);
  };
  const staticOffers: ProducerOffer[] = [
    ...(input.externalOffers ?? []),
    ...wideOffers,
    ...wideBoostOffers,
  ];
  const outputOfferTemplates = buildOutputOfferTemplates(
    plans,
    offers,
    input.externalOffers?.length ?? 0
  );
  const compareTrialOrders = (a: PurchaseOrder, b: PurchaseOrder) =>
    (b.priority ?? 0) - (a.priority ?? 0) ||
    Number(!!b.supplierOfferId) - Number(!!a.supplierOfferId) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const preparedBuyerCache = new WeakMap<readonly PurchaseOrder[], PurchaseOrder[]>();
  const prepareBuyerOrders = (buyerOrders: readonly PurchaseOrder[]): PurchaseOrder[] => {
    let cached = preparedBuyerCache.get(buyerOrders);
    if (!cached) {
      cached = routeOrders(buyerOrders).sort(compareTrialOrders);
      preparedBuyerCache.set(buyerOrders, cached);
    }
    return cached;
  };
  const sortedInputIndices = seedInputOrders
    .map((_, i) => i)
    .sort((a, b) => compareTrialOrders(seedInputOrders[a], seedInputOrders[b]));
  const preparedSeedInputs = markCompetitiveHomeCountryFirst(routeOrders(seedInputOrders), offers);
  const preparedInputMeta = indexById(preparedSeedInputs);
  const usePrepared = canPrepareRustSettleProducerMarket(input);
  if (usePrepared) prepareBuyerOrders(consumerOrders);
  setupClock.lap("setupGateWideSortMs");
  const hasExcludedBuyers = excludedBuyers.size > 0;
  const buildTrialInput = (
    track: boolean,
    buyerOrders: readonly PurchaseOrder[],
    omitReceiptFills: boolean,
    residualTemplates?: readonly PurchaseOrder[]
  ) => {
    const offerCount = staticOffers.length + outputOfferTemplates.length;
    const proposedOffers = new Array<ProducerOffer>(offerCount);
    let ow = 0;
    for (const offer of staticOffers) proposedOffers[ow++] = offer;
    for (let i = 0; i < outputOfferTemplates.length; i++) {
      const t = outputOfferTemplates[i];
      proposedOffers[ow++] = {
        ...t.posted,
        units: t.stock + plannedById.get(t.planId)! * t.unitsPerOutput,
      };
    }
    const buyers = prepareBuyerOrders(buyerOrders);
    const preparedBuyers = residualTemplates?.length
      ? mergeTrialOrders(buyers, prepareBuyerOrders(residualTemplates), compareTrialOrders)
      : buyers;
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
    const combinedOrders = mergeTrialOrders(preparedBuyers, sortedInputs, compareTrialOrders);
    const accountList = Array.from(cash, ([id, value]) => ({ id, cash: value }));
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
  const preparedRef: { current: ReturnType<typeof bindPreparedProductionMarket> | null } = {
    current: null,
  };
  const dirtyPlanIds = new Set<string>();
  const dirtyCreditIds = new Set<string>();
  try {
    let preparedBuyers: readonly PurchaseOrder[] | undefined;
    const reservedUnitsById = new Map(
      input.inputReservations?.map((r) => [
        inputReservationId(inputOrderId(r.producerId, r.commodity), r.id),
        r.units,
      ])
    );
    const preparedFor = (buyerOrders: readonly PurchaseOrder[]) => {
      if (!usePrepared) return null;
      execution?.checkBudget?.();
      if (preparedBuyers !== buyerOrders) {
        if (
          preparedRef.current &&
          preparedRef.current.patchBuyerOrdersIfCompatible(buying(buyerOrders))
        ) {
          preparedBuyers = buyerOrders;
          preparedRef.current.patchSpilloverUnits(spilloverUnits);
          return preparedRef.current;
        }
        if (preparedRef.current) addStageTiming(timings, "preparedRebuilds", 1);
        preparedRef.current?.dispose();
        preparedRef.current = null;
        const residualTemplates = (input.residualOrders ?? [])
          .filter((order) => !skipWide?.(order.commodity))
          .map((order) => ({
            ...order,
            units: 0,
            ...(order.maximumSpend != null ? { maximumSpend: 0 } : {}),
            afterMarket: true,
          }));
        const trialInput = buildTrialInput(true, buyerOrders, false, residualTemplates);
        const base = prepareRustSettleProducerMarket(
          trialInput,
          trialInput.orders.filter((order) => !inputIds.has(order.id)).map((order) => order.id),
          residualTemplates.map((order) => order.id),
          householdIds,
          input.contractPairs
        );
        if (base) {
          try {
            preparedRef.current = bindPreparedProductionMarket(base, {
              cash,
              credit: inputCredit,
              dirtyCreditIds,
              dirtyPlanIds,
              excludedBuyers,
              plannedById,
              plans,
              planInputs: planPlanningInputs,
              reservedUnitsById,
              staticOfferCount: staticOffers.length,
              outputOffers: outputOfferTemplates,
            });
          } catch (error) {
            base.dispose();
            throw error;
          }
        }
        preparedBuyers = buyerOrders;
      }
      preparedRef.current?.patchSpilloverUnits(spilloverUnits);
      return preparedRef.current;
    };
    const trial = (track = false, buyerOrders = consumerOrders, omitReceiptFills = false) => {
      trialRuns++;
      const ready = preparedFor(buyerOrders);
      return ready
        ? ready.settleFullPass({ trackCountryBooks: track, omitReceiptFills })
        : settleProducerMarket(buildTrialInput(track, buyerOrders, omitReceiptFills));
    };
    const cutCredit = planningCreditCutter(inputCredit, dirtyCreditIds);
    const finalCutCredit = planningCreditCutter(inputCredit, dirtyCreditIds, 0);
    const settleWithinCredit = <
      Result extends Pick<ReturnType<typeof settleProducerMarket>, "accounts">,
    >(
      fullTrial: () => Result,
      creditLikelyClean: boolean
    ) => {
      const ready = Object.keys(inputCredit).length ? preparedFor(consumerOrders) : null;
      return settleWithinProducerCredit(
        fullTrial,
        ready
          ? () => {
              trialRuns++;
              return { byIndex: ready.creditAccounts, ...ready.settleCreditPass() };
            }
          : undefined,
        inputCredit,
        finalCutCredit,
        { creditLikelyClean, onClearCredit: (id) => dirtyCreditIds.add(id) }
      );
    };
    const fullClearing = (track: boolean, creditLikelyClean: boolean) =>
      settleWithinCredit(() => trial(track), creditLikelyClean);
    const previewClearing = (includeSeededFills: boolean, creditLikelyClean: boolean) => {
      const ready = preparedFor(consumerOrders);
      return ready
        ? settlePreparedCompactWithinCredit(
            ready,
            includeSeededFills,
            creditLikelyClean,
            inputCredit,
            finalCutCredit,
            (id) => dirtyCreditIds.add(id),
            () => trialRuns++
          )
        : settleWithinCredit(
            () => trial(false, consumerOrders, !includeSeededFills),
            creditLikelyClean
          );
    };
    const passes = input.maximumPlanningPasses ?? 128;
    if (!Number.isSafeInteger(passes) || passes < 1 || passes > 1024)
      throw new Error("Invalid planning-pass limit");
    if (
      execution &&
      (!Number.isFinite(execution.maximumElapsedMs) || execution.maximumElapsedMs < 0)
    )
      throw new Error("Invalid planning runtime budget");
    const planning: ProducerPlanningDiagnostics = {
      passes: 0,
      maximumPasses: passes,
      converged: false,
      stopReason: "pass_limit",
      siteChanges: [],
    };
    // Make-do starts from the pre-pass plan to preserve scarce-input supplier cycles.
    // Damped rises and proportional cuts let shortages settle without collapsing output.
    const tables = buildPlanningTables({
      plans,
      plannedById,
      physicalMaximum,
      buildOrderIdsForInput,
      inputOrderRows,
      consumerOrders,
      storeSites,
      storeCapacityByState,
    });
    const { planPlanningInputs, orderIdsForInput } = tables;
    const planningSiteCache = createPlanningSiteCache(tables);
    setupClock.lap("setupPlanningTablesMs");
    clock.lap("economySetupMs");
    const bindUnpreparedPlanningTrial = () => {
      const market = buildTrialInput(false, planningBuyers(consumerOrders), true);
      const orderById = indexById(market.orders);
      const patchesByPlan = new Map<string, ((units: number) => void)[]>();
      const patchesFor = (id: string) => {
        let patches = patchesByPlan.get(id);
        if (!patches) patchesByPlan.set(id, (patches = []));
        return patches;
      };
      for (let i = 0; i < outputOfferTemplates.length; i++) {
        const { planId, stock, unitsPerOutput } = outputOfferTemplates[i];
        const offer = market.offers[staticOffers.length + i];
        patchesFor(planId).push((units) => {
          offer.units = stock + units * unitsPerOutput;
        });
      }
      for (let i = 0; i < plans.length; i++) {
        for (const { orderIds, stock, unitsPerOutput } of planPlanningInputs[i]) {
          const order = orderById.get(orderIds[0]);
          if (!order) continue;
          const reserved = orderIds.slice(1).map((id) => ({
            order: orderById.get(id)!,
            units: reservedUnitsById.get(id)!,
          }));
          patchesFor(plans[i].id).push((outputUnits) => {
            const units = Math.max(0, outputUnits * unitsPerOutput - stock);
            order.units = units;
            if (order.quantityGroup) order.quantityGroup.maximumUnits = units;
            for (const row of reserved) row.order.units = Math.min(units, row.units);
          });
        }
      }
      // These rows belong only to planning trials, whose receipts are discarded.
      return () => {
        for (const id of dirtyPlanIds) {
          const units = plannedById.get(id)!;
          for (const patch of patchesByPlan.get(id) ?? []) patch(units);
        }
        dirtyPlanIds.clear();
        trialRuns++;
        return settleProducerMarket({
          ...market,
          credit: Object.keys(inputCredit).length > 0 ? inputCredit : undefined,
        });
      };
    };
    const storeResaleRunUnits = (
      costOf?: (id: string) => number | undefined,
      orders = consumerOrders
    ) =>
      calculateStoreResaleRunUnits({
        plans,
        storeSites,
        storeCapacityByState,
        orders,
        costOf,
      });
    let planningBuyerOrders: PurchaseOrder[] | undefined;
    let unpreparedPlanningTrial: ReturnType<typeof bindUnpreparedPlanningTrial> | undefined;
    const routedCosts = new Float64Array(tables.stateCount);
    const previousPlanningDeltas = new Float64Array(plans.length);
    const reversalCount = new Uint8Array(plans.length);
    const oscillationBound = new Float64Array(plans.length);
    for (let pass = 0; pass < passes; pass++) {
      const passStarted = performance.now();
      const ready = preparedFor(consumerOrders);
      const passResult = ready?.settlePlanningPass();
      const settled = passResult
        ? undefined
        : usePrepared
          ? trial(false, (planningBuyerOrders ??= planningBuyers(consumerOrders)), true)
          : (unpreparedPlanningTrial ??= bindUnpreparedPlanningTrial())();
      if (passResult) trialRuns++;
      clock.lap("planningTrialMs");
      let deliveredOf: (id: string, index: number) => number | undefined;
      let costOf: ((id: string, index: number) => number | undefined) | undefined;
      let changed = false;
      if (ready && passResult) {
        tables.resolveOrderIndices((id) => ready.orderIndex(id));
        deliveredOf = (_id, index) => (index < 0 ? undefined : passResult.deliveredUnits(index));
        costOf = (_id, index) => (index < 0 ? undefined : passResult.cost(index));
        for (const { id, index } of ready.creditAccounts)
          if (inputCredit[id] != null && cutCredit(id, passResult.accountCash(index)))
            changed = true;
      } else {
        const bought = new Map<string, number>();
        for (const o of settled!.orders) if (inputIds.has(o.id)) bought.set(o.id, o.deliveredUnits);
        deliveredOf = (id) => bought.get(id);
        if (storeSites.length > 0) {
          const results = indexById(settled!.orders);
          costOf = (id) => results.get(id)?.cost;
        }
        changed = cutShortCreditAccounts(settled!.accounts, cutCredit);
      }
      planningStoreResale(tables, costOf, routedCosts);
      planning.siteChanges = [];
      for (let pi = 0; pi < plans.length; pi++) {
        const p = plans[pi];
        const previous = tables.planned[pi];
        const stateIndex = tables.storeStateIndices[pi];
        const resale =
          stateIndex < 0
            ? undefined
            : (routedCosts[stateIndex] * tables.storeCapacityValue[pi]) /
              tables.stateCapacityValue[pi] /
              tables.resaleValuePerRunUnit[pi];
        if (planningSiteCache.unchanged(pi, previous, resale, deliveredOf)) continue;
        const madeDo = planningMakeDoOutput(
          tables.origPlan[pi],
          previous,
          tables.planningInputs[pi],
          deliveredOf
        );
        const target = resale == null ? madeDo : Math.min(madeDo, resale);
        if (
          target === previous &&
          previousPlanningDeltas[pi] === 0 &&
          reversalCount[pi] < 2 &&
          (previous === 0 || previous >= tables.origPlan[pi] * 1e-9)
        ) {
          planningSiteCache.markStable(pi);
          continue;
        }
        const planned = updatePlanningPlan(
          tables,
          pi,
          p.id,
          target,
          previousPlanningDeltas,
          reversalCount,
          oscillationBound,
          planning.siteChanges
        );
        if (!Object.is(planned, previous)) {
          plannedById.set(p.id, planned);
          dirtyPlanIds.add(p.id);
        }
      }
      if (planning.siteChanges.length > 0) changed = true;
      if (changed && planning.siteChanges.length === 0 && ready && passResult) {
        clock.lap("planningOtherMs");
        changed = closePlanningCreditAndCheckSites(
          ready,
          inputCredit,
          cutCredit,
          () => trialRuns++,
          tables,
          planningSiteCache,
          routedCosts
        );
        clock.lap("planningCreditClosureMs");
      }
      planning.passes = pass + 1;
      recordPlanningPass(timings, planning.passes);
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
    const billedRunShare = new Map<string, number>();
    const dirtyHouseholds = new Set<string>();
    let spilloverDemand: ReturnType<typeof indexSpilloverDemand> | undefined;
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
        if (taken > 0 && householdIds.has(recipient)) dirtyHouseholds.add(recipient);
        cash.set(p.accountId, cash.get(p.accountId)! + taken);
        if (taken !== 0) preparedRef.current?.invalidateOpeningCash();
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
        paid.operating -
        refund(p.operatingRecipientAccountId, paid.operating * (1 - operatingRatio));
      const arrearsCut =
        labourArrears * (1 - labourRatio) + operatingArrears * (1 - operatingRatio);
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
      if (dirtyHouseholds.size === 0) return;
      const updated = patchDirtyConsumerOrders(
        consumerOrders,
        householdsById,
        householdOrderPositions,
        dirtyHouseholds,
        (household) => markStateServiceSpill(householdOrdersFor(household))
      );
      dirtyHouseholds.clear();
      spilloverDemand = undefined;
      if (
        updated &&
        (!preparedRef.current || preparedRef.current.patchDirtyBuyerOrdersIfCompatible(updated))
      ) {
        preparedBuyerCache.delete(consumerOrders);
        return;
      }
      consumerOrders = [
        ...(input.externalOrders ?? []),
        ...(input.households ?? []).flatMap((household) => householdOrdersFor(household)),
      ];
      markStateServiceSpill(consumerOrders);
      householdOrderPositions = indexHouseholdOrderPositions(consumerOrders, householdIds);
    };
    if (billedRunShare.size > 0 && householdIds.size > 0) rebuildConsumerOrders();
    clock.lap("billingMs");
    addStageTiming(timings, "planningTrialRuns", trialRuns);
    const hasSpillover = (input.spilloverShare ?? 0) > 0 && householdIds.size > 0;
    let lastStorePassCutCredit = false;
    const clearProvisionalStore = () => {
      lastStorePassCutCredit = false;
      const trialsBeforeFinal = trialRuns;
      const ready = preparedFor(consumerOrders);
      let costOf: (id: string) => number | undefined;
      if (ready) {
        trialRuns++;
        const pass = ready.settleStorePass(hasSpillover);
        for (const { id, index } of ready.creditAccounts)
          if (finalCutCredit(id, pass.accountCash(index))) lastStorePassCutCredit = true;
        costOf = (id) => {
          const index = ready.orderIndex(id);
          return index === undefined ? undefined : pass.cost(index);
        };
      } else {
        const market = trial(false, consumerOrders, true);
        lastStorePassCutCredit = cutShortCreditAccounts(market.accounts, finalCutCredit);
        const costs = new Map(market.orders.map((order) => [order.id, order.cost]));
        costOf = (id) => costs.get(id);
      }
      clock.lap("finalClearingMs");
      addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeFinal);
      return costOf;
    };
    const offerInfo = new Map(
      [...(input.externalOffers ?? []), ...offers].map((o) => [
        o.id,
        { lane: laneKeyOf(o.commodity, o.book), unitPrice: o.unitPrice },
      ])
    );
    const clearFinalMarket = (
      track: boolean,
      keepReceipt = true,
      creditLikelyClean = true,
      reuseStorePass = false
    ) => {
      spilloverUnits = new Map();
      let fullMarket: ReturnType<typeof settleProducerMarket> | undefined;
      const clear = (preview: boolean, clean: boolean, seeded = false) =>
        preview ? previewClearing(seeded, clean) : (fullMarket = fullClearing(track, clean));
      const trialsBeforeFinal = trialRuns;
      const lastPass = reuseStorePass ? preparedFor(consumerOrders) : null;
      let market = lastPass
        ? lastPass.readLastCompactPreviewPass()
        : clear(hasSpillover || !keepReceipt, creditLikelyClean, hasSpillover);
      clock.lap("finalClearingMs");
      addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeFinal);
      let spillover:
        { strandedSpend: number; extraRequested: number; recovered: number } | undefined;
      if (hasSpillover) {
        const { maxHouseholdBid, householdOrderIds } = (spilloverDemand ??= indexSpilloverDemand(
          consumerOrders,
          householdIds,
          laneKeyOf
        ));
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
        const next = spilloverOrders({
          orders: consumerOrders,
          accounts: householdIds,
          outcomes: spilloverOrderOutcomes(market, householdOrderIds),
          unsoldUnits,
          laneKey: laneKeyOf,
          share: input.spilloverShare as number,
        });
        if (next.stats.extraRequested > 0) {
          const spend = (orders: readonly { id: string; cost: number }[]) =>
            orders.reduce((sum, o) => (householdOrderIds.has(o.id) ? sum + o.cost : sum), 0);
          const before = spend(market.orders);
          consumerOrders = next.orders;
          spilloverUnits = next.extraUnits;
          const trialsBeforeSpillover = trialRuns;
          clock.lap("spilloverPrepMs");
          market = clear(!keepReceipt, true);
          clock.lap("spilloverClearingMs");
          addStageTiming(timings, "spilloverTrialRuns", trialRuns - trialsBeforeSpillover);
          spillover = { ...next.stats, recovered: spend(market.orders) - before };
        } else if (track || keepReceipt) {
          const trialsBeforeRebuild = trialRuns;
          market = clear(!keepReceipt, true);
          clock.lap("finalClearingMs");
          addStageTiming(timings, "finalClearingTrialRuns", trialRuns - trialsBeforeRebuild);
        }
      }
      return { offers: market.offers, fullMarket, spillover };
    };
    const trackCountryBooks = input.trackCountryBooks === true;
    const reconcileStores =
      billedRunShare.size > 0 && householdIds.size > 0 && storeSites.length > 0;
    const willHaveResidual = (input.residualOrders?.length ?? 0) > 0;
    const hasFullSettlement = !willHaveResidual;
    let storeCostOf = reconcileStores ? clearProvisionalStore() : undefined;
    let storePassUnchanged = false;
    if (reconcileStores) {
      // Reduce store runs until wage refunds and household sales converge.
      const maximumStoreAdjustments = 4;
      for (let pass = 0; pass < maximumStoreAdjustments; pass++) {
        const resale = storeResaleRunUnits(storeCostOf);
        let adjusted = false;
        for (const [i, p] of plans.entries()) {
          const sold = resale.get(p.id);
          const planned = plannedById.get(p.id)!;
          if (sold == null || !storeRunNeedsReduction(planned, sold)) continue;
          plannedById.set(p.id, sold);
          dirtyPlanIds.add(p.id);
          billRun(i, p);
          adjusted = true;
        }
        if (!adjusted) {
          storePassUnchanged = true;
          break;
        }
        rebuildConsumerOrders();
        storeCostOf = clearProvisionalStore();
      }
    }
    const creditLikelyClean =
      (!reconcileStores && billedRunShare.size === 0) ||
      (reconcileStores && !lastStorePassCutCredit);
    const settlement = clearFinalMarket(
      hasFullSettlement ? trackCountryBooks : false,
      hasFullSettlement,
      creditLikelyClean,
      reconcileStores &&
        storePassUnchanged &&
        !lastStorePassCutCredit &&
        (!hasFullSettlement || hasSpillover) &&
        usePrepared
    );
    let { fullMarket: market, spillover } = settlement;
    const wideBuyers = residualWideEconomyBuyers({
      buyerLines: input.residualOrders ?? [],
      plantOffers: offers,
      offerResults: indexById(settlement.offers),
      laneKey: laneKeyOf,
      ...(skipWide ? { skip: skipWide } : {}),
    });
    if (wideBuyers.length > 0) {
      consumerOrders = [...consumerOrders, ...wideBuyers];
      if (preparedRef.current?.patchResidualOrdersOnly(wideBuyers)) preparedBuyers = consumerOrders;
      const trialsBeforeResidual = trialRuns;
      market = fullClearing(trackCountryBooks, true);
      clock.lap("residualClearingMs");
      addStageTiming(timings, "residualTrialRuns", trialRuns - trialsBeforeResidual);
    } else if (!hasFullSettlement) {
      if (spilloverUnits.size > 0) rebuildConsumerOrders();
      ({ fullMarket: market, spillover } = clearFinalMarket(trackCountryBooks, true, true));
    }
    if (!market) throw new Error("Missing final producer market settlement");
    const wideSellers = [...wideOffers, ...wideBoostOffers];
    const offerResults = indexById(market.offers);
    market = withWideEconomyFills(market, wideSellers, offerResults);
    const wideSales =
      wideSellers.length > 0 ? wideEconomySales(market, wideSellers, offerResults) : [];
    const orderResults = indexById(market.orders);
    let finalInputs: PurchaseOrder[] | undefined;
    const attribution = market.countryBooks
      ? attributeCountryBooks({
          orders: market.tradeReceipt.orders,
          offers: market.tradeReceipt.offers,
          orderResults: orderResults!,
          offerResults,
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
    const { closingAccounts, resultById } = buildProducerOperatingResults({
      market,
      offerResults,
      outputOfferTemplates,
      input,
      postedOffers,
      askBrackets,
      costPlusAsks,
      plans,
      internalAccountingAccounts,
      physicalMaximum,
      storeResale: storeResaleRunUnits((id) => orderResults.get(id)?.cost),
      orderResults,
      buyerById,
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
    if (storeSales?.stores?.length) {
      markTrustedPlainRows(storeSales.stores);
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
    if (
      results.every(
        (row) =>
          row.inputStock.length <= MAX_INLINE_RECEIPT_ROWS &&
          row.outputStock.length <= MAX_INLINE_RECEIPT_ROWS &&
          row.products.length <= MAX_INLINE_RECEIPT_ROWS &&
          (row.inputReceipts?.length ?? 0) <= MAX_INLINE_RECEIPT_ROWS
      )
    )
      markTrustedPlainRows(results);
    const movements = markTrustedPlainRows(cashChanges.rows());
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
            countryBookAttribution: markTrustedPlainRows(
              withCarriedStock(
                attribution.books,
                carriedStockByBook(results, (id) => countryOfProducer?.(id))
              )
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
        spilloverUnits,
        hasExcludedBuyers
      ),
    };
  } finally {
    preparedRef.current?.dispose();
  }
}
