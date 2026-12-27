/**
 * Layer 1 CLI: Unified Law ROI & Metric-Engine Spending Elasticity Audit.
 *
 * Usage:
 *   npm run audit:law-balance
 *   npm run audit:law-balance -- --country=US,UK,JP --year=2027 --category=health
 *   npm run audit:law-balance -- --turns=240 --out=.cache/balance-audit --fail-on-critical
 */

import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";
import { runPoliticalLawRoiAudit } from "@/lib/econometrics/rules/catalogAudit";
import type { BalanceFlag } from "@/lib/econometrics/rules/redFlags";
import {
  SPENDING_CHANNELS,
  runSpendingElasticityAudit,
  type SpendingChannelName,
} from "@/lib/econometrics/rules/spendingElasticity";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import type { PoliticalMetricCategoryId } from "@/lib/politicalMetrics/types";
import { loadSeedFiscalBases } from "./econometrics/seedFiscalBases";

const args = process.argv.slice(2);
const getArg = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit?.slice(prefix.length);
};
const hasFlag = (name: string): boolean => args.includes(`--${name}`);

function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function pct(v: number, digits = 3): string {
  return `${(v * 100).toFixed(digits)}%`;
}

function main(): void {
  const year = Number.parseInt(getArg("year") ?? "2027", 10);
  const turns = Number.parseInt(getArg("turns") ?? "240", 10);
  const countryArg = getArg("country");
  const categoryArg = getArg("category") as PoliticalMetricCategoryId | undefined;
  const outDir = getArg("out");
  const jsonMode = hasFlag("json");
  const failOnCritical = hasFlag("fail-on-critical");

  const countryFilter = countryArg
    ? (countryArg.split(",").map((c) => c.trim().toUpperCase()) as LawCountryId[])
    : undefined;

  const loaded = loadSeedFiscalBases(year, countryFilter);
  if (loaded.length === 0) {
    throw new Error(`No fiscal seed bases found for year=${year} countries=${countryArg ?? "all"}`);
  }

  const lawReport = runPoliticalLawRoiAudit({
    countries: loaded.map((c) => ({ countryId: c.countryId, base: c.base })),
    year,
    category: categoryArg,
  });

  const channelFilter = categoryArg
    ? SPENDING_CHANNELS.filter(
        (ch) =>
          ch === categoryArg ||
          (categoryArg === "health" && ch === "healthcare") ||
          (categoryArg === "order" && ch === "publicSafety") ||
          (categoryArg === "society" && ch === "social")
      )
    : undefined;

  const spendReport = runSpendingElasticityAudit({
    channels: channelFilter?.length ? (channelFilter as SpendingChannelName[]) : undefined,
    turns,
  });

  const allFlags: BalanceFlag[] = [...lawReport.flags, ...spendReport.flags];
  const criticalCount = allFlags.filter((f) => f.severity === "critical").length;
  const warnCount = allFlags.filter((f) => f.severity === "warn").length;
  const infoCount = allFlags.filter((f) => f.severity === "info").length;

  const payload = {
    summary: {
      year,
      turns,
      countriesAudited: lawReport.countriesAudited,
      lawsAudited: lawReport.lawsAudited,
      lawStepsAudited: lawReport.steps.length,
      spendingChannelsAudited: spendReport.channels.length,
      flags: { total: allFlags.length, critical: criticalCount, warn: warnCount, info: infoCount },
    },
    lawReport,
    spendReport,
  };

  if (outDir) {
    const abs = resolve(outDir);
    mkdirSync(abs, { recursive: true });

    const lawCsvLines = [
      [
        "countryId",
        "lawId",
        "kind",
        "category",
        "fromLevel",
        "toLevel",
        "baselineLevel",
        "stepCostPctGdp",
        "stepNetCostPctGdp",
        "stepPoints",
        "costPctGdpPerPoint",
        "costPerPointRatioVsPrev",
        "incomeBandIndex",
      ].join(","),
      ...lawReport.steps.map((r) =>
        [
          r.countryId,
          r.lawId,
          r.kind,
          r.category,
          r.fromLevel,
          r.toLevel,
          r.baselineLevel,
          r.stepCostPctGdp.toFixed(6),
          r.stepNetCostPctGdp.toFixed(6),
          r.stepPoints.toFixed(4),
          r.costPctGdpPerPoint?.toFixed(6) ?? "",
          r.costPerPointRatioVsPrev?.toFixed(4) ?? "",
          r.incomeBandIndex.toFixed(4),
        ]
          .map(csvCell)
          .join(",")
      ),
    ];
    writeFileSync(resolve(abs, "law-roi.csv"), lawCsvLines.join("\n"));

    const spendCsvLines = [
      [
        "channel",
        "multiplier",
        "perCapitaSpend",
        "pctGdp",
        "saturation",
        "nodeId",
        "politicalFamily",
        "baselineValue",
        "finalValue",
        "deltaFromBaseline",
        "deltaPerPctGdp",
        "arcElasticityVsBaseline",
        "efficiencyRatioVsBaseline",
      ].join(","),
      ...spendReport.channels.flatMap((ch) =>
        ch.tiers.flatMap((t) =>
          t.outcomes.map((o) =>
            [
              ch.channel,
              t.multiplier,
              t.perCapitaSpend.toFixed(2),
              t.pctGdp.toFixed(3),
              t.saturation.toFixed(4),
              o.nodeId,
              o.politicalFamily ?? "",
              o.baselineValue.toFixed(4),
              o.finalValue.toFixed(4),
              o.deltaFromBaseline.toFixed(4),
              o.deltaPerPctGdp?.toFixed(4) ?? "",
              o.arcElasticityVsBaseline?.toFixed(4) ?? "",
              o.efficiencyRatioVsBaseline?.toFixed(4) ?? "",
            ]
              .map(csvCell)
              .join(",")
          )
        )
      ),
    ];
    writeFileSync(resolve(abs, "spending-elasticity.csv"), spendCsvLines.join("\n"));
    writeFileSync(resolve(abs, "balance-flags.json"), JSON.stringify(allFlags, null, 2));
  }

  if (jsonMode) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log("==============================================================");
    console.log("  AHDGame Unified Law ROI & Spending Elasticity Audit");
    console.log("==============================================================");
    console.log(
      `Year: ${year} | Horizon: ${turns} turns | Countries: ${lawReport.countriesAudited} | Laws: ${lawReport.lawsAudited} | Law steps: ${lawReport.steps.length}`
    );
    console.log(
      `Flags: ${allFlags.length} total (${criticalCount} critical, ${warnCount} warn, ${infoCount} info)`
    );

    console.log("\n--- Country Law Cost-per-Point Summary ---");
    for (const cs of lawReport.countrySummaries) {
      const med =
        cs.medianCostPctGdpPerPoint !== null
          ? `${(cs.medianCostPctGdpPerPoint * 100).toFixed(4)}% GDP/pt`
          : "n/a";
      console.log(
        `  ${cs.countryId}: laws=${cs.lawsAudited}, bandIndex=${cs.incomeBandIndex.toFixed(2)}, median=${med}, flags=${cs.flagCounts.critical}C/${cs.flagCounts.warn}W`
      );
    }

    console.log("\n--- Top 10 Worst Marginal-ROI Law Steps ---");
    for (const row of lawReport.worstMarginalRoi.slice(0, 10)) {
      console.log(
        `  ${row.countryId}:${row.lawId} L${row.fromLevel}->L${row.toLevel} | +${pct(row.stepCostPctGdp, 2)} GDP for +${row.stepPoints.toFixed(2)} pts | ${((row.costPctGdpPerPoint ?? 0) * 100).toFixed(3)}% GDP/pt${row.costPerPointRatioVsPrev ? ` (${row.costPerPointRatioVsPrev.toFixed(1)}x prior)` : ""}`
      );
    }

    if (lawReport.crossCountrySkew.length > 0) {
      console.log("\n--- Top 10 Cross-Country Cost-per-Point Skew ---");
      for (const sk of lawReport.crossCountrySkew.slice(0, 10)) {
        console.log(
          `  ${sk.metricId}: ${sk.maxCountry} pays ${sk.ratio.toFixed(1)}x ${sk.minCountry} (${(sk.maxCostPctGdpPerPoint * 100).toFixed(4)}% vs ${(sk.minCostPctGdpPerPoint * 100).toFixed(4)}% GDP/pt)`
        );
      }
    }

    console.log("\n--- Metric-Engine Spending Elasticity (1x vs 2x vs 4x) ---");
    for (const ch of spendReport.channels) {
      const t1 = ch.tiers.find((t) => t.multiplier === 1);
      const t2 = ch.tiers.find((t) => t.multiplier === 2);
      const t4 = ch.tiers.find((t) => t.multiplier === 4);
      console.log(
        `\n  [${ch.channel}] halfSat=$${ch.halfSat} | baseline=$${ch.baselinePerCapita}/cap (${ch.baselinePctGdp.toFixed(2)}% GDP, ${(ch.baselineSaturation * 100).toFixed(1)}% saturated)`
      );
      if (ch.channel === "healthcare" && t1 && t2 && t4) {
        console.log(
          `    mortalityModifier: 1x=${t1.mortalityModifier?.toFixed(4)} | 2x=${t2.mortalityModifier?.toFixed(4)} (${t2.mortalityModifierDeltaPct?.toFixed(2)}%) | 4x=${t4.mortalityModifier?.toFixed(4)} (${t4.mortalityModifierDeltaPct?.toFixed(2)}%, ${t4.mortalityDeltaPctPerPctGdp?.toFixed(3)}% per +1% GDP)`
        );
      }
      const directAndSame = (t4?.outcomes ?? []).filter((o) => o.relation !== "indirect");
      for (const out of directAndSame.slice(0, 5)) {
        const o2 = t2?.outcomes.find((x) => x.nodeId === out.nodeId);
        const eff4 =
          out.efficiencyRatioVsBaseline !== null
            ? `${(out.efficiencyRatioVsBaseline * 100).toFixed(1)}% eff`
            : "n/a";
        console.log(
          `    [${out.relation}] ${out.nodeId}: base=${out.baselineValue.toFixed(2)} | 2x d=${(o2?.deltaFromBaseline ?? 0).toFixed(2)} | 4x d=${out.deltaFromBaseline.toFixed(2)} (${eff4})`
        );
      }
      const indirect = (t4?.outcomes ?? []).filter(
        (o) => o.relation === "indirect" && Math.abs(o.deltaFromBaseline) >= 0.05
      );
      if (indirect.length > 0) {
        const summary = indirect
          .slice(0, 4)
          .map(
            (o) =>
              `${o.nodeId} ${o.deltaFromBaseline >= 0 ? "+" : ""}${o.deltaFromBaseline.toFixed(2)}`
          )
          .join(", ");
        console.log(
          `    indirect spillovers (4x): ${summary}${indirect.length > 4 ? ` (+${indirect.length - 4} more)` : ""}`
        );
      }
    }

    const flagCountsByCode = new Map<string, number>();
    for (const f of allFlags) {
      flagCountsByCode.set(f.code, (flagCountsByCode.get(f.code) ?? 0) + 1);
    }
    console.log("\n--- Red-Flag Counts by Code ---");
    for (const [code, count] of [...flagCountsByCode.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${code}: ${count}`);
    }

    if (outDir) {
      console.log(`\nArtifacts written to: ${resolve(outDir)}`);
    }
    console.log(
      '\nTip: run "npm run audit:economist" for the 12-question report card and interactive HTML dashboard.'
    );
  }

  if (failOnCritical && criticalCount > 0) {
    process.exitCode = 1;
  }
}

main();
