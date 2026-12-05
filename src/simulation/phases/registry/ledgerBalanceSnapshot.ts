import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { writeBalanceSnapshot } from "@/lib/ledger/balanceSnapshot";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";

import { snapshotEconomicVitalSigns } from "@/lib/economy/economicVitalSigns";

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

    {
      key: "economicVitalSigns",
      async execute(context, runtime) {
        const snapshot = await runtime.runPhase("economicVitalSigns", () =>
          snapshotEconomicVitalSigns(context.db, context.newTurn)
        );
        if (snapshot) {
          context.phaseResults.economicVitalSigns = {
            snapshotTurn: snapshot.turn,
            domainsAvailable: [
              snapshot.goods.pooledFillRate,
              snapshot.trade.intentFulfillmentRate,
              snapshot.production.physicalSellThrough,
              snapshot.firms.marketCapHhi,
              snapshot.securities.activeTradedListingShare,
              snapshot.households.wealthGini,
              snapshot.money.medianAnnualizedM2GrowthPct,
            ].filter((item) => item.value !== null).length,
          };
        }
      },
    },
  ];
}
