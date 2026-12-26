/**
 * One-command whole-economy Economist Suite CLI.
 * Runs Law ROI, Spending Elasticity, Tax/Laffer/Tariff Drag, Voter Approval ROI,
 * Corporate Sector Margin Shockwaves, Appropriations Delivery, Cross-Channel
 * Comparative Effectiveness, and writes a self-contained HTML dashboard.
 *
 * Usage:
 *   npm run audit:economist
 *   npm run audit:economist -- --year=2027 --country=US,UK,JP --html=.cache/econometrics-dashboard.html
 *   npm run audit:economist -- --no-html --json
 */

import { mkdirSync, writeFileSync } from "fs";
import { dirname, resolve } from "path";
import {
  runAppropriationsDeliveryAudit,
  runCorporateMarginShockAudit,
  runVoterApprovalRoiAudit,
} from "@/lib/econometrics/rules/approvalAndMarginsAudit";
import { runPoliticalLawRoiAudit } from "@/lib/econometrics/rules/catalogAudit";
import {
  runComparativeEffectiveness,
  runEconomistSuite,
} from "@/lib/econometrics/rules/comparativeEffectiveness";
import { runSpendingElasticityAudit } from "@/lib/econometrics/rules/spendingElasticity";
import { runTaxLafferAudit } from "@/lib/econometrics/rules/taxLafferAudit";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { renderEconometricsHtmlDashboard } from "./econometrics/htmlDashboard";
import { loadSeedFiscalBases } from "./econometrics/seedFiscalBases";

const args = process.argv.slice(2);
const getArg = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
};
const hasFlag = (name: string): boolean => args.includes(`--${name}`);

function main(): void {
  const year = Number.parseInt(getArg("year") ?? "2027", 10);
  const turns = Number.parseInt(getArg("turns") ?? "240", 10);
  const countryArg = getArg("country");
  const htmlPath = getArg("html") ?? ".cache/econometrics-dashboard.html";
  const noHtml = hasFlag("no-html");
  const jsonMode = hasFlag("json");

  const countryFilter = countryArg
    ? (countryArg.split(",").map((c) => c.trim().toUpperCase()) as LawCountryId[])
    : undefined;
  const loaded = loadSeedFiscalBases(year, countryFilter);
  if (loaded.length === 0) {
    throw new Error(`No fiscal seed bases found for year=${year} countries=${countryArg ?? "all"}`);
  }

  const countries = loaded.map((c) => ({ countryId: c.countryId, base: c.base }));
  const countryIds = loaded.map((c) => c.countryId);

  const lawReport = runPoliticalLawRoiAudit({ countries, year });
  const spendReport = runSpendingElasticityAudit({ turns });
  const taxReport = runTaxLafferAudit({ countries: countryIds, year });
  const approvalReport = runVoterApprovalRoiAudit(countries, year);
  const marginReport = runCorporateMarginShockAudit(year);
  const deliveryReport = runAppropriationsDeliveryAudit();
  const comparativeReport = runComparativeEffectiveness(spendReport);
  const suiteReport = runEconomistSuite({
    lawReport,
    spendReport,
    taxReport,
    approvalReport,
    marginReport,
    deliveryReport,
    comparativeReport,
  });

  if (!noHtml) {
    const absHtml = resolve(htmlPath);
    mkdirSync(dirname(absHtml), { recursive: true });
    writeFileSync(
      absHtml,
      renderEconometricsHtmlDashboard({
        year,
        turns,
        lawReport,
        spendReport,
        taxReport,
        approvalReport,
        marginReport,
        deliveryReport,
        comparativeReport,
        suiteReport,
      })
    );
  }

  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          year,
          turns,
          suiteReport,
          taxSummary: {
            taxSlidersAudited: taxReport.taxSlidersAudited,
            tariffNegativeAtPct: taxReport.tariffNegativeAtPct,
          },
          approvalSummary: {
            lawsEvaluated: approvalReport.lawsEvaluated,
            deficitTrapCount: approvalReport.deficitTrapLaws.length,
            topApprovalRoi: approvalReport.topApprovalRoi.slice(0, 5),
            deficitTrapLaws: approvalReport.deficitTrapLaws.slice(0, 5),
          },
          marginHighlights: marginReport.categories.map((c) => ({
            category: c.category,
            topSector: c.topSector,
            topDeltaPp: c.topDeltaPp,
          })),
          deliveryBottlenecks: deliveryReport.bottlenecks,
          showdowns: comparativeReport.showdowns.slice(0, 8),
        },
        null,
        2
      )
    );
    return;
  }

  console.log("==============================================================");
  console.log("  AHDGame Whole-Economy Economist's Report Card");
  console.log("==============================================================");
  console.log(
    `Year: ${year} | Countries: ${countries.length} | Laws: ${lawReport.lawsAudited} | Tax sliders: ${taxReport.taxSlidersAudited}`
  );
  console.log(
    `Score: ${suiteReport.counts.pass} PASS | ${suiteReport.counts.warn} WARN | ${suiteReport.counts.fail} FAIL | Total flags: ${suiteReport.counts.totalFlags}\n`
  );

  for (const q of suiteReport.scorecard) {
    console.log(`[${q.status.padEnd(4)}] ${q.id} (${q.category}) — ${q.question}`);
    console.log(`       ${q.headlineMetric} :: ${q.eli5Finding}`);
  }

  console.log("\n--- Top Cross-Channel Bang-for-Buck Showdowns ---");
  for (const s of comparativeReport.showdowns.slice(0, 5)) {
    console.log(`  ${s.eli5Summary}`);
  }

  console.log("\n--- Top Corporate Margin Shockwaves (+30 pts by Category) ---");
  for (const c of marginReport.categories) {
    console.log(
      `  ${c.category.padEnd(15)} -> ${c.topSector.padEnd(20)} ${c.topDeltaPp >= 0 ? "+" : ""}${c.topDeltaPp.toFixed(2)} pp`
    );
  }

  console.log("\n--- Top 5 Deficit-Trap Laws ---");
  for (const r of approvalReport.deficitTrapLaws.slice(0, 5)) {
    console.log(
      `  ${r.countryId}:${r.lawId} | cost=${(r.fullCostPctGdp * 100).toFixed(2)}% GDP | +${r.approvalGainCenter.toFixed(2)} app | ${r.fiscalDeficitPenalty.toFixed(1)} deficit = ${r.netApprovalIfDeficitFinanced.toFixed(2)} net`
    );
  }

  if (!noHtml) {
    console.log(`\nInteractive HTML dashboard written to: ${resolve(htmlPath)}`);
  }
}

main();
