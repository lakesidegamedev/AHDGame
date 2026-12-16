import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { writeBalanceSnapshot } from "@/lib/ledger/balanceSnapshot";

import type { TurnPhaseAdapter } from "@/simulation/engine/types";

export function getLedgerBalanceSnapshotPhases(): TurnPhaseAdapter[] {
  return [
    // The shadow ledger needs settled balances before the turn lock is released.
    {
      key: "ledgerBalanceSnapshot",
      async execute(context, runtime) {
        const { db, newTurn, config, phaseResults } = context;
        const ledgerEnabled = isLedgerShadowEnabledFromConfig(config);
        const accountsSnapshotted = ledgerEnabled
          ? await runtime.runPhase("ledgerBalanceSnapshot", () =>
              writeBalanceSnapshot(db, newTurn, {
                treasuryCashLedgerEnabled: config?.treasuryCashLedgerEnabled,
              })
            )
          : null;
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
