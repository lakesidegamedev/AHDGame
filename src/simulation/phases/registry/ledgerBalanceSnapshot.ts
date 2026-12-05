import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { writeBalanceSnapshot } from "@/lib/ledger/balanceSnapshot";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";

import type { TurnPhaseAdapter } from "@/simulation/engine/types";

export function getLedgerBalanceSnapshotPhases(): TurnPhaseAdapter[] {
  return [
    // Closing snapshots use settled money balances. Their writes are disjoint:
    // money supply may seed central-bank baselines, which the shadow ledger never reads.
    {
      key: "ledgerBalanceSnapshot",
      async execute(context, runtime) {
        const { db, newTurn, config, phaseResults } = context;
        const runMoneySupply = () => snapshotMoneySupply(db, newTurn);
        const ledgerEnabled = isLedgerShadowEnabledFromConfig(config);
        const [currenciesProcessed, accountsSnapshotted] = ledgerEnabled
          ? await runParallelPhases(
              runtime,
              ["moneySupplySnapshot", runMoneySupply],
              [
                "ledgerBalanceSnapshot",
                () =>
                  writeBalanceSnapshot(db, newTurn, {
                    treasuryCashLedgerEnabled: config?.treasuryCashLedgerEnabled,
                  }),
              ]
            )
          : [await runtime.runPhase("moneySupplySnapshot", runMoneySupply), null];
        if (currenciesProcessed !== null) {
          phaseResults.moneySupplySnapshot = { currenciesProcessed };
        }
        if (!ledgerEnabled) {
          await runtime.markPhaseSkipped(
            "ledgerBalanceSnapshot",
            "featureDisabled",
            "Skipped because the shadow ledger flag is off."
          );
        }
        if (accountsSnapshotted !== null) {
          phaseResults.ledgerBalanceSnapshot = { accountsSnapshotted };
        }
      },
    },
  ];
}
