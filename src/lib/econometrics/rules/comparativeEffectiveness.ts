/**
 * Cross-channel comparative effectiveness ("bang-for-buck showdowns") and the
 * 12-question Economist's Report Card synthesizing all audit layers.
 */

import type {
  AppropriationsDeliveryReport,
  CorporateMarginShockReport,
  VoterApprovalRoiReport,
} from "./approvalAndMarginsAudit";
import type { CatalogAuditReport } from "./catalogAudit";
import { testHypothesis } from "./hypothesisEngine";
import type { BalanceFlag } from "./redFlags";
import {
  generateSyntheticEconometricPanel,
  type SpendingChannelName,
  type SpendingElasticityReport,
} from "./spendingElasticity";
import type { TaxLafferAuditReport } from "./taxLafferAudit";

export interface ShowdownContender {
  channel: SpendingChannelName;
  deltaFromBaseline: number;
  deltaPerPctGdp: number;
  absEfficiencyPerPctGdp: number;
}

export interface ComparativeShowdown {
  nodeId: string;
  multiplier: number;
  winner: SpendingChannelName;
  runnerUp: SpendingChannelName;
  costAdvantageRatio: number;
  contenders: ShowdownContender[];
  eli5Summary: string;
}

export interface ComparativeEffectivenessReport {
  multiplier: number;
  showdowns: ComparativeShowdown[];
}

export function runComparativeEffectiveness(
  spendReport: SpendingElasticityReport
): ComparativeEffectivenessReport {
  const multiplier = spendReport.multipliers.includes(2)
    ? 2
    : (spendReport.multipliers.find((m) => m > 1) ??
      spendReport.multipliers[spendReport.multipliers.length - 1]);

  const byNode = new Map<string, ShowdownContender[]>();
  for (const ch of spendReport.channels) {
    const tier = ch.tiers.find((t) => t.multiplier === multiplier);
    if (!tier) continue;
    for (const out of tier.outcomes) {
      if (Math.abs(out.deltaFromBaseline) <= 1e-3 || out.deltaPerPctGdp === null) continue;
      const absEff = Math.abs(out.deltaPerPctGdp);
      if (!(absEff > 1e-5)) continue;
      const list = byNode.get(out.nodeId) ?? [];
      list.push({
        channel: ch.channel,
        deltaFromBaseline: out.deltaFromBaseline,
        deltaPerPctGdp: out.deltaPerPctGdp,
        absEfficiencyPerPctGdp: absEff,
      });
      byNode.set(out.nodeId, list);
    }
  }

  const showdowns: ComparativeShowdown[] = [];
  for (const [nodeId, list] of byNode) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => b.absEfficiencyPerPctGdp - a.absEfficiencyPerPctGdp);
    const winner = sorted[0];
    const runnerUp = sorted[1];
    const ratio = winner.absEfficiencyPerPctGdp / runnerUp.absEfficiencyPerPctGdp;
    showdowns.push({
      nodeId,
      multiplier,
      winner: winner.channel,
      runnerUp: runnerUp.channel,
      costAdvantageRatio: ratio,
      contenders: sorted,
      eli5Summary: `To move ${nodeId}, "${winner.channel}" gives ${ratio.toFixed(2)}x more bang per +1% GDP than "${runnerUp.channel}".`,
    });
  }

  showdowns.sort((a, b) => b.costAdvantageRatio - a.costAdvantageRatio);
  return { multiplier, showdowns };
}

export type QuestionStatus = "PASS" | "WARN" | "FAIL";

export interface EconomistQuestionCard {
  id: string;
  category: string;
  question: string;
  status: QuestionStatus;
  headlineMetric: string;
  eli5Finding: string;
}

export interface EconomistSuiteInput {
  lawReport: CatalogAuditReport;
  spendReport: SpendingElasticityReport;
  taxReport: TaxLafferAuditReport;
  approvalReport: VoterApprovalRoiReport;
  marginReport: CorporateMarginShockReport;
  deliveryReport: AppropriationsDeliveryReport;
  comparativeReport: ComparativeEffectivenessReport;
}

