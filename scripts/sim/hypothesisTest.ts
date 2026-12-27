/**
 * Layer 3 CLI: Econometric Hypothesis Testing against either the pure-TS DAG
 * panel, a local sandbox MongoDB world, or twin control/treatment worlds.
 *
 * Usage:
 *   npm run audit:hypothesis -- --x=spending.healthcare.pctGdp --y=healthcare.preventableMortality --method=dose_response
 *   npm run audit:hypothesis -- --source=sim --x=spending.healthcare.pctGdp --y=healthcare.lifeExpectancy --method=panel_fe
 *   npm run audit:hypothesis -- --db=ahd_sim_test --x=spending.healthcare.pctGdp --y=political.health.outcomes --method=ols
 *   npm run audit:hypothesis -- --control-db=ahd_sim_a --treatment-db=ahd_sim_b --y=political.health.outcomes
 */

import { writeFileSync } from "fs";
import { resolve } from "path";
import { MongoClient } from "mongodb";
import {
  testHypothesis,
  type HypothesisMethod,
  type PanelRow,
} from "@/lib/econometrics/rules/hypothesisEngine";
import { generateSyntheticEconometricPanel } from "@/lib/econometrics/rules/spendingElasticity";
import {
  collectSandboxPanel,
  compareCounterfactualDbs,
  panelToCsv,
} from "./econometrics/panelCollector";

const args = process.argv.slice(2);
const getArg = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
};
const hasFlag = (name: string): boolean => args.includes(`--${name}`);

async function main(): Promise<void> {
  const dbName = getArg("db");
  const controlDbName = getArg("control-db");
  const treatmentDbName = getArg("treatment-db");
  const x = getArg("x") ?? "spending.healthcare.pctGdp";
  const y = getArg("y") ?? "healthcare.preventableMortality";
  const controlsArg = getArg("controls");
  const controls = controlsArg
    ? controlsArg
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    : [];
  const method = (getArg("method") ?? "dose_response") as HypothesisMethod;
  const lag = Number.parseInt(getArg("lag") ?? "0", 10);
  const treatmentTurnRaw = getArg("treatment-turn");
  const treatmentTurn = treatmentTurnRaw ? Number.parseInt(treatmentTurnRaw, 10) : undefined;
  const expectedDirection = (getArg("expected") ?? "any") as "positive" | "negative" | "any";
  const costMetric = getArg("cost-metric");
  const csvPath = getArg("csv");
  const jsonMode = hasFlag("json");

  const uri = process.env.SIM_MONGODB_URI || "mongodb://127.0.0.1:27018";

  if (controlDbName && treatmentDbName) {
    const client = new MongoClient(uri);
    await client.connect();
    try {
      const report = await compareCounterfactualDbs(
        client.db(controlDbName),
        client.db(treatmentDbName),
        { spendMetric: x, outcomeMetric: y, treatmentTurn }
      );
      if (jsonMode) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Twin-World Counterfactual: ${controlDbName} vs ${treatmentDbName}`);
        console.log(
          `Entities: control=${report.controlEntities}, treatment=${report.treatmentEntities}, dSpend=${report.fiscalSpendDeltaPctGdp?.toFixed(3) ?? "n/a"}% GDP`
        );
        if (report.didResult) {
          console.log(`\nDiD Verdict: ${report.didResult.verdict.toUpperCase()}`);
          console.log(`  ${report.didResult.interpretation}`);
        }
        console.log("\nTop 15 Metric Shifts:");
        for (const d of [...report.deltas]
          .sort((a, b) => Math.abs(b.pctChange ?? 0) - Math.abs(a.pctChange ?? 0))
          .slice(0, 15)) {
          console.log(
            `  ${d.metric}: ${d.controlMean.toFixed(3)} -> ${d.treatmentMean.toFixed(3)} (delta=${d.delta.toFixed(3)}, ROI=${d.deltaPerPctGdpSpend?.toFixed(3) ?? "n/a"}/%GDP)`
          );
        }
      }
      return;
    } finally {
      await client.close();
    }
  }

  let rows: PanelRow[];
  let sourceLabel = "synthetic-dag";
  if (dbName) {
    const client = new MongoClient(uri);
    await client.connect();
    try {
      rows = await collectSandboxPanel(client.db(dbName));
      sourceLabel = `mongo:${dbName}`;
    } finally {
      await client.close();
    }
  } else {
    rows = generateSyntheticEconometricPanel();
  }

  if (csvPath) {
    writeFileSync(resolve(csvPath), panelToCsv(rows));
  }

  const result = testHypothesis(rows, {
    x,
    y,
    controls,
    method,
    lag,
    treatmentTurn,
    expectedDirection,
    costMetric,
  });

  if (jsonMode) {
    console.log(JSON.stringify({ source: sourceLabel, rows: rows.length, result }, null, 2));
    return;
  }

  console.log("==============================================================");
  console.log(
    `  Hypothesis Test [${sourceLabel}] (n=${result.n}, R2=${result.rSquared.toFixed(3)})`
  );
  console.log("==============================================================");
  console.log(`Model:   ${result.y} ~ ${result.x} (${result.method}, lag=${result.lag})`);
  if (result.controls.length > 0) console.log(`Controls: ${result.controls.join(", ")}`);
  console.log(`Verdict: ${result.verdict.toUpperCase()}`);
  console.log(`Summary: ${result.interpretation}`);
  console.log(
    `Raw r:   ${result.rawCorrelation?.toFixed(3) ?? "n/a"} | Elasticity@mean: ${result.elasticityAtMean?.toFixed(3) ?? "n/a"}`
  );
  if (result.costPerUnitOutcome !== null) {
    console.log(`Cost/outcome unit: ${result.costPerUnitOutcome.toFixed(4)}`);
  }

  console.log("\nRegression Terms:");
  for (const t of result.terms) {
    console.log(
      `  ${t.name.padEnd(36)} coef=${t.estimate.toFixed(4)}  SE=${t.stdError.toFixed(4)}  t=${t.tStat.toFixed(2)}  p=${t.pValue < 0.001 ? "<0.001" : t.pValue.toFixed(3)}  95%CI=[${t.ci95[0].toFixed(4)}, ${t.ci95[1].toFixed(4)}]`
    );
  }

  if (result.doseResponse) {
    const dr = result.doseResponse;
    console.log("\nDose-Response Curvature:");
    console.log(
      `  slope@Q25=${dr.slopeAtQ25.toFixed(4)} | slope@Q50=${dr.slopeAtQ50.toFixed(4)} | slope@Q75=${dr.slopeAtQ75.toFixed(4)} | diminishing=${dr.diminishingReturns}`
    );
  }
  if (result.did) {
    const d = result.did;
    console.log("\nDifference-in-Differences Table:");
    console.log(`  Control: pre=${d.controlPre.toFixed(3)} -> post=${d.controlPost.toFixed(3)}`);
    console.log(`  Treated: pre=${d.treatedPre.toFixed(3)} -> post=${d.treatedPost.toFixed(3)}`);
    console.log(`  ATT=${d.att.toFixed(4)} | preTrendWarning=${d.preTrendWarning}`);
  }
  if (result.flags.length > 0) {
    console.log("\nFlags:");
    for (const f of result.flags)
      console.log(`  [${f.severity.toUpperCase()}] ${f.code}: ${f.summary}`);
  }
  if (csvPath) {
    console.log(`\nPanel CSV written to: ${resolve(csvPath)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
