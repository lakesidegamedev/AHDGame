import { trackEarlyAdapterWork } from "@/simulation/engine/independentTurnRecovery";
import { isFiscalYearEnd } from "@/lib/budget/fiscalYear";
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

export function getTurnPhaseRegistry(): TurnPhaseAdapter[] {
  const budgetReady = new WeakMap<TurnExecutionContext, PromiseWithResolvers<void>>();
  const government = getElectionResolutionAndGovernmentPhases();
  const stateIndex = government.findIndex(
    (phase) => phase.key === "stateEffectsAndNationalAggregation"
  );
  const fundIndex = government.findIndex((phase) => phase.key === "indexFunds");
  if (stateIndex < 0 || fundIndex < 0) throw new Error("Missing state or fund adapter");
  const resourceReady = new WeakSet<TurnExecutionContext>();
  const financialTailWork = new WeakMap<TurnExecutionContext, Promise<void>>();
  const earlyStateEffects = new WeakMap<
    TurnExecutionContext,
    ReturnType<typeof startIndependentStateEffects>
  >();
  const drainStateEffects = (early: ReturnType<typeof startIndependentStateEffects>) =>
    Promise.allSettled([...early.work, early.executiveActionResets]);
  for (const [index, phase] of government.entries()) {
    if (phase.key !== "electionCoverageAndSuccession" && phase.key !== "fiscalYearBoundary")
      continue;
    government[index] = {
      key: phase.key,
      async execute(context, runtime) {
        const canOverlap = resourceReady.has(context) && !isFiscalYearEnd(context.calendarTurn);
        const coverageRuntime: TurnPhaseRuntime =
          canOverlap && phase.key === "electionCoverageAndSuccession"
            ? {
                ...runtime,
                runPhase(name, fn, options) {
                  if (name === "internationalOrganizations" && !earlyStateEffects.has(context)) {
                    const early = startIndependentStateEffects(context, runtime, true);
                    earlyStateEffects.set(context, early);
                    trackEarlyAdapterWork(context, drainStateEffects(early));
                  }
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
  const financialTail = getFinancialTailPhases();
  const demographicsAndPartySetup = getDemographicsAndPartySetupPhases();
  const tail = financialTail[0]!;
  const partySetup = demographicsAndPartySetup[0]!;
  const bills = getBillsCampaignsAndActivityPhases((context) => budgetReady.get(context)?.promise);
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
  const party = startOnce(partySetup.execute);
  const billsWork = startOnce(bills[0]!.execute);
  const election = government[0]!;
  const electionWork = startOnce(election.execute);
  const startPoliticalChain = (context: TurnExecutionContext, runtime: TurnPhaseRuntime) =>
    party
      .start(context, runtime)
      .then(() => billsWork.start(context, runtime))
      .then(() => electionWork.start(context, runtime));
  const political = startOnce(startPoliticalChain);
  bills[0] = { key: bills[0]!.key, execute: billsWork.start };
  government[0] = { key: election.key, execute: electionWork.start };
  const resourceAndFinance = getResourceAndFinanceStartPhases(
    party.start,
    (context, runtime, budgetSettled) => {
      if (budgetSettled) {
        budgetReady.get(context)?.resolve();
      } else {
        const ready = Promise.withResolvers<void>();
        void ready.promise.catch(() => undefined);
        budgetReady.set(context, ready);
      }
      return political.start(context, runtime);
    }
  );
  const resource = resourceAndFinance[0]!;
  resourceAndFinance[0] = {
    key: resource.key,
    async execute(context, runtime) {
      try {
        await resource.execute(context, runtime);
        resourceReady.add(context);
      } catch (error) {
        budgetReady.get(context)?.reject(error);
        await Promise.allSettled([party.work.get(context), political.work.get(context)]);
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
