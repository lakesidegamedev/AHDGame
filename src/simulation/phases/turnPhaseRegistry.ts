import { getExpiredBannedShareholderCleanupPhases } from "./registry/expiredBannedShareholderCleanup";
import {
  getFinancialTailPhases,
  getResourceAndFinanceStartPhases,
} from "./registry/resourceAndFinanceStart";
import { getDemographicsAndPartySetupPhases } from "./registry/demographicsAndPartySetup";
import { getBillsCampaignsAndActivityPhases } from "./registry/billsCampaignsAndActivity";
import { getElectionResolutionAndGovernmentPhases } from "./registry/electionResolutionAndGovernment";
import { getLedgerBalanceSnapshotPhases } from "./registry/ledgerBalanceSnapshot";
import { executeStateEffectsAndNationalAggregation } from "./stateEffectsPhase";

import type { TurnPhaseAdapter } from "@/simulation/engine/types";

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
  const fund = government[fundIndex]!;
  government[stateIndex] = {
    key: "stateEffectsAndNationalAggregation",
    execute: (context, runtime) =>
      executeStateEffectsAndNationalAggregation(context, runtime, () =>
        fund.execute(context, runtime)
      ),
  };
  // The fund's tracked runPhase starts at the forex boundary inside state effects.
  government[fundIndex] = { key: "indexFunds", async execute() {} };
  const financialTail = getFinancialTailPhases();
  const demographicsAndPartySetup = getDemographicsAndPartySetupPhases();
  const tail = financialTail[0]!;
  const partySetup = demographicsAndPartySetup[0]!;
  const overlapped = new WeakSet<object>();
  financialTail[0] = {
    key: "financialTail",
    async execute(context, runtime) {
      const outcomes = await Promise.allSettled([
        tail.execute(context, runtime),
        partySetup.execute(context, runtime),
      ]);
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
      overlapped.add(context);
    },
  };
  demographicsAndPartySetup[0] = {
    key: "demographicsAndPartySetup",
    execute(context, runtime) {
      return overlapped.has(context) ? Promise.resolve() : partySetup.execute(context, runtime);
    },
  };
  return [
    ...getExpiredBannedShareholderCleanupPhases(),
    ...getResourceAndFinanceStartPhases(),
    ...financialTail,
    ...demographicsAndPartySetup,
    ...getBillsCampaignsAndActivityPhases(),
    ...government,
    ...getLedgerBalanceSnapshotPhases(),
  ];
}
