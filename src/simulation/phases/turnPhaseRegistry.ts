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
  const government = getElectionResolutionAndGovernmentPhases();
  const stateIndex = government.findIndex(
    (phase) => phase.key === "stateEffectsAndNationalAggregation"
  );
  const fundIndex = government.findIndex((phase) => phase.key === "indexFunds");
  if (stateIndex < 0 || fundIndex < 0) throw new Error("Missing state or fund adapter");
  const resourceReady = new WeakSet<TurnExecutionContext>();
  const earlyStateEffects = new WeakMap<
    TurnExecutionContext,
    ReturnType<typeof startIndependentStateEffects>
  >();
  const drainStateEffects = (early: ReturnType<typeof startIndependentStateEffects>) =>
    Promise.allSettled([
      early.regional.uk,
      early.regional.de,
      early.unrelated,
      early.stanceDrift,
      early.executiveActionResets,
    ]);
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
  const inFlight = new WeakMap<TurnExecutionContext, Promise<void>>();
  function startPartySetup(context: TurnExecutionContext, runtime: TurnPhaseRuntime) {
    const existing = inFlight.get(context);
    if (existing) return existing;
    const pending = Promise.resolve().then(() => partySetup.execute(context, runtime));
    inFlight.set(context, pending);
    void pending.catch(() => undefined);
    return pending;
  }
  const resourceAndFinance = getResourceAndFinanceStartPhases(startPartySetup);
  const resource = resourceAndFinance[0]!;
  resourceAndFinance[0] = {
    key: resource.key,
    async execute(context, runtime) {
      try {
        await resource.execute(context, runtime);
        resourceReady.add(context);
      } catch (error) {
        const party = inFlight.get(context);
        if (party) await Promise.allSettled([party]);
        throw error;
      }
    },
  };
  financialTail[0] = {
    key: tail.key,
    async execute(context, runtime) {
      const outcomes = await Promise.allSettled([
        tail.execute(context, runtime),
        startPartySetup(context, runtime),
      ]);
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
    },
  };
  demographicsAndPartySetup[0] = { key: partySetup.key, execute: startPartySetup };
  return [
    ...getExpiredBannedShareholderCleanupPhases(),
    ...resourceAndFinance,
    ...financialTail,
    ...demographicsAndPartySetup,
    ...getBillsCampaignsAndActivityPhases(),
    ...government,
    ...getLedgerBalanceSnapshotPhases(),
  ];
}
