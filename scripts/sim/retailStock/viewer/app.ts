/**
 * Browser viewer for the stock-holding retail scenarios. Runs the same rules
 * and scenario runner as the CLI and the tests, re-running on every change.
 */
import { FEATURED_SHARE_DEFAULT } from "@/lib/stores/rules/stock/pricing";
import { RETAIL_STOCK_STRATEGIES } from "@/lib/stores/rules/stock/strategies";
import { RETAIL_TRANSITION_DEFAULT_TURNS } from "@/lib/stores/rules/stock/transition";
import {
  DEFAULT_RETAIL_PARAMS,
  STORE_GOODS,
  type PricingBasis,
  type RetailParams,
  type RetailStrategyId,
  type StoreGood,
} from "@/lib/stores/rules/stock/types";
import { runScenario, type ScenarioResult, type TurnRecord } from "../runScenario";
import { SCENARIOS, SCENARIO_IDS } from "../scenarios";
import type { StoreSpec } from "../world";

const GOOD_LABEL: Record<StoreGood, string> = {
  food: "Food",
  consumer_goods: "Consumer goods",
  electronics: "Electronics",
};
const STORE_COLORS = [1, 2, 3, 4, 5, 6].map(
  (i, k) =>
    `var(--chart-${i}, ${["#4f8cff", "#f59e0b", "#10b981", "#ef4444", "#a855f7", "#14b8a6"][k]})`
);
const MUTED = "var(--muted-foreground, #888)";
const DIRECT = "var(--foreground, #222)";
const BORDER = "var(--card-border, rgba(127,127,127,0.25))";

interface UiState {
  scenarioId: string;
  stores: StoreSpec[];
  params: RetailParams;
  transitionTurns: number | null;
  good: StoreGood;
  stateId: string;
  turn: number;
}

let state: UiState = initialState("ecommerce_logistics_boom");
let result: ScenarioResult = simulate(state);

function initialState(scenarioId: string): UiState {
  const spec = SCENARIOS[scenarioId]();
  return {
    scenarioId,
    stores: spec.stores.map((s) => ({
      ...s,
      pricing: {
        ...s.pricing,
        overrides: s.pricing?.overrides ? { ...s.pricing.overrides } : undefined,
      },
    })),
    params: {
      ...DEFAULT_RETAIL_PARAMS,
      ...spec.params,
      friction: { ...DEFAULT_RETAIL_PARAMS.friction, ...spec.params?.friction },
    },
    transitionTurns: spec.transition ? spec.transition.durationTurns : null,
    good: spec.focus.good,
    stateId: spec.focus.stateId,
    turn: Math.min(spec.turns - 1, 20),
  };
}

function simulate(ui: UiState): ScenarioResult {
  const spec = SCENARIOS[ui.scenarioId]();
  const transition =
    spec.transition && ui.transitionTurns != null
      ? { ...spec.transition, durationTurns: ui.transitionTurns }
      : spec.transition;
  return runScenario({ ...spec, stores: ui.stores, params: ui.params, transition });
}

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};
const fmt = (n: number, digits = 0) =>
  Number.isFinite(n)
    ? n.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits })
    : "-";
const pct = (n: number, digits = 0) => `${fmt(100 * n, digits)}%`;
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const storeColor = (id: string) =>
  STORE_COLORS[
    Math.max(
      0,
      result.stores.findIndex((s) => s.id === id)
    ) % STORE_COLORS.length
  ];
const storeName = (id: string) => result.stores.find((s) => s.id === id)?.name ?? id;

function rerun(): void {
  result = simulate(state);
  state.turn = Math.min(state.turn, result.records.length - 1);
  renderAll();
}

// Charts

interface Series {
  name: string;
  color: string;
  values: (number | null)[];
  dash?: string;
  width?: number;
  opacity?: number;
}

function chartFrame(el: HTMLElement, height: number) {
  const width = Math.max(280, el.clientWidth || 600);
  const pad = { left: 44, right: 10, top: 8, bottom: 22 };
  return {
    width,
    height,
    pad,
    innerW: width - pad.left - pad.right,
    innerH: height - pad.top - pad.bottom,
  };
}

function niceTicks(min: number, max: number, count = 4): number[] {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? step0;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step)
    ticks.push(Number(v.toFixed(10)));
  return ticks;
}

