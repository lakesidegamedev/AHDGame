import { isLedgerShadowEnabledFromConfig } from "@/lib/ledger/featureFlag";
import { writeBalanceSnapshot } from "@/lib/ledger/balanceSnapshot";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { runParallelPhases } from "@/simulation/engine/turnPhaseRuntime";

import { reconcileTurn } from "@/lib/ledger/reconcile";
import { snapshotEconomicVitalSigns } from "@/lib/economy/economicVitalSigns";

import type { TurnPhaseAdapter } from "@/simulation/engine/types";

type TurnContext = Parameters<TurnPhaseAdapter["execute"]>[0];

const pendingVitalSignsByContext = new WeakMap<TurnContext, Promise<void>>();

export function getLedgerBalanceSnapshotPhases(): TurnPhaseAdapter[] {
  const runVitalSigns = async (
    context: TurnContext,
    runtime: Parameters<TurnPhaseAdapter["execute"]>[1]
  ) => {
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
  };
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
      key: "ledgerReconcile",
      async execute(context, runtime) {
        const { db, newTurn, config, phaseResults, warnings } = context;
        // Start economicVitalSigns alongside ledgerReconcile: both are read-only
        // over game collections and write to disjoint telemetry collections.
        const vitalSignsPromise = runVitalSigns(context, runtime);
        pendingVitalSignsByContext.set(context, vitalSignsPromise);
        if (!isLedgerShadowEnabledFromConfig(config)) {
          await runtime.markPhaseSkipped(
            "ledgerReconcile",
            "featureDisabled",
            "Skipped because the shadow ledger flag is off."
          );
          return;
        }
        // Stamp banking mode from the already-loaded turn config: no extra
        // round trips, and the persisted doc carries per-turn banking history.
        const report = await runtime.runPhase("ledgerReconcile", () =>
          reconcileTurn(db, newTurn, { savingsAccountsMode: config?.savingsAccountsMode ?? null })
        );
        if (report) {
          phaseResults.ledgerReconcile = {
            status: report.status,
            entriesChecked: report.entriesChecked,
            unbalancedCount: report.trialBalance.unbalancedCount,
            stockVsFlowDivergences: report.stockVsFlow.divergentCount,
          };
          if (report.trialBalance.status === "red") {
            warnings.push(
              `[ledger] ${report.trialBalance.unbalancedCount} unbalanced ledger entr` +
                `${report.trialBalance.unbalancedCount === 1 ? "y" : "ies"} at turn ${newTurn}`
            );
          }
        }
      },
    },

    {
      key: "economicVitalSigns",
      async execute(context, runtime) {
        const pending = pendingVitalSignsByContext.get(context);
        if (pending) {
          pendingVitalSignsByContext.delete(context);
          await pending;
          return;
        }
        await runVitalSigns(context, runtime);
      },
    },
  ];
}
