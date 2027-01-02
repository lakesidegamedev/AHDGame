import { trackEarlyAdapterWork } from "@/simulation/engine/independentTurnRecovery";
import { isFiscalYearEnd } from "@/lib/budget/fiscalYear";
import { processInternationalOrganizationsTurn } from "@/lib/turn/internationalOrganizationsPhase";
import { recomputeTurnSharePrices } from "@/lib/turn/corporation/recomputeSharePrices";
import { processIntelligenceTurn } from "@/lib/turn/intelligenceTurn";
import { processSubsidyBudget } from "@/lib/turn/subsidyBudgetTurn";
import { getExpiredBannedShareholderCleanupPhases } from "./registry/expiredBannedShareholderCleanup";
import {
  getFinancialTailPhases,
  getResourceAndFinanceStartPhases,
} from "./registry/resourceAndFinanceStart";
import { getDemographicsAndPartySetupPhases } from "./registry/demographicsAndPartySetup";
import { getBillsCampaignsAndActivityPhases } from "./registry/billsCampaignsAndActivity";
import { getElectionResolutionAndGovernmentPhases } from "./registry/electionResolutionAndGovernment";
import { getLedgerBalanceSnapshotPhases } from "./registry/ledgerBalanceSnapshot";
import {
  executeStateEffectsAndNationalAggregation,
  startIndependentStateEffects,
  startCrisisAndNavair,
  startExecutiveActionResets,
} from "./stateEffectsPhase";

import type {
  TurnExecutionContext,
  TurnPhaseAdapter,
  TurnPhaseRuntime,
} from "@/simulation/engine/types";

/** The country election spawners have no dependency on corporate settlement. */
export const independentCountryElectionPhases = (): ReadonlySet<string> =>
  new Set(["countryElections"]);

function startOnce(execute: TurnPhaseAdapter["execute"]) {
  const work = new WeakMap<TurnExecutionContext, Promise<void>>();
  return {
    start(context: TurnExecutionContext, runtime: TurnPhaseRuntime) {
      const existing = work.get(context);
      if (existing) return existing;
      const pending = Promise.resolve().then(() => execute(context, runtime));
      work.set(context, pending);
      void pending.catch(() => undefined);
      return pending;
    },
    work,
  };
}

function getOrCreateResolver(
  map: WeakMap<TurnExecutionContext, PromiseWithResolvers<void>>,
  context: TurnExecutionContext
) {
  let entry = map.get(context);
  if (!entry) {
    entry = Promise.withResolvers<void>();
    void entry.promise.catch(() => undefined);
    map.set(context, entry);
  }
  return entry;
}

