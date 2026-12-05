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
  return [
    ...getExpiredBannedShareholderCleanupPhases(),
    ...getResourceAndFinanceStartPhases(),
    ...getFinancialTailPhases(),
    ...getDemographicsAndPartySetupPhases(),
    ...getBillsCampaignsAndActivityPhases(),
    ...government,
    ...getLedgerBalanceSnapshotPhases(),
  ];
}