export interface EconomistSuiteReport {
  scorecard: EconomistQuestionCard[];
  counts: { pass: number; warn: number; fail: number; totalFlags: number };
  allFlags: BalanceFlag[];
}

export function runEconomistSuite(input: EconomistSuiteInput): EconomistSuiteReport {
  const panel = generateSyntheticEconometricPanel();
  const q1 = testHypothesis(panel, {
    x: "spending.healthcare.pctGdp",
    y: "healthcare.preventableMortality",
    method: "dose_response",
    expectedDirection: "negative",
  });
  const q3 = testHypothesis(panel, {
    x: "spending.healthcare.pctGdp",
    y: "healthcare.lifeExpectancy",
    method: "panel_fe",
    expectedDirection: "positive",
  });

  const hc = input.spendReport.channels.find((c) => c.channel === "healthcare");
  const hc1 = hc?.tiers.find((t) => t.multiplier === 1);
  const hc2 = hc?.tiers.find((t) => t.multiplier === 2);
  const hc4 = hc?.tiers.find((t) => t.multiplier === 4);

  const edu = input.spendReport.channels.find((c) => c.channel === "education");
  const edu2 = edu?.tiers.find((t) => t.multiplier === 2);
  const eduIncar = edu2?.outcomes.find((o) => o.nodeId === "publicSafety.incarcerationRate");
  const eduMort = edu2?.outcomes.find((o) => o.nodeId === "healthcare.preventableMortality");

  const env = input.spendReport.channels.find((c) => c.channel === "environment");
  const env4 = env?.tiers.find((t) => t.multiplier === 4);
  const envLeDelta =
    env?.trackedCrossLinks?.["healthcare.lifeExpectancy"] ??
    env4?.outcomes.find((o) => o.nodeId === "healthcare.lifeExpectancy")?.deltaFromBaseline ??
    0;

  const topShowdown = input.comparativeReport.showdowns[0];
  const sampleSales = input.taxReport.salesTaxDrag[0];
  const salesAt30 = sampleSales?.points.find((p) => p.salesTaxPct === 30);
  const sampleLaffer = input.taxReport.lafferCurves[0];
  const aboveKnee = sampleLaffer?.points.find((p) => p.rawSharePct === 60);
  const overfund2x = input.deliveryReport.curve.find((c) => c.fundingRatio === 2);
  const deadCorpCats = input.marginReport.categories.filter((c) => c.maxAbsDeltaPp < 1e-4);
  const COMMAND_REGIMES = new Set(["RU", "DD", "CN"]);
  const marketSkews = input.lawReport.crossCountrySkew.filter(
    (s) => !COMMAND_REGIMES.has(s.maxCountry) && !COMMAND_REGIMES.has(s.minCountry)
  );
  const worstMarketSkew = marketSkews[0];
  const worstSkew = input.lawReport.crossCountrySkew[0];

  const scorecard: EconomistQuestionCard[] = [
    {
      id: "Q01",
      category: "Health",
      question: "Does healthcare spending cut preventable mortality (with diminishing returns)?",
      status: q1.primaryEstimate < 0 && q1.pValue < 0.05 ? "PASS" : "FAIL",
      headlineMetric: `slope=${q1.primaryEstimate.toFixed(2)}/pctGDP (R2=${q1.rSquared.toFixed(2)})`,
      eli5Finding: q1.interpretation,
    },
    {
      id: "Q02",
      category: "Health",
      question: "Does quadrupling healthcare spending keep cutting mortality risk?",
      status:
        (hc4?.mortalityModifierDeltaPct ?? 0) < -5
          ? (hc4?.saturation ?? 0) >= 0.8
            ? "WARN"
            : "PASS"
          : "FAIL",
      headlineMetric: `2x: ${(hc2?.mortalityModifierDeltaPct ?? 0).toFixed(2)}% | 4x: ${(hc4?.mortalityModifierDeltaPct ?? 0).toFixed(2)}% (sat ${((hc4?.saturation ?? 0) * 100).toFixed(0)}%)`,
      eli5Finding: `Going 1x -> 2x cuts mortality hazard by ${Math.abs(hc2?.mortalityModifierDeltaPct ?? 0).toFixed(1)}%, while 1x -> 4x reaches ${Math.abs(hc4?.mortalityModifierDeltaPct ?? 0).toFixed(1)}% (baseline ${hc1?.mortalityModifier?.toFixed(3) ?? "n/a"}).`,
    },
    {
      id: "Q03",
      category: "Health",
      question: "Does healthcare spending raise life expectancy (controlling for region)?",
      status: q3.verdict === "supported" ? "PASS" : "WARN",
      headlineMetric: `coef=+${q3.primaryEstimate.toFixed(4)} yrs/pctGDP (p<${q3.pValue < 0.001 ? "0.001" : q3.pValue.toFixed(3)})`,
      eli5Finding: q3.interpretation,
    },
    {
      id: "Q04",
      category: "Cross-System",
      question: "Does education spending reduce incarceration and preventable mortality?",
      status:
        (eduIncar?.deltaFromBaseline ?? 0) < 0 && (eduMort?.deltaFromBaseline ?? 0) < 0
          ? "PASS"
          : "WARN",
      headlineMetric: `incar=${(eduIncar?.deltaFromBaseline ?? 0).toFixed(1)}, mort=${(eduMort?.deltaFromBaseline ?? 0).toFixed(2)} @2x`,
      eli5Finding: `Doubling education budget shifts incarceration by ${(eduIncar?.deltaFromBaseline ?? 0).toFixed(1)} and preventable mortality by ${(eduMort?.deltaFromBaseline ?? 0).toFixed(2)}.`,
    },
    {
      id: "Q05",
      category: "Bang-for-Buck",
      question: "Where is one budget lever dramatically more cost-effective than another?",
      status: input.comparativeReport.showdowns.length > 0 ? "PASS" : "WARN",
      headlineMetric: topShowdown
        ? `${topShowdown.winner} ${topShowdown.costAdvantageRatio.toFixed(1)}x > ${topShowdown.runnerUp}`
        : "none",
      eli5Finding: topShowdown
        ? topShowdown.eli5Summary
        : "No shared cross-channel outcomes exceeded the comparison threshold.",
    },
    {
      id: "Q06",
      category: "Dead-Lever Check",
      question: "Does environment spending actually move life expectancy via air quality?",
      status: Math.abs(envLeDelta) >= 0.05 ? "PASS" : "FAIL",
      headlineMetric: `4x delta = ${envLeDelta.toFixed(3)} yrs`,
      eli5Finding:
        Math.abs(envLeDelta) < 0.05
          ? "No meaningful movement even at 4x environment spend — likely damped out by rounding grain or small weight."
          : `4x environment spend lifts life expectancy by ${envLeDelta.toFixed(2)} years.`,
    },
    {
      id: "Q07",
      category: "Taxes",
      question: "Do high sales/VAT taxes meaningfully slow cyclical GDP growth?",
      status: (salesAt30?.growthDragPp ?? 0) < -0.25 ? "PASS" : "WARN",
      headlineMetric: `30% VAT drag = ${(salesAt30?.growthDragPp ?? 0).toFixed(2)} pp`,
      eli5Finding: `At 30% sales tax in ${sampleSales?.countryId ?? "US"}, growth shifts by ${(salesAt30?.growthDragPp ?? 0).toFixed(2)} percentage points.`,
    },
    {
      id: "Q08",
      category: "Taxes",
      question: "Does the Laffer revenue cap compress extra taxes above the knee?",
      status:
        aboveKnee?.marginalYieldPerDollar !== null &&
        aboveKnee?.marginalYieldPerDollar !== undefined &&
        aboveKnee.marginalYieldPerDollar < 0.6
          ? "PASS"
          : "WARN",
      headlineMetric: `yield above ${sampleLaffer?.kneePct ?? 40}% = ${((aboveKnee?.marginalYieldPerDollar ?? 1) * 100).toFixed(0)}¢/$1`,
      eli5Finding: `Above the ${sampleLaffer?.kneePct ?? 40}% GDP knee, every extra $1 taxed only yields ${((aboveKnee?.marginalYieldPerDollar ?? 1) * 100).toFixed(0)} cents of net revenue.`,
    },
    {
      id: "Q09",
      category: "Trade",
      question: "Do steep tariffs drag down trade growth and domestic growth?",
      status: input.taxReport.tariffNegativeAtPct !== null ? "PASS" : "WARN",
      headlineMetric:
        input.taxReport.tariffNegativeAtPct !== null
          ? `trade < 0 at ${input.taxReport.tariffNegativeAtPct}% tariff`
          : "never negative <= 50%",
      eli5Finding:
        input.taxReport.tariffNegativeAtPct !== null
          ? `Tariffs push modeled trade growth negative starting at ${input.taxReport.tariffNegativeAtPct}%.`
          : "Trade growth stays positive across the 0% to 50% tariff sweep.",
    },
    {
      id: "Q10",
      category: "Delivery",
      question: "Does overfunding a law (1.5x -> 2.0x) hit sharp diminishing returns?",
      status: (overfund2x?.marginalStrengthPerExtraDollar ?? 1) < 0.25 ? "WARN" : "PASS",
      headlineMetric: `1.5x->2x = ${(overfund2x?.marginalStrengthPerExtraDollar ?? 0).toFixed(3)} strength/$1`,
      eli5Finding: `Funding a law to 200% lifts strength to ${(overfund2x?.effectStrength ?? 0).toFixed(2)}x, but the last 50% budget buys far less than the first 50%.`,
    },
    {
      id: "Q11",
      category: "Politics",
      question: "Can deficit-funded mega-laws wipe out their own voter approval gain?",
      status: input.approvalReport.deficitTrapLaws.length > 0 ? "WARN" : "PASS",
      headlineMetric: `${input.approvalReport.deficitTrapLaws.length} deficit-trap laws`,
      eli5Finding:
        input.approvalReport.deficitTrapLaws.length > 0
          ? `${input.approvalReport.deficitTrapLaws.length} law(s) cost enough that deficit backlash exceeds their own L0->L4 approval gain.`
          : "Every audited law still produces positive net approval even when deficit-financed.",
    },
    {
      id: "Q12",
      category: "Parity",
      question: "Are laws fairly priced within market economies and reaching corporate margins?",
      status:
        deadCorpCats.length > 0 || (worstMarketSkew && worstMarketSkew.ratio >= 8)
          ? "FAIL"
          : worstMarketSkew && worstMarketSkew.ratio >= 3
            ? "WARN"
            : "PASS",
      headlineMetric: `market skew=${worstMarketSkew ? `${worstMarketSkew.ratio.toFixed(1)}x` : "1.0x"} | dead corp cats=${deadCorpCats.length}`,
      eli5Finding:
        worstMarketSkew || worstSkew
          ? `Market peer max gap: ${worstMarketSkew ? `${worstMarketSkew.metricId} (${worstMarketSkew.maxCountry} pays ${worstMarketSkew.ratio.toFixed(1)}x ${worstMarketSkew.minCountry})` : "none >=3x"}. Cross-regime max (incl. NMP): ${worstSkew ? `${worstSkew.metricId} (${worstSkew.maxCountry} ${worstSkew.ratio.toFixed(1)}x ${worstSkew.minCountry})` : "none"}. Dead corp cats: ${deadCorpCats.length}.`
          : "Country pricing stays within tolerance across matching primary laws.",
    },
  ];

  const allFlags: BalanceFlag[] = [
    ...input.lawReport.flags,
    ...input.spendReport.flags,
    ...input.taxReport.flags,
    ...input.approvalReport.flags,
    ...input.marginReport.flags,
    ...input.deliveryReport.flags,
  ];

  return {
    scorecard,
    counts: {
      pass: scorecard.filter((q) => q.status === "PASS").length,
      warn: scorecard.filter((q) => q.status === "WARN").length,
      fail: scorecard.filter((q) => q.status === "FAIL").length,
      totalFlags: allFlags.length,
    },
    allFlags,
  };
}
