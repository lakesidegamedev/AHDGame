/**
 * Runs every retail stock scenario and prints a summary per scenario.
 *   npx tsx scripts/sim/retailStock/cli.ts [scenarioId] [--json out.json]
 */
import { writeFileSync } from "node:fs";
import { STORE_GOODS } from "@/lib/stores/rules/stock/types";
import { runScenario, type ScenarioResult } from "./runScenario";
import { SCENARIOS, SCENARIO_IDS } from "./scenarios";

const fmt = (n: number, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "-");

function printScenario(result: ScenarioResult): void {
  const { focus } = result;
  console.log(`\n=== ${result.title} (${result.id}) ===`);
  console.log(result.description);
  const names = new Map(result.stores.map((s) => [s.id, s.name]));
  const header = [
    "turn",
    "wholesale",
    "direct",
    ...result.stores.map((s) => names.get(s.id) ?? s.id),
  ];
  console.log(`\nShelf price of ${focus.good}:`);
  console.log(header.join("\t"));
  for (const r of result.records.filter((_, i) => i % 4 === 0 || i === result.records.length - 1)) {
    const row = [
      String(r.turn),
      fmt(r.wholesale[focus.good]),
      fmt(r.directPrice[focus.good]),
      ...result.stores.map((s) =>
        fmt(r.stores.find((x) => x.storeId === s.id)?.price[focus.good] ?? NaN)
      ),
    ];
    console.log(row.join("\t"));
  }
  console.log(`\nShare of ${result.stateNames[focus.stateId]} ${focus.good} budget:`);
  console.log(
    ["turn", ...result.stores.map((s) => names.get(s.id) ?? s.id), "direct", "not bought"].join(
      "\t"
    )
  );
  for (const r of result.records.filter((_, i) => i % 4 === 0 || i === result.records.length - 1)) {
    const share = r.shares.find((s) => s.stateId === focus.stateId && s.good === focus.good);
    if (!share || !(share.budget > 0)) continue;
    const pct = (n: number) => `${fmt((100 * n) / share.budget, 0)}%`;
    console.log(
      [
        String(r.turn),
        ...result.stores.map((s) => pct(share.byStore[s.id] ?? 0)),
        pct(share.direct),
        pct(share.notBought),
      ].join("\t")
    );
  }
  console.log("\nCumulative profit:");
  for (const s of result.stores)
    console.log(
      `  ${(names.get(s.id) ?? s.id).padEnd(16)} ${fmt(result.summary.cumulativeProfit[s.id] ?? 0, 0)}`
    );
  console.log("Household units received (all turns):");
  for (const id of result.stateIds)
    console.log(
      `  ${result.stateNames[id].padEnd(26)} ${STORE_GOODS.map((g) => `${g} ${fmt(result.summary.householdUnits[id][g], 0)}`).join("  ")}`
    );
  console.log(
    `Peak retail freight: ${fmt(result.summary.peakRetailFreight, 0)} units/turn` +
      (result.hasLogistics
        ? ` (peak freight price ${fmt(result.summary.peakFreightPrice, 2)}x)`
        : "") +
      ` | Peak restock order: ${fmt(result.summary.peakRestockOrder, 0)} units`
  );
  console.log(`Reconciled turns: ${result.summary.reconciledTurns}/${result.records.length}`);
}

function main(): void {
  const args = process.argv.slice(2);
  const jsonAt = args.indexOf("--json");
  const out = jsonAt >= 0 ? args[jsonAt + 1] : undefined;
  const wanted = args.filter((a, i) => !a.startsWith("--") && (jsonAt < 0 || i !== jsonAt + 1));
  const ids = wanted.length > 0 ? wanted : SCENARIO_IDS;
  const results = ids.map((id) => {
    const make = SCENARIOS[id];
    if (!make) throw new Error(`Unknown scenario ${id}. Known: ${SCENARIO_IDS.join(", ")}`);
    return runScenario(make());
  });
  for (const r of results) printScenario(r);
  if (out) writeFileSync(out, JSON.stringify(results, null, 2));
}

main();
