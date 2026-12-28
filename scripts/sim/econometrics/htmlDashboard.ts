/**
 * Generates a self-contained single-file HTML dashboard for the AHDGame
 * Econometrics & Law Balance Lab (zero external CDN or network dependencies).
 */

import type {
  AppropriationsDeliveryReport,
  CorporateMarginShockReport,
  VoterApprovalRoiReport,
} from "@/lib/econometrics/rules/approvalAndMarginsAudit";
import type { CatalogAuditReport } from "@/lib/econometrics/rules/catalogAudit";
import type {
  ComparativeEffectivenessReport,
  EconomistSuiteReport,
} from "@/lib/econometrics/rules/comparativeEffectiveness";
import type { SpendingElasticityReport } from "@/lib/econometrics/rules/spendingElasticity";
import type { TaxLafferAuditReport } from "@/lib/econometrics/rules/taxLafferAudit";

export interface DashboardBundle {
  year: number;
  turns: number;
  lawReport: CatalogAuditReport;
  spendReport: SpendingElasticityReport;
  taxReport: TaxLafferAuditReport;
  approvalReport: VoterApprovalRoiReport;
  marginReport: CorporateMarginShockReport;
  deliveryReport: AppropriationsDeliveryReport;
  comparativeReport: ComparativeEffectivenessReport;
  suiteReport: EconomistSuiteReport;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/<\//g, "<\\/");
}

function renderLineChartSvg(params: {
  title: string;
  xLabel: string;
  yLabel: string;
  series: Array<{ name: string; color: string; points: Array<{ x: number; y: number }> }>;
  yUnit?: string;
}): string {
  const width = 520;
  const height = 220;
  const pad = { l: 54, r: 18, t: 28, b: 36 };
  const allPts = params.series.flatMap((s) => s.points);
  if (allPts.length === 0) return "";
  const minX = Math.min(...allPts.map((p) => p.x));
  const maxX = Math.max(...allPts.map((p) => p.x));
  const rawMinY = Math.min(...allPts.map((p) => p.y));
  const rawMaxY = Math.max(...allPts.map((p) => p.y));
  const spanY = rawMaxY - rawMinY || 1;
  const minY = rawMinY - spanY * 0.08;
  const maxY = rawMaxY + spanY * 0.08;
  const sx = (x: number) => pad.l + ((x - minX) / (maxX - minX || 1)) * (width - pad.l - pad.r);
  const sy = (y: number) =>
    height - pad.b - ((y - minY) / (maxY - minY || 1)) * (height - pad.t - pad.b);

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const val = minY + (maxY - minY) * f;
      const y = sy(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${width - pad.r}" y2="${y.toFixed(1)}" stroke="#263043" stroke-dasharray="3,3"/>
      <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10">${val.toFixed(2)}${esc(params.yUnit ?? "")}</text>`;
    })
    .join("");

  const paths = params.series
    .map((s) => {
      const d = s.points
        .map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`)
        .join(" ");
      const dots = s.points
        .map(
          (p) =>
            `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3.5" fill="${s.color}"><title>${esc(s.name)}: x=${p.x}, y=${p.y.toFixed(3)}</title></circle>`
        )
        .join("");
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4"/>${dots}`;
    })
    .join("");

  const xTicks = params.series[0].points
    .map(
      (p) =>
        `<text x="${sx(p.x).toFixed(1)}" y="${height - pad.b + 15}" text-anchor="middle" fill="#94a3b8" font-size="10">${p.x}</text>`
    )
    .join("");

  const legend = params.series
    .map(
      (s) =>
        `<span class="legend-item"><span class="dot" style="background:${s.color}"></span>${esc(s.name)}</span>`
    )
    .join("");

  return `<div class="card chart-card">
    <div class="chart-head"><h3>${esc(params.title)}</h3><div class="legend">${legend}</div></div>
    <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="${esc(params.title)}">
      ${gridLines}
      <line x1="${pad.l}" y1="${height - pad.b}" x2="${width - pad.r}" y2="${height - pad.b}" stroke="#475569"/>
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${height - pad.b}" stroke="#475569"/>
      ${paths}
      ${xTicks}
      <text x="${(width + pad.l - pad.r) / 2}" y="${height - 4}" text-anchor="middle" fill="#cbd5e1" font-size="10">${esc(params.xLabel)}</text>
      <text x="12" y="${(height - pad.b + pad.t) / 2}" text-anchor="middle" fill="#cbd5e1" font-size="10" transform="rotate(-90 12 ${(height - pad.b + pad.t) / 2})">${esc(params.yLabel)}</text>
    </svg>
  </div>`;
}