function axes(
  f: ReturnType<typeof chartFrame>,
  turns: number,
  yMin: number,
  yMax: number,
  yFormat: (n: number) => string
): { x: (t: number) => number; y: (v: number) => number; svg: string } {
  const x = (t: number) => f.pad.left + (turns <= 1 ? 0 : (t / (turns - 1)) * f.innerW);
  const y = (v: number) => f.pad.top + f.innerH - ((v - yMin) / (yMax - yMin || 1)) * f.innerH;
  let svg = "";
  for (const tick of niceTicks(yMin, yMax)) {
    svg += `<line x1="${f.pad.left}" x2="${f.width - f.pad.right}" y1="${y(tick)}" y2="${y(tick)}" stroke="${BORDER}" />`;
    svg += `<text x="${f.pad.left - 6}" y="${y(tick) + 4}" text-anchor="end" font-size="12" fill="${MUTED}">${yFormat(tick)}</text>`;
  }
  for (let t = 0; t < turns; t += 10)
    svg += `<text x="${x(t)}" y="${f.height - 6}" text-anchor="middle" font-size="12" fill="${MUTED}">${t}</text>`;
  return { x, y, svg };
}

function bindHover(el: HTMLElement, f: ReturnType<typeof chartFrame>, turns: number): void {
  const svg = el.querySelector("svg");
  if (!svg) return;
  const pick = (clientX: number) => {
    const box = svg.getBoundingClientRect();
    const rel = (clientX - box.left - f.pad.left) / f.innerW;
    const turn = Math.round(Math.min(1, Math.max(0, rel)) * (turns - 1));
    if (turn !== state.turn) {
      state.turn = turn;
      renderTurnViews();
    }
  };
  svg.addEventListener("mousemove", (e) => pick(e.clientX));
  svg.addEventListener("touchmove", (e) => e.touches[0] && pick(e.touches[0].clientX), {
    passive: true,
  });
}

