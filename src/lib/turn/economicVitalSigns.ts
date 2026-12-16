import type { Db } from "mongodb";
import type { EconomicVitalSigns } from "@/lib/db/types";
import type { ReconcileReport } from "@/lib/ledger/types";
import { economicVitalSignsCollection } from "@/lib/db/repositories/economicVitalSigns";

/** Attach the completed ledger audit to the same turn's economic diagnostics. */
export async function attachVitalSignsReconciliation(db: Db, report: ReconcileReport) {
  const snapshots = economicVitalSignsCollection(db);
  const filter = { _id: `turn:${report.turn}`, "reconciliation.status": "unavailable" } as const;
  const snapshot = await snapshots.findOne(filter, {
    projection: { generatedAt: 1, measurement: 1 },
  });
  if (!snapshot) return;

  const reasons = snapshot.measurement.reasons.flatMap((reason) => {
    if (reason !== "current_turn_reconciliation_unavailable") return [reason];
    return [
      ...(report.status === "green" ? [] : [`reconciliation_${report.status}`]),
      ...(report.stockVsFlow.skipped ? ["stock_vs_flow_skipped"] : []),
    ];
  });
  const confidence = report.status === "red" ? "low" : reasons.length === 0 ? "high" : "medium";
  const reconciliation: EconomicVitalSigns["reconciliation"] = {
    status: report.status,
    trialBalanceUnbalancedCount: report.trialBalance.unbalancedCount,
    stockVsFlowDivergentCount: report.stockVsFlow.divergentCount,
    stockVsFlowSkipped: report.stockVsFlow.skipped,
    moneySupplyFindingCount: report.moneySupply.findings.length,
    stockVsFlowByKind: report.stockVsFlow.skipped ? null : (report.stockVsFlow.byKind ?? null),
  };

  await snapshots.updateOne(
    { ...filter, generatedAt: snapshot.generatedAt },
    { $set: { reconciliation, measurement: { confidence, reasons } } }
  );
}