export function renderEconometricsHtmlDashboard(bundle: DashboardBundle): string {
  const {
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
  } = bundle;

  const hc = spendReport.channels.find((c) => c.channel === "healthcare");
  const hcMortChart = renderLineChartSvg({
    title: "Healthcare Spend vs. Mortality Hazard & Saturation",
    xLabel: "Spending Multiplier (vs Baseline)",
    yLabel: "Mortality Mod",
    series: [
      {
        name: "Mortality Modifier (lower=better)",
        color: "#38bdf8",
        points: (hc?.tiers ?? []).map((t) => ({ x: t.multiplier, y: t.mortalityModifier ?? 1 })),
      },
      {
        name: "Channel Saturation (0-1)",
        color: "#f59e0b",
        points: (hc?.tiers ?? []).map((t) => ({ x: t.multiplier, y: t.saturation })),
      },
    ],
  });

  const delivChart = renderLineChartSvg({
    title: "Appropriations Funding vs. Law Delivery Strength",
    xLabel: "Funding Ratio (1.0 = Fully Funded)",
    yLabel: "Strength / Eff",
    series: [
      {
        name: "Effect Strength",
        color: "#34d399",
        points: deliveryReport.curve.map((c) => ({ x: c.fundingRatio, y: c.effectStrength })),
      },
      {
        name: "Strength per Dollar",
        color: "#a78bfa",
        points: deliveryReport.curve
          .filter((c) => c.efficiencyPerDollar !== null)
          .map((c) => ({ x: c.fundingRatio, y: c.efficiencyPerDollar ?? 0 })),
      },
    ],
  });

  const usLaffer =
    taxReport.lafferCurves.find((c) => c.countryId === "US") ?? taxReport.lafferCurves[0];
  const lafferChart = renderLineChartSvg({
    title: `Era Laffer Revenue Cap (${usLaffer?.countryId ?? "US"})`,
    xLabel: "Raw Tax Share (% GDP)",
    yLabel: "Effective (% GDP)",
    series: [
      {
        name: "Uncapped Raw",
        color: "#64748b",
        points: (usLaffer?.points ?? []).map((p) => ({ x: p.rawSharePct, y: p.rawSharePct })),
      },
      {
        name: "Effective After Cap",
        color: "#f43f5e",
        points: (usLaffer?.points ?? []).map((p) => ({ x: p.rawSharePct, y: p.effectiveSharePct })),
      },
    ],
  });

  const tariffChart = renderLineChartSvg({
    title: "Tariff Rate vs. Modeled Trade Growth",
    xLabel: "Tariff Rate (%)",
    yLabel: "Trade Growth (%)",
    series: [
      {
        name: "Trade Growth",
        color: "#fb7185",
        points: taxReport.tariffDrag.map((p) => ({ x: p.tariffPct, y: p.tradeGrowth })),
      },
    ],
  });

  const scorecardHtml = suiteReport.scorecard
    .map(
      (q) => `<div class="q-card status-${q.status.toLowerCase()}">
        <div class="q-top">
          <span class="q-id">${esc(q.id)} · ${esc(q.category)}</span>
          <span class="pill pill-${q.status.toLowerCase()}">${esc(q.status)}</span>
        </div>
        <div class="q-title">${esc(q.question)}</div>
        <div class="q-metric">${esc(q.headlineMetric)}</div>
        <div class="q-body">${esc(q.eli5Finding)}</div>
      </div>`
    )
    .join("");

  const showdownHtml = comparativeReport.showdowns
    .slice(0, 12)
    .map(
      (s) => `<div class="card showdown-card">
        <div class="showdown-title">${esc(s.nodeId)}</div>
        <div class="showdown-win">${esc(s.winner)} beats ${esc(s.runnerUp)} by <strong>${s.costAdvantageRatio.toFixed(2)}x</strong></div>
        <div class="showdown-sub">${esc(s.eli5Summary)}</div>
      </div>`
    )
    .join("");

  const marginHeader = marginReport.sectors.map((s) => `<th>${esc(s.slice(0, 6))}</th>`).join("");
  const marginRows = marginReport.categories
    .map((cat) => {
      const cells = marginReport.sectors
        .map((sec) => {
          const val = cat.bySector[sec] ?? 0;
          const intensity = Math.min(1, Math.abs(val) / 2.0);
          const bg =
            val > 0.001
              ? `rgba(16, 185, 129, ${(0.12 + intensity * 0.72).toFixed(2)})`
              : val < -0.001
                ? `rgba(244, 63, 94, ${(0.12 + intensity * 0.72).toFixed(2)})`
                : "rgba(30, 41, 59, 0.4)";
          return `<td style="background:${bg}" title="${esc(cat.category)} -> ${esc(sec)}: ${val.toFixed(3)} pp">${val === 0 ? "0" : val.toFixed(2)}</td>`;
        })
        .join("");
      return `<tr><th class="row-head">${esc(cat.category)}</th>${cells}</tr>`;
    })
    .join("");

  const approvalTopRows = approvalReport.topApprovalRoi
    .slice(0, 10)
    .map(
      (r) =>
        `<tr><td>${esc(r.countryId)}</td><td>${esc(r.lawId)}</td><td>${(r.fullCostPctGdp * 100).toFixed(3)}%</td><td>+${r.approvalGainCenter.toFixed(2)}</td><td>${r.approvalPerPctGdpCenter?.toFixed(1) ?? "n/a"}</td></tr>`
    )
    .join("");

  const deficitTrapRows = approvalReport.deficitTrapLaws
    .slice(0, 10)
    .map(
      (r) =>
        `<tr><td>${esc(r.countryId)}</td><td>${esc(r.lawId)}</td><td>${(r.fullCostPctGdp * 100).toFixed(2)}%</td><td>+${r.approvalGainCenter.toFixed(2)}</td><td>${r.fiscalDeficitPenalty.toFixed(1)}</td><td class="neg">${r.netApprovalIfDeficitFinanced.toFixed(2)}</td></tr>`
    )
    .join("");

  const skewRows = lawReport.crossCountrySkew
    .slice(0, 15)
    .map(
      (s) =>
        `<tr><td>${esc(s.metricId)}</td><td>${esc(s.maxCountry)}</td><td>${esc(s.minCountry)}</td><td>${s.ratio.toFixed(1)}x</td><td>${(s.maxCostPctGdpPerPoint * 100).toFixed(4)}%</td><td>${(s.minCostPctGdpPerPoint * 100).toFixed(4)}%</td></tr>`
    )
    .join("");

  const spendImpactRows = spendReport.channels
    .map((ch) => {
      const t2 = ch.tiers.find((t) => t.multiplier === 2);
      const t4 = ch.tiers.find((t) => t.multiplier === 4);
      const rows = (t4?.outcomes ?? [])
        .filter((o) => o.relation !== "indirect" || Math.abs(o.deltaFromBaseline) >= 0.05)
        .slice(0, 6)
        .map((o) => {
          const o2 = t2?.outcomes.find((x) => x.nodeId === o.nodeId);
          const badgeCls =
            o.relation === "direct"
              ? "pill-pass"
              : o.relation === "same_category"
                ? "pill-info"
                : "pill-warn";
          const eff =
            o.efficiencyRatioVsBaseline !== null
              ? `${(o.efficiencyRatioVsBaseline * 100).toFixed(1)}%`
              : "n/a";
          return `<tr><td>${esc(ch.channel)}</td><td>${(ch.baselineSaturation * 100).toFixed(0)}%</td><td><span class="pill ${badgeCls}">${esc(o.relation)}</span></td><td>${esc(o.nodeId)}</td><td>${o.baselineValue.toFixed(2)}</td><td>${(o2?.deltaFromBaseline ?? 0).toFixed(2)}</td><td>${o.deltaFromBaseline.toFixed(2)}</td><td>${eff}</td></tr>`;
        });
      return rows.join("");
    })
    .join("");

  const flagCodes = [...new Set(suiteReport.allFlags.map((f) => f.code))].sort();
  const countries = [
    ...new Set(suiteReport.allFlags.map((f) => f.countryId).filter(Boolean)),
  ].sort();

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>AHDGame Econometrics & Balance Dashboard (${year})</title>
<style>
  :root { --bg:#0b1120; --panel:#111a2e; --border:#24324d; --text:#e2e8f0; --muted:#94a3b8; --pass:#10b981; --warn:#f59e0b; --fail:#f43f5e; --accent:#38bdf8; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); line-height:1.45; }
  header { padding:24px 32px; border-bottom:1px solid var(--border); background:linear-gradient(180deg,#111a2e,#0b1120); }
  h1 { margin:0 0 4px; font-size:24px; }
  h2 { margin:28px 0 12px; font-size:18px; color:#f8fafc; border-left:3px solid var(--accent); padding-left:10px; }
  h3 { margin:0; font-size:14px; color:#f8fafc; }
  .sub { color:var(--muted); font-size:13px; }
  main { max-width:1360px; margin:0 auto; padding:20px 28px 60px; }
  .kpi-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-bottom:20px; }
  .kpi { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:14px 16px; }
  .kpi .lbl { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; }
  .kpi .val { font-size:26px; font-weight:700; margin-top:4px; }
  .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(460px,1fr)); gap:14px; }
  .q-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:12px; }
  .card, .q-card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:14px 16px; }
  .q-card.status-pass { border-top:3px solid var(--pass); }
  .q-card.status-warn { border-top:3px solid var(--warn); }
  .q-card.status-fail { border-top:3px solid var(--fail); }
  .q-top { display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; }
  .q-id { font-size:11px; color:var(--muted); font-weight:600; }
  .q-title { font-size:14px; font-weight:600; margin-bottom:4px; }
  .q-metric { font-size:12px; font-family:ui-monospace,Consolas,monospace; color:var(--accent); margin-bottom:6px; }
  .q-body { font-size:12.5px; color:#cbd5e1; }
  .pill { font-size:10px; font-weight:700; padding:2px 8px; border-radius:999px; }
  .pill-pass { background:rgba(16,185,129,.18); color:#34d399; }
  .pill-warn { background:rgba(245,158,11,.18); color:#fbbf24; }
  .pill-fail, .pill-critical { background:rgba(244,63,94,.2); color:#fb7185; }
  .pill-info { background:rgba(56,189,248,.18); color:#7dd3fc; }
  .chart-head { display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px; align-items:center; margin-bottom:8px; }
  .legend { display:flex; gap:10px; font-size:11px; color:var(--muted); }
  .legend-item { display:inline-flex; align-items:center; gap:5px; }
  .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
  .chart-svg { width:100%; height:auto; display:block; }
  .showdown-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:10px; }
  .showdown-title { font-family:ui-monospace,Consolas,monospace; font-size:12px; color:var(--accent); }
  .showdown-win { font-size:14px; margin:4px 0; }
  .showdown-sub { font-size:12px; color:var(--muted); }
  .table-wrap { overflow-x:auto; background:var(--panel); border:1px solid var(--border); border-radius:10px; }
  table { width:100%; border-collapse:collapse; font-size:12px; }
  th, td { padding:7px 10px; border-bottom:1px solid var(--border); text-align:left; white-space:nowrap; }
  th { color:var(--muted); font-weight:600; background:#0f172a; }
  th.row-head { position:sticky; left:0; background:#0f172a; color:var(--text); }
  td.neg { color:#fb7185; font-weight:600; }
  .filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
  input, select { background:var(--panel); color:var(--text); border:1px solid var(--border); border-radius:8px; padding:7px 10px; font-size:12.5px; }
</style>
</head>
<body>
<header>
  <h1>AHDGame Econometrics &amp; Balance Dashboard</h1>
  <div class="sub">Year ${year} &middot; ${turns}-turn horizon &middot; ${lawReport.countriesAudited} countries &middot; ${lawReport.lawsAudited} program laws &middot; ${taxReport.taxSlidersAudited} tax sliders &middot; Pure rules audit (zero external deps)</div>
</header>
<main>
  <div class="kpi-grid">
    <div class="kpi"><div class="lbl">Economist PASS</div><div class="val" style="color:var(--pass)">${suiteReport.counts.pass}/12</div></div>
    <div class="kpi"><div class="lbl">Economist WARN</div><div class="val" style="color:var(--warn)">${suiteReport.counts.warn}</div></div>
    <div class="kpi"><div class="lbl">Economist FAIL</div><div class="val" style="color:var(--fail)">${suiteReport.counts.fail}</div></div>
    <div class="kpi"><div class="lbl">Total Red Flags</div><div class="val">${suiteReport.counts.totalFlags}</div></div>
    <div class="kpi"><div class="lbl">Deficit-Trap Laws</div><div class="val" style="color:var(--warn)">${approvalReport.deficitTrapLaws.length}</div></div>
    <div class="kpi"><div class="lbl">Cross-Channel Showdowns</div><div class="val" style="color:var(--accent)">${comparativeReport.showdowns.length}</div></div>
  </div>

  <h2>Economist's 12-Question Report Card</h2>
  <div class="q-grid">${scorecardHtml}</div>

  <h2>Curves: Health, Appropriations, Laffer Cap &amp; Tariffs</h2>
  <div class="grid-2">${hcMortChart}${delivChart}${lafferChart}${tariffChart}</div>

  <h2>Spending Channel Direct vs. Indirect Impacts (1x &rarr; 2x &rarr; 4x)</h2>
  <div class="table-wrap"><table><thead><tr><th>Channel</th><th>Base Sat</th><th>Relation</th><th>Metric</th><th>Base</th><th>2x &Delta;</th><th>4x &Delta;</th><th>4x Eff</th></tr></thead><tbody>${spendImpactRows}</tbody></table></div>

  <h2>Cross-Channel Bang-for-Buck Showdowns (${comparativeReport.multiplier}x spend)</h2>
  <div class="showdown-grid">${showdownHtml}</div>

  <h2>Corporate Sector Margin Shockwaves (+30 pts by policy category)</h2>
  <div class="table-wrap"><table><thead><tr><th>Category</th>${marginHeader}</tr></thead><tbody>${marginRows}</tbody></table></div>

  <h2>Voter Approval ROI &amp; Deficit Traps</h2>
  <div class="grid-2">
    <div class="table-wrap"><table><thead><tr><th colspan="5">Top 10 Approval ROI (pts per +1% GDP)</th></tr><tr><th>CC</th><th>Law</th><th>Cost</th><th>+App</th><th>App/%GDP</th></tr></thead><tbody>${approvalTopRows}</tbody></table></div>
    <div class="table-wrap"><table><thead><tr><th colspan="6">Top 10 Deficit-Trap Laws</th></tr><tr><th>CC</th><th>Law</th><th>Cost</th><th>+App</th><th>Deficit</th><th>Net</th></tr></thead><tbody>${deficitTrapRows || '<tr><td colspan="6">None detected</td></tr>'}</tbody></table></div>
  </div>

  <h2>Cross-Country Cost-per-Point Skew</h2>
  <div class="table-wrap"><table><thead><tr><th>Metric</th><th>Highest</th><th>Lowest</th><th>Ratio</th><th>High %GDP/pt</th><th>Low %GDP/pt</th></tr></thead><tbody>${skewRows || '<tr><td colspan="6">No skew >= 3x</td></tr>'}</tbody></table></div>

  <h2>Interactive Red-Flag Triage</h2>
  <div class="filters">
    <input id="q" type="search" placeholder="Search law, metric, summary..." style="min-width:260px"/>
    <select id="sev"><option value="">All severities</option><option value="critical">critical</option><option value="warn">warn</option><option value="info">info</option></select>
    <select id="code"><option value="">All flag codes</option>${flagCodes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select>
    <select id="cc"><option value="">All countries</option>${countries.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select>
    <span id="count" class="sub" style="align-self:center"></span>
  </div>
  <div class="table-wrap"><table><thead><tr><th>Severity</th><th>Code</th><th>Country</th><th>Subject</th><th>Summary</th></tr></thead><tbody id="flags-body"></tbody></table></div>
</main>
<script>
const FLAGS = ${safeJson(suiteReport.allFlags)};
const qEl = document.getElementById("q");
const sevEl = document.getElementById("sev");
const codeEl = document.getElementById("code");
const ccEl = document.getElementById("cc");
const bodyEl = document.getElementById("flags-body");
const countEl = document.getElementById("count");
function render() {
  const q = qEl.value.trim().toLowerCase();
  const sev = sevEl.value;
  const code = codeEl.value;
  const cc = ccEl.value;
  const rows = FLAGS.filter(f =>
    (!sev || f.severity === sev) &&
    (!code || f.code === code) &&
    (!cc || f.countryId === cc) &&
    (!q || (f.subject + " " + f.summary + " " + f.code).toLowerCase().includes(q))
  );
  countEl.textContent = rows.length + " of " + FLAGS.length + " flags";
  bodyEl.innerHTML = rows.slice(0, 200).map(f =>
    "<tr><td><span class='pill pill-" + f.severity + "'>" + f.severity + "</span></td><td>" +
    f.code + "</td><td>" + (f.countryId || "-") + "</td><td>" + escapeHtml(f.subject) +
    "</td><td>" + escapeHtml(f.summary) + "</td></tr>"
  ).join("");
}
function escapeHtml(s) {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}
[qEl, sevEl, codeEl, ccEl].forEach(el => el.addEventListener("input", render));
render();
</script>
</body>
</html>`;
}