function lineChart(
  el: HTMLElement,
  series: Series[],
  yFormat: (n: number) => string,
  opts: { yMin?: number; height?: number } = {}
): void {
  const f = chartFrame(el, opts.height ?? 190);
  const turns = result.records.length;
  const values = series.flatMap((s) =>
    s.values.filter((v): v is number => v != null && Number.isFinite(v))
  );
  let yMin = opts.yMin ?? Math.min(0, ...values);
  let yMax = Math.max(...values, yMin + 1e-6);
  if (opts.yMin == null && yMin < 0) yMin *= 1.08;
  yMax += (yMax - yMin) * 0.06;
  if (!values.length) [yMin, yMax] = [0, 1];
  const a = axes(f, turns, yMin, yMax, yFormat);
  let paths = "";
  for (const s of series) {
    let d = "";
    s.values.forEach((v, t) => {
      if (v == null || !Number.isFinite(v)) return;
      d += `${d && s.values[t - 1] != null ? "L" : "M"}${a.x(t).toFixed(1)},${a.y(v).toFixed(1)}`;
    });
    paths += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""} />`;
  }
  const marker = `<line class="turn-marker" x1="${a.x(state.turn)}" x2="${a.x(state.turn)}" y1="${f.pad.top}" y2="${f.pad.top + f.innerH}" stroke="${MUTED}" stroke-dasharray="3 3" />`;
  el.innerHTML = `<svg width="${f.width}" height="${f.height}" class="block cursor-crosshair">${a.svg}${paths}${marker}</svg>`;
  el.dataset.turns = String(turns);
  bindHover(el, f, turns);
}

function stackedChart(el: HTMLElement, layers: Series[], yFormat: (n: number) => string): void {
  const f = chartFrame(el, 190);
  const turns = result.records.length;
  const totals = Array.from({ length: turns }, (_, t) =>
    layers.reduce((n, l) => n + (l.values[t] ?? 0), 0)
  );
  const yMax = Math.max(1e-6, ...totals) * 1.04;
  const a = axes(f, turns, 0, yMax, yFormat);
  const base = new Array<number>(turns).fill(0);
  let paths = "";
  for (const l of layers) {
    const top = base.map((b, t) => b + (l.values[t] ?? 0));
    const upper = top.map((v, t) => `${a.x(t).toFixed(1)},${a.y(v).toFixed(1)}`);
    const lower = base.map((v, t) => `${a.x(t).toFixed(1)},${a.y(v).toFixed(1)}`).reverse();
    paths += `<path d="M${upper.join("L")}L${lower.join("L")}Z" fill="${l.color}" fill-opacity="${l.opacity ?? 0.75}" stroke="none" />`;
    top.forEach((v, t) => (base[t] = v));
  }
  const marker = `<line class="turn-marker" x1="${a.x(state.turn)}" x2="${a.x(state.turn)}" y1="${f.pad.top}" y2="${f.pad.top + f.innerH}" stroke="var(--foreground, #222)" stroke-dasharray="3 3" />`;
  el.innerHTML = `<svg width="${f.width}" height="${f.height}" class="block cursor-crosshair">${a.svg}${paths}${marker}</svg>`;
  el.dataset.turns = String(turns);
  bindHover(el, f, turns);
}

function moveMarkers(): void {
  for (const el of document.querySelectorAll<HTMLElement>("[data-chart]")) {
    const svg = el.querySelector("svg");
    const marker = el.querySelector<SVGLineElement>(".turn-marker");
    if (!svg || !marker) continue;
    const f = chartFrame(el, Number(svg.getAttribute("height")));
    const turns = Number(el.dataset.turns ?? result.records.length);
    const x = f.pad.left + (turns <= 1 ? 0 : (state.turn / (turns - 1)) * f.innerW);
    marker.setAttribute("x1", String(x));
    marker.setAttribute("x2", String(x));
  }
}

function legend(
  items: { name: string; color: string; dash?: boolean; opacity?: number }[]
): string {
  return items
    .map(
      (i) =>
        `<span class="inline-flex items-center gap-1 mr-3 whitespace-nowrap"><svg width="18" height="8"><line x1="0" x2="18" y1="4" y2="4" stroke="${i.color}" stroke-opacity="${i.opacity ?? 1}" stroke-width="${i.opacity != null ? 6 : 3}" ${i.dash ? 'stroke-dasharray="4 3"' : ""}/></svg>${esc(i.name)}</span>`
    )
    .join("");
}

// Rendering

function storesCarrying(good: StoreGood) {
  return result.stores.filter(
    (s) => state.stores.find((x) => x.id === s.id)?.range?.includes(good) ?? true
  );
}

function renderCharts(): void {
  const { good, stateId } = state;
  const recs = result.records;
  const carrying = storesCarrying(good);

  lineChart(
    $("chart-price"),
    [
      { name: "Wholesale", color: MUTED, values: recs.map((r) => r.wholesale[good]), dash: "5 4" },
      {
        name: "Buying direct",
        color: DIRECT,
        values: recs.map((r) => r.directPrice[good]),
        dash: "2 3",
      },
      ...carrying.map((s) => ({
        name: s.name,
        color: storeColor(s.id),
        values: recs.map((r) => r.stores.find((x) => x.storeId === s.id)?.price[good] ?? null),
      })),
    ],
    (n) => fmt(n, 2),
    { yMin: Math.min(...recs.map((r) => r.wholesale[good])) * 0.85 }
  );
  $("legend-price").innerHTML = legend([
    { name: "Wholesale", color: MUTED, dash: true },
    { name: "Buying direct (per unit received)", color: DIRECT, dash: true },
    ...carrying.map((s) => ({ name: s.name, color: storeColor(s.id) })),
  ]);

  const shareLayers: Series[] = [
    ...result.stores.map((s) => ({
      name: s.name,
      color: storeColor(s.id),
      values: recs.map((r) => {
        const row = r.shares.find((x) => x.stateId === stateId && x.good === good);
        return row && row.budget > 0 ? (row.byStore[s.id] ?? 0) / row.budget : 0;
      }),
    })),
    ...(result.hasTransition
      ? [
          {
            name: "Legacy pass-through",
            color: "var(--warning, #d97706)",
            opacity: 0.45,
            values: recs.map((r) => {
              const row = r.shares.find((x) => x.stateId === stateId && x.good === good);
              return row && row.budget > 0 ? row.legacyStore / row.budget : 0;
            }),
          },
        ]
      : []),
    {
      name: "Bought direct",
      color: MUTED,
      opacity: 0.6,
      values: recs.map((r) => {
        const row = r.shares.find((x) => x.stateId === stateId && x.good === good);
        return row && row.budget > 0 ? row.direct / row.budget : 0;
      }),
    },
    {
      name: "Not bought",
      color: MUTED,
      opacity: 0.25,
      values: recs.map((r) => {
        const row = r.shares.find((x) => x.stateId === stateId && x.good === good);
        return row && row.budget > 0 ? row.notBought / row.budget : 0;
      }),
    },
  ];
  stackedChart($("chart-share"), shareLayers, (n) => pct(n));
  $("legend-share").innerHTML = legend(
    shareLayers.map((l) => ({ name: l.name, color: l.color, opacity: l.opacity }))
  );

  lineChart(
    $("chart-profit"),
    result.stores.map((s) => ({
      name: s.name,
      color: storeColor(s.id),
      values: recs.map((r) => r.stores.find((x) => x.storeId === s.id)?.ledger.profit ?? null),
    })),
    (n) => fmt(n)
  );
  $("legend-profit").innerHTML = legend(
    result.stores.map((s) => ({ name: s.name, color: storeColor(s.id) }))
  );

  lineChart(
    $("chart-cover"),
    carrying.map((s) => ({
      name: s.name,
      color: storeColor(s.id),
      values: recs.map((r) => r.stores.find((x) => x.storeId === s.id)?.coverTurns[good] ?? null),
    })),
    (n) => fmt(n, 1),
    { yMin: 0 }
  );

  lineChart(
    $("chart-goodwill"),
    carrying.map((s) => ({
      name: s.name,
      color: storeColor(s.id),
      values: recs.map((r) => r.stores.find((x) => x.storeId === s.id)?.goodwill[good] ?? null),
    })),
    (n) => fmt(n, 2),
    { yMin: 0 }
  );

  lineChart(
    $("chart-units"),
    [
      {
        name: "Units received",
        color: "var(--chart-1, #4f8cff)",
        values: recs.map((r) => r.householdUnits[stateId]?.[good] ?? 0),
      },
    ],
    (n) => fmt(n),
    { yMin: 0 }
  );

  if (result.hasLogistics) {
    $("title-freight").textContent = "Logistics demand vs capacity (freight units/turn)";
    const freightSeries: Series[] = [
      {
        name: "Total freight demand",
        color: "var(--chart-1, #4f8cff)",
        values: recs.map((r) => r.logistics?.totalDemand ?? null),
      },
      {
        name: "Logistics capacity",
        color: DIRECT,
        dash: "5 4",
        values: recs.map((r) => r.logistics?.supplyUnits ?? null),
      },
      {
        name: "E-Commerce freight",
        color: "var(--chart-4, #ef4444)",
        values: recs.map((r) => r.freight.ecommerceFormatsUnits),
      },
      {
        name: "Local retail freight",
        color: "var(--chart-3, #10b981)",
        values: recs.map((r) => r.freight.localFormatsUnits),
      },
    ];
    lineChart($("chart-freight"), freightSeries, (n) => fmt(n), { yMin: 0 });
    $("legend-freight").innerHTML = legend(
      freightSeries.map((s) => ({ name: s.name, color: s.color, dash: !!s.dash }))
    );

    $("title-extra").textContent = "Freight price & logistics availability";
    const extraSeries: Series[] = [
      {
        name: "Freight price",
        color: "var(--chart-2, #f59e0b)",
        values: recs.map((r) => r.logistics?.price ?? null),
      },
      {
        name: "Freight availability",
        color: "var(--chart-3, #10b981)",
        dash: "4 3",
        values: recs.map((r) => r.logistics?.availability ?? null),
      },
    ];
    lineChart($("chart-extra"), extraSeries, (n) => fmt(n, 2), { yMin: 0.5 });
    $("legend-extra").innerHTML = legend(
      extraSeries.map((s) => ({ name: s.name, color: s.color, dash: !!s.dash }))
    );
  } else {
    $("title-freight").textContent = "Logistics & freight demand from retail";
    const freightSeries: Series[] = [
      {
        name: "Total retail freight",
        color: "var(--chart-1, #4f8cff)",
        values: recs.map((r) => r.freight.totalUnits),
      },
      {
        name: "E-Commerce freight",
        color: "var(--chart-4, #ef4444)",
        values: recs.map((r) => r.freight.ecommerceFormatsUnits),
      },
      {
        name: "Local retail freight",
        color: "var(--chart-3, #10b981)",
        values: recs.map((r) => r.freight.localFormatsUnits),
      },
    ];
    lineChart($("chart-freight"), freightSeries, (n) => fmt(n), { yMin: 0 });
    $("legend-freight").innerHTML = legend(
      freightSeries.map((s) => ({ name: s.name, color: s.color }))
    );

    if (result.hasSuppliers) {
      $("title-extra").textContent = "Producer sell-through (%) under supply contracts";
      const supIds = Object.keys(result.supplierNames);
      const extraSeries: Series[] = supIds.map((id, i) => ({
        name: result.supplierNames[id] ?? id,
        color: STORE_COLORS[i % STORE_COLORS.length],
        values: recs.map((r) => {
          const s = r.suppliers?.find((x) => x.supplierId === id);
          return s ? s.sellThrough * 100 : null;
        }),
      }));
      lineChart($("chart-extra"), extraSeries, (n) => `${fmt(n)}%`, { yMin: 0 });
      $("legend-extra").innerHTML = legend(
        extraSeries.map((s) => ({ name: s.name, color: s.color }))
      );
    } else {
      $("title-extra").textContent = result.hasTransition
        ? "Wholesale restock orders during phase-in (units/turn)"
        : "Wholesale restock orders (all stores, units/turn)";
      const extraSeries: Series[] = [
        {
          name: "Restock ordered",
          color: "var(--chart-5, #a855f7)",
          values: recs.map((r) => r.totalRestockOrdered),
        },
      ];
      lineChart($("chart-extra"), extraSeries, (n) => fmt(n), { yMin: 0 });
      $("legend-extra").innerHTML = result.hasTransition
        ? "Compare 72 turns against a 1-turn cold flip to see the day-one restock spike vanish."
        : "Damped restock orders keep retail from amplifying wholesale swings.";
    }
  }
}

function renderSummary(): void {
  const cards = result.stores
    .map((s) => {
      const profit = result.summary.cumulativeProfit[s.id] ?? 0;
      const tone = profit >= 0 ? "var(--success, #10b981)" : "var(--error, #ef4444)";
      return `<div class="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 min-w-0">
        <div class="flex items-center gap-2 text-xs text-[var(--muted-foreground)]"><span class="inline-block w-2.5 h-2.5 rounded-full" style="background:${storeColor(s.id)}"></span><span class="truncate">${esc(s.name)}</span></div>
        <div class="text-lg font-semibold tabular-nums" style="color:${tone}">${fmt(profit)}</div>
        <div class="text-xs text-[var(--muted-foreground)] truncate">${esc(RETAIL_STOCK_STRATEGIES[s.strategyId as RetailStrategyId]?.name ?? s.strategyId)}</div>
      </div>`;
    })
    .join("");
  const units = STORE_GOODS.reduce(
    (n, g) => n + (result.summary.householdUnits[state.stateId]?.[g] ?? 0),
    0
  );
  const ok = result.summary.reconciledTurns === result.records.length;
  $("summary").innerHTML =
    cards +
    `<div class="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 min-w-0">
      <div class="text-xs text-[var(--muted-foreground)] truncate">${esc(result.stateNames[state.stateId])} households</div>
      <div class="text-lg font-semibold tabular-nums">${fmt(units)}</div>
      <div class="text-xs text-[var(--muted-foreground)]">units received, all goods</div>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 min-w-0">
      <div class="text-xs text-[var(--muted-foreground)]">Peak retail freight</div>
      <div class="text-lg font-semibold tabular-nums">${fmt(result.summary.peakRetailFreight)}</div>
      <div class="text-xs text-[var(--muted-foreground)]">${result.hasLogistics ? `units/t, peak price ${fmt(result.summary.peakFreightPrice, 2)}x` : "units/turn from retail"}</div>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 min-w-0">
      <div class="text-xs text-[var(--muted-foreground)]">Rows add up</div>
      <div class="text-lg font-semibold" style="color:${ok ? "var(--success, #10b981)" : "var(--error, #ef4444)"}">${result.summary.reconciledTurns} / ${result.records.length}</div>
      <div class="text-xs text-[var(--muted-foreground)]">turns reconciled</div>
    </div>`;
}

function renderTurnViews(): void {
  moveMarkers();
  const r: TurnRecord | undefined = result.records[state.turn];
  if (!r) return;
  ($("turn") as HTMLInputElement).value = String(state.turn);
  $("turn-label").textContent = `Turn ${state.turn}`;
  const { good, stateId } = state;
  const extraFact = [
    r.logistics
      ? `Freight price <b>${fmt(r.logistics.price, 2)}</b>, availability <b>${pct(r.logistics.availability)}</b>, logistics revenue <b>${fmt(r.logistics.logisticsRevenue)}</b>.`
      : `Retail freight demand <b>${fmt(r.freight.totalUnits)}</b> units (e-commerce <b>${fmt(r.freight.ecommerceFormatsUnits)}</b>, local <b>${fmt(r.freight.localFormatsUnits)}</b>).`,
    r.suppliers && r.suppliers.length > 0
      ? "Producers: " +
        r.suppliers
          .map(
            (s) =>
              `${esc(result.supplierNames[s.supplierId] ?? s.supplierId)} <b>${pct(s.sellThrough)}</b> sold (profit <b>${fmt(s.profit)}</b>)`
          )
          .join(", ") +
        "."
      : "",
    r.transition
      ? `Phase-in: <b>${pct(r.transition.stockShare)}</b> stocked shelves, <b>${pct(r.transition.idleFixedCostShare)}</b> idle fixed costs billed.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  $("turn-facts").innerHTML =
    `Wholesale ${good === "consumer_goods" ? "consumer goods" : good} <b>${fmt(r.wholesale[good], 2)}</b>, buying direct costs <b>${fmt(r.directPrice[good], 2)}</b> per unit received, households paid <b>${fmt(r.consumerPrice[good], 2)}</b> on average, market filled <b>${pct(r.supplyFill[good])}</b> of orders. ${extraFact}`;

  const storeRows = r.stores
    .map((s) => {
      const l = s.ledger;
      const running =
        l.fixedRunningCost +
        l.variableRunningCost +
        l.outsideFreightCost +
        l.complexityCost +
        l.scopeAdjustment;
      const salesTotal = l.salesRevenue + l.legacyMarkupEarned;
      const freightTotal = l.freightUnitsLocal + l.freightUnitsInterstate;
      return `<tr class="border-t border-[var(--card-border)]">
        <td class="py-1 pr-2 whitespace-nowrap"><span class="inline-block w-2 h-2 rounded-full mr-1" style="background:${storeColor(s.storeId)}"></span>${esc(storeName(s.storeId))}</td>
        <td class="text-right tabular-nums">${s.price[good] != null ? fmt(s.price[good] ?? 0, 2) : "-"}</td>
        <td class="text-right tabular-nums">${fmt(salesTotal)}</td>
        <td class="text-right tabular-nums">${fmt(-l.costOfGoodsSold)}</td>
        <td class="text-right tabular-nums">${fmt(-l.spoilageWriteOff)}</td>
        <td class="text-right tabular-nums">${fmt(-running)}</td>
        <td class="text-right tabular-nums">${fmt(freightTotal, 1)}</td>
        <td class="text-right tabular-nums font-semibold">${fmt(l.profit)}</td>
        <td class="text-right tabular-nums">${fmt(l.closingStockValue)}</td>
      </tr>`;
    })
    .join("");
  $("ledger-stores").innerHTML = storeRows;

  const row = r.channels.find((c) => c.stateId === stateId && c.good === good);
  if (row) {
    const lines: [string, number][] = [
      ["Paid to stocked stores (markup included)", row.storeSpend],
      ...(row.legacyStoreSpend > 0 || result.hasTransition
        ? ([["Legacy pass-through stores (retiring)", row.legacyStoreSpend]] as [string, number][])
        : []),
      ["Paid to producers, buying direct", row.directSpend],
      ["Kept: no store to buy it through", row.frictionKept],
      ["Kept: market could not fill it", row.shortageKept],
    ];
    const sum = lines.reduce((n, [, v]) => n + v, 0);
    $("ledger-channel").innerHTML =
      lines
        .map(
          ([label, v]) =>
            `<tr class="border-t border-[var(--card-border)]"><td class="py-1 pr-2">${label}</td><td class="text-right tabular-nums">${fmt(v)}</td><td class="text-right tabular-nums text-[var(--muted-foreground)]">${pct(v / (row.budget || 1))}</td></tr>`
        )
        .join("") +
      `<tr class="border-t-2 border-[var(--border)] font-semibold"><td class="py-1 pr-2">Household budget for ${esc(GOOD_LABEL[good].toLowerCase())}</td><td class="text-right tabular-nums">${fmt(row.budget)}</td><td class="text-right">${Math.abs(sum - row.budget) < 1e-6 * Math.max(1, row.budget) ? "adds up" : "OFF"}</td></tr>
      <tr><td class="pt-2 pr-2 text-[var(--muted-foreground)]">Units received: stocked ${fmt(row.storeUnits)}${row.legacyStoreUnits > 0 ? `, legacy ${fmt(row.legacyStoreUnits)}` : ""}, direct ${fmt(row.directUnits)}</td><td></td><td></td></tr>`;
  }
}

function renderAll(): void {
  const spec = SCENARIOS[state.scenarioId]();
  $("scenario-desc").textContent = spec.description;
  ($("turn") as HTMLInputElement).max = String(result.records.length - 1);
  renderSummary();
  renderCharts();
  renderTurnViews();
}

// Controls

function renderControls(): void {
  ($("scenario") as HTMLSelectElement).innerHTML = SCENARIO_IDS.map(
    (id) =>
      `<option value="${id}" ${id === state.scenarioId ? "selected" : ""}>${esc(SCENARIOS[id]().title)}</option>`
  ).join("");
  $("good-tabs").innerHTML = STORE_GOODS.map(
    (g) =>
      `<button data-good="${g}" class="px-3 py-1 rounded-md text-xs border ${g === state.good ? "bg-[var(--primary,#4f8cff)] text-[var(--primary-foreground,#fff)] border-transparent" : "border-[var(--border)]"}">${GOOD_LABEL[g]}</button>`
  ).join("");
  const spec = SCENARIOS[state.scenarioId]();
  ($("state") as HTMLSelectElement).innerHTML = spec.stateIds
    .map(
      (id) =>
        `<option value="${id}" ${id === state.stateId ? "selected" : ""}>${esc(spec.stateNames[id])}</option>`
    )
    .join("");

  const p = state.params;
  ($("friction") as HTMLInputElement).value = String(p.friction.food);
  $("friction-out").textContent = pct(p.friction.food);
  ($("elasticity") as HTMLInputElement).value = String(p.choiceElasticity);
  $("elasticity-out").textContent = fmt(p.choiceElasticity, 1);
  ($("trip") as HTMLInputElement).value = String(p.tripWeight);
  $("trip-out").textContent = fmt(p.tripWeight, 2);
  ($("loyalty") as HTMLInputElement).checked = p.loyalty;

  const tBox = $("transition-box");
  if (state.transitionTurns != null) {
    tBox.classList.remove("hidden");
    ($("phase-turns") as HTMLInputElement).value = String(state.transitionTurns);
    $("phase-turns-out").textContent =
      state.transitionTurns === 1 ? "1 turn (cold flip)" : `${state.transitionTurns} turns`;
  } else {
    tBox.classList.add("hidden");
  }

  const strategyOptions = (selected: RetailStrategyId) =>
    (Object.keys(RETAIL_STOCK_STRATEGIES) as RetailStrategyId[])
      .map(
        (id) =>
          `<option value="${id}" ${id === selected ? "selected" : ""}>${esc(RETAIL_STOCK_STRATEGIES[id].name)}</option>`
      )
      .join("");
  $("stores").innerHTML = state.stores
    .map((s, i) => {
      const rules = RETAIL_STOCK_STRATEGIES[s.strategyId];
      const markup = s.pricing?.blanketMarkup ?? rules.defaultPricing.blanketMarkup;
      const basis = s.pricing?.basis ?? rules.defaultPricing.basis;
      const leader = s.lossLeader;
      const range = s.range ?? [...STORE_GOODS];
      return `<div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-2 space-y-1.5" data-store="${i}">
        <div class="flex items-center gap-2 font-medium"><span class="inline-block w-2.5 h-2.5 rounded-full" style="background:${STORE_COLORS[i % STORE_COLORS.length]}"></span>${esc(s.name)}<span class="text-xs text-[var(--muted-foreground)] font-normal">home: ${esc(SCENARIOS[state.scenarioId]().stateNames[s.homeStateId] ?? s.homeStateId)}</span></div>
        <label class="flex items-center justify-between gap-2 text-xs">Format<select data-field="strategyId" class="ctl">${strategyOptions(s.strategyId)}</select></label>
        <label class="flex items-center justify-between gap-2 text-xs">Capacity<input data-field="capacityUnits" type="number" min="0" step="50" value="${s.capacityUnits}" class="ctl w-20 text-right"/></label>
        <div class="flex items-center justify-between gap-2 text-xs">Carries<span class="flex gap-2">${STORE_GOODS.map((g) => `<label class="inline-flex items-center gap-1"><input type="checkbox" data-range="${g}" ${range.includes(g) ? "checked" : ""}/>${g === "consumer_goods" ? "goods" : g === "electronics" ? "elec." : "food"}</label>`).join("")}</span></div>
        <label class="flex items-center justify-between gap-2 text-xs">Blanket markup<span><input data-field="markup" type="number" step="1" value="${Math.round(markup * 100)}" class="ctl w-16 text-right" ${s.nppPricing ? "disabled" : ""}/> %</span></label>
        <label class="flex items-center justify-between gap-2 text-xs">Let the NPP set markup<input data-field="nppPricing" type="checkbox" ${s.nppPricing ? "checked" : ""}/></label>
        <label class="flex items-center justify-between gap-2 text-xs">Price off<select data-field="basis" class="ctl"><option value="average_cost" ${basis === "average_cost" ? "selected" : ""}>what it paid (average cost)</option><option value="replacement_cost" ${basis === "replacement_cost" ? "selected" : ""}>today's wholesale</option></select></label>
        <label class="flex items-center justify-between gap-2 text-xs">Owner distinct sectors<input data-field="distinctSectors" type="number" min="1" max="12" step="1" value="${s.ownerDistinctSectorTypes ?? 2}" class="ctl w-16 text-right" title="1 = pure specialist (-12% running), 2 = focused pair (0%), 3+ = conglomerate surcharge (+4.5% each)"/></label>
        <label class="flex items-center justify-between gap-2 text-xs">Target stock<span><input data-field="cover" type="number" min="0.5" step="0.5" value="${s.targetCoverTurns ?? rules.defaultCoverTurns}" class="ctl w-16 text-right"/> turns</span></label>
        <label class="flex items-center justify-between gap-2 text-xs">Buy extra when cheap<input data-field="opportunistic" type="checkbox" ${s.opportunisticBuying ? "checked" : ""}/></label>
        <div class="flex items-center justify-between gap-2 text-xs">Loss leader
          <span class="flex items-center gap-1"><select data-field="leaderGood" class="ctl"><option value="">none</option>${STORE_GOODS.map((g) => `<option value="${g}" ${leader?.good === g ? "selected" : ""}>${GOOD_LABEL[g]}</option>`).join("")}</select>
          <input data-field="leaderMarkup" type="number" step="5" value="${Math.round((leader?.markup ?? -0.25) * 100)}" class="ctl w-14 text-right" title="Markup on featured items, %"/>%</span></div>
        <div class="flex items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">Featured share of sales<span><input data-field="leaderShare" type="number" min="1" max="25" step="1" value="${Math.round((leader?.featuredShare ?? FEATURED_SHARE_DEFAULT) * 100)}" class="ctl w-14 text-right"/> %</span></div>
        <div class="flex items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">Loss leader starts at turn<input data-field="leaderFrom" type="number" min="0" step="1" value="${leader?.fromTurn ?? 12}" class="ctl w-14 text-right"/></div>
      </div>`;
    })
    .join("");
}

function updateStore(index: number, field: string, el: HTMLInputElement | HTMLSelectElement): void {
  const s = { ...state.stores[index] };
  const rules = RETAIL_STOCK_STRATEGIES[s.strategyId];
  const pricing = { ...rules.defaultPricing, ...s.pricing };
  const num = Number(el.value);
  const checked = el instanceof HTMLInputElement && el.checked;
  switch (field) {
    case "strategyId":
      s.strategyId = el.value as RetailStrategyId;
      s.pricing = { ...RETAIL_STOCK_STRATEGIES[s.strategyId].defaultPricing };
      s.targetCoverTurns = undefined;
      break;
    case "capacityUnits":
      if (num >= 0) s.capacityUnits = num;
      break;
    case "markup":
      if (Number.isFinite(num)) s.pricing = { ...pricing, blanketMarkup: num / 100 };
      break;
    case "nppPricing":
      s.nppPricing = checked;
      break;
    case "basis":
      s.pricing = { ...pricing, basis: el.value as PricingBasis };
      break;
    case "distinctSectors":
      if (num >= 1) s.ownerDistinctSectorTypes = Math.min(12, Math.floor(num));
      break;
    case "cover":
      if (num > 0) s.targetCoverTurns = num;
      break;
    case "opportunistic":
      s.opportunisticBuying = checked;
      break;
    case "leaderGood":
      s.lossLeader = el.value
        ? {
            good: el.value as StoreGood,
            markup: s.lossLeader?.markup ?? -0.25,
            fromTurn: s.lossLeader?.fromTurn ?? 12,
            featuredShare: s.lossLeader?.featuredShare ?? FEATURED_SHARE_DEFAULT,
          }
        : undefined;
      break;
    case "leaderMarkup":
      if (s.lossLeader && Number.isFinite(num))
        s.lossLeader = { ...s.lossLeader, markup: num / 100 };
      break;
    case "leaderShare":
      if (s.lossLeader && num > 0) s.lossLeader = { ...s.lossLeader, featuredShare: num / 100 };
      break;
    case "leaderFrom":
      if (s.lossLeader && num >= 0) s.lossLeader = { ...s.lossLeader, fromTurn: Math.floor(num) };
      break;
  }
  state.stores = state.stores.map((x, i) => (i === index ? s : x));
}

function wireControls(): void {
  $("scenario").addEventListener("change", (e) => {
    state = initialState((e.target as HTMLSelectElement).value);
    renderControls();
    rerun();
  });
  $("reset").addEventListener("click", () => {
    state = initialState(state.scenarioId);
    renderControls();
    rerun();
  });
  $("good-tabs").addEventListener("click", (e) => {
    const g = (e.target as HTMLElement).closest<HTMLElement>("[data-good]")?.dataset.good as
      StoreGood | undefined;
    if (!g) return;
    state.good = g;
    renderControls();
    renderAll();
  });
  $("state").addEventListener("change", (e) => {
    state.stateId = (e.target as HTMLSelectElement).value;
    renderAll();
  });
  $("turn").addEventListener("input", (e) => {
    state.turn = Number((e.target as HTMLInputElement).value);
    renderTurnViews();
  });
  const slider = (id: string, apply: (v: number) => void) =>
    $(id).addEventListener("input", (e) => {
      apply(Number((e.target as HTMLInputElement).value));
      renderControls();
      rerun();
    });
  slider(
    "friction",
    (v) =>
      (state.params = {
        ...state.params,
        friction: { food: v, consumer_goods: v, electronics: Math.max(0.05, v - 0.05) },
      })
  );
  slider("elasticity", (v) => (state.params = { ...state.params, choiceElasticity: v }));
  slider("trip", (v) => (state.params = { ...state.params, tripWeight: v }));
  $("loyalty").addEventListener("change", (e) => {
    state.params = { ...state.params, loyalty: (e.target as HTMLInputElement).checked };
    rerun();
  });
  $("phase-turns").addEventListener("input", (e) => {
    state.transitionTurns =
      Number((e.target as HTMLInputElement).value) || RETAIL_TRANSITION_DEFAULT_TURNS;
    renderControls();
    rerun();
  });
  $("phase-presets").addEventListener("click", (e) => {
    const val = (e.target as HTMLElement).closest<HTMLElement>("[data-phase]")?.dataset.phase;
    if (!val) return;
    state.transitionTurns = Number(val);
    renderControls();
    rerun();
  });
  $("stores").addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const card = el.closest<HTMLElement>("[data-store]");
    if (!card) return;
    const index = Number(card.dataset.store);
    if (el.dataset.range) {
      const good = el.dataset.range as StoreGood;
      const s = state.stores[index];
      const range = new Set(s.range ?? STORE_GOODS);
      if ((el as HTMLInputElement).checked) range.add(good);
      else if (range.size > 1) range.delete(good);
      state.stores = state.stores.map((x, i) =>
        i === index ? { ...x, range: STORE_GOODS.filter((g) => range.has(g)) } : x
      );
    } else if (el.dataset.field) {
      updateStore(index, el.dataset.field, el);
    }
    renderControls();
    rerun();
  });
  $("toggle-controls").addEventListener("click", () => $("controls").classList.toggle("hidden"));
  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(renderCharts, 120);
  });
  window.addEventListener("themechange", renderAll);
}

renderControls();
wireControls();
renderAll();