export function getTurnPhaseRegistry(): TurnPhaseAdapter[] {
  const budgetReady = new WeakMap<TurnExecutionContext, PromiseWithResolvers<void>>();
  const campaignReady = new WeakMap<TurnExecutionContext, PromiseWithResolvers<void>>();
  const governmentReady = new WeakMap<TurnExecutionContext, PromiseWithResolvers<void>>();
  const intlOrgWork = new WeakMap<TurnExecutionContext, Promise<void>>();
  const lineOfCreditWork = new WeakMap<TurnExecutionContext, Promise<unknown>>();
  const government = getElectionResolutionAndGovernmentPhases({
    getIntlOrgWork: (context) => intlOrgWork.get(context),
    onGovernmentFormationDone: (context, error) => {
      const resolver = getOrCreateResolver(governmentReady, context);
      if (error !== undefined) resolver.reject(error);
      else resolver.resolve();
    },
  });
  const stateIndex = government.findIndex(
    (phase) => phase.key === "stateEffectsAndNationalAggregation"
  );
  const fundIndex = government.findIndex((phase) => phase.key === "indexFunds");
  if (stateIndex < 0 || fundIndex < 0) throw new Error("Missing state or fund adapter");
  const financialTailWork = new WeakMap<TurnExecutionContext, Promise<void>>();
  const earlyStateEffects = new WeakMap<
    TurnExecutionContext,
    ReturnType<typeof startIndependentStateEffects>
  >();
  const drainStateEffects = (early: ReturnType<typeof startIndependentStateEffects>) =>
    Promise.allSettled([
      ...early.work,
      early.executiveActionResets,
      early.intelligenceWork,
      early.subsidyBudgetWork,
    ]);
  for (const [index, phase] of government.entries()) {
    if (phase.key !== "electionCoverageAndSuccession" && phase.key !== "fiscalYearBoundary")
      continue;
    government[index] = {
      key: phase.key,
      async execute(context, runtime) {
        const canOverlap = earlyStateEffects.has(context) && !isFiscalYearEnd(context.calendarTurn);
        const coverageRuntime: TurnPhaseRuntime =
          canOverlap && phase.key === "electionCoverageAndSuccession"
            ? {
                ...runtime,
                runPhase(name, fn, options) {
                  const work = runtime.runPhase(name, fn, options);
                  if (name !== "presidentialSuccession") return work;
                  return work.then((result) => {
                    const early = earlyStateEffects.get(context);
                    if (early) {
                      early.executiveActionResets = startExecutiveActionResets(context, runtime);
                      trackEarlyAdapterWork(context, drainStateEffects(early));
                    }
                    return result;
                  });
                },
              }
            : runtime;
        try {
          await phase.execute(context, coverageRuntime);
          const early = earlyStateEffects.get(context);
          if (early && phase.key === "electionCoverageAndSuccession") {
            // Crisis processing reads bank failures, office holders and alliances.
            early.crisisWork = startCrisisAndNavair(
              context,
              runtime,
              financialTailWork.get(context)
            );
            early.work.push(...Object.values(early.crisisWork));
            trackEarlyAdapterWork(context, drainStateEffects(early));
          }
        } catch (error) {
          const early = earlyStateEffects.get(context);
          if (early) await drainStateEffects(early);
          throw error;
        }
      },
    };
  }
  const fund = government[fundIndex]!;
  government[stateIndex] = {
    key: "stateEffectsAndNationalAggregation",
    execute: (context, runtime) =>
      executeStateEffectsAndNationalAggregation(
        context,
        runtime,
        () => fund.execute(context, runtime),
        earlyStateEffects.get(context)
      ),
  };
  // The fund's tracked runPhase starts at the forex boundary inside state effects.
  government[fundIndex] = { key: "indexFunds", async execute() {} };
  const recompute = startOnce(async (context, runtime) => {
    await runtime.runPhase("recomputeSharePrices", () => recomputeTurnSharePrices(context.newTurn));
  });
  const financialTail = getFinancialTailPhases(recompute.start, (context) =>
    lineOfCreditWork.get(context)
  );
  const demographicsAndPartySetup = getDemographicsAndPartySetupPhases();
  const tail = financialTail[0]!;
  const partySetup = demographicsAndPartySetup[0]!;
  const bills = getBillsCampaignsAndActivityPhases(
    (context) => budgetReady.get(context)?.promise,
    (context, error) => {
      const resolver = getOrCreateResolver(campaignReady, context);
      if (error !== undefined) resolver.reject(error);
      else resolver.resolve();
    }
  );
  const party = startOnce(partySetup.execute);
  const billsWork = startOnce(bills[0]!.execute);
  const election = government[0]!;
  const electionWork = startOnce(election.execute);
  const electionAdapterWork = new WeakMap<TurnExecutionContext, Promise<void>>();
  const waitAndRunElection = (context: TurnExecutionContext, runtime: TurnPhaseRuntime) => {
    const existing = electionAdapterWork.get(context);
    if (existing) return existing;
    const ready = campaignReady.get(context);
    const pending = ready
      ? party
          .start(context, runtime)
          .then(() => ready.promise)
          .then(() => electionWork.start(context, runtime))
      : electionWork.start(context, runtime);
    electionAdapterWork.set(context, pending);
    void pending.catch(() => undefined);
    return pending;
  };
  const startPoliticalChain = async (context: TurnExecutionContext, runtime: TurnPhaseRuntime) => {
    getOrCreateResolver(campaignReady, context);
    const billsDone = party.start(context, runtime).then(() => billsWork.start(context, runtime));
    const electionDone = waitAndRunElection(context, runtime);
    const outcomes = await Promise.allSettled([billsDone, electionDone]);
    for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  };
  const political = startOnce(startPoliticalChain);
  bills[0] = { key: bills[0]!.key, execute: billsWork.start };
  government[0] = { key: election.key, execute: waitAndRunElection };
  const resourceAndFinance = getResourceAndFinanceStartPhases(
    party.start,
    (context, runtime, budgetSettled) => {
      if (budgetSettled) {
        budgetReady.get(context)?.resolve();
      } else {
        getOrCreateResolver(budgetReady, context);
      }
      return political.start(context, runtime);
    },
    {
      onCorporationTurnDone(context, runtime, departmentReady) {
        if (
          earlyStateEffects.has(context) ||
          isFiscalYearEnd(context.calendarTurn) ||
          typeof context.db?.collection !== "function"
        ) {
          return;
        }
        const early = startIndependentStateEffects(context, runtime, true, departmentReady);
        earlyStateEffects.set(context, early);
        trackEarlyAdapterWork(context, drainStateEffects(early));
      },
      onBondReady(context, runtime, contractReady) {
        if (!intlOrgWork.has(context)) {
          const govReady = getOrCreateResolver(governmentReady, context);
          const pending = runtime
            .runPhase("internationalOrganizations", () =>
              processInternationalOrganizationsTurn(context.db, context.newTurn, {
                beforeGovernmentReads: govReady.promise,
              })
            )
            .then(() => undefined);
          void pending.catch(() => undefined);
          intlOrgWork.set(context, pending);
        }
        const early = earlyStateEffects.get(context);
        if (early && !early.intelligenceWork) {
          const expectedWorldId = context.gameState?.worldEpochId;
          early.intelligenceWork = runtime.runPhase("intelligenceTurn", () =>
            processIntelligenceTurn(context.db, context.newTurn, expectedWorldId)
          );
          early.subsidyBudgetWork = contractReady.then(() =>
            runtime.runPhase("subsidyBudget", () => processSubsidyBudget(context.db))
          );
          void early.intelligenceWork.catch(() => undefined);
          void early.subsidyBudgetWork.catch(() => undefined);
          trackEarlyAdapterWork(context, drainStateEffects(early));
        }
      },
      onValuationReady(context, runtime, lineOfCreditTask) {
        lineOfCreditWork.set(context, lineOfCreditTask);
        return recompute.start(context, runtime);
      },
    }
  );
  const resource = resourceAndFinance[0]!;
  resourceAndFinance[0] = {
    key: resource.key,
    async execute(context, runtime) {
      try {
        await resource.execute(context, runtime);
      } catch (error) {
        budgetReady.get(context)?.reject(error);
        governmentReady.get(context)?.reject(error);
        const early = earlyStateEffects.get(context);
        await Promise.allSettled([
          party.work.get(context),
          political.work.get(context),
          intlOrgWork.get(context),
          recompute.work.get(context),
          early && drainStateEffects(early),
        ]);
        throw error;
      }
    },
  };
  financialTail[0] = {
    key: tail.key,
    async execute(context, runtime) {
      const tailDone = tail.execute(context, runtime);
      financialTailWork.set(context, tailDone);
      const outcomes = await Promise.allSettled([tailDone, party.start(context, runtime)]);
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
    },
  };
  demographicsAndPartySetup[0] = { key: partySetup.key, execute: party.start };
  return [
    ...getExpiredBannedShareholderCleanupPhases(),
    ...resourceAndFinance,
    ...financialTail,
    ...demographicsAndPartySetup,
    ...bills,
    ...government,
    ...getLedgerBalanceSnapshotPhases(),
  ];
}
