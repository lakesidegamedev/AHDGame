"use client";

import { uniqueTurnHistory } from "@/lib/turn/rules/turnHistory";
import { useState, useMemo } from "react";

export type TrendSeries = "rate" | "inflation" | "expectedInflation" | "gdpGrowth" | "savings";

interface DataPoint {
  turn: number;
  rate: number;
}

export interface ForecastPoint {
  step: number;
  cpi: number;
  expected: number;
  durableShiftPct: number;
}

interface Props {
  interestRateHistory: DataPoint[];
  inflationHistory: DataPoint[];
  expectedInflationHistory?: DataPoint[];
  gdpGrowthHistory: DataPoint[];
  savingsFlowHistory?: DataPoint[];
  /** Optional baseline projection appended on Inflation / Expected CPI views. */
  forecastTrajectory?: readonly ForecastPoint[];
  /** Central bank inflation target (%) for the Inflation / Expected CPI reference line. */
  targetInflation?: number;
  /** Which series to show initially */
  defaultSeries?: TrendSeries;
}

const SERIES_CONFIG: Record<
  TrendSeries,
  { label: string; color: string; unit: string; refLine?: number }
> = {
  rate: {
    label: "Interest rate",
    color: "var(--color-primary, #ef4444)",
    unit: "%",
    refLine: 3.0,
  },
  inflation: {
    label: "Inflation",
    color: "var(--color-warning, #f59e0b)",
    unit: "%",
    refLine: 2.0,
  },
  expectedInflation: {
    label: "Expected CPI",
    color: "var(--color-info, #38bdf8)",
    unit: "%",
    refLine: 2.0,
  },
  gdpGrowth: {
    label: "GDP growth",
    color: "var(--color-success, #22c55e)",
    unit: "%",
    refLine: 0,
  },
  savings: {
    label: "Savings flow",
    color: "var(--color-secondary, #06b6d4)",
    unit: "%",
    refLine: 0,
  },
};

const WIDTH = 600;
const HEIGHT = 180;
const PAD_LEFT = 40;
const PAD_RIGHT = 28;
const PAD_TOP = 12;
const PAD_BOTTOM = 28;
const INNER_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const INNER_H = HEIGHT - PAD_TOP - PAD_BOTTOM;

function inflationAtOrBefore(sorted: DataPoint[], turn: number): number {
  let last = 0;
  for (const p of sorted) {
    if (p.turn <= turn) last = p.rate;
    else break;
  }
  return last;
}

function computeRealGdp(gdpData: DataPoint[], inflData: DataPoint[]): DataPoint[] {
  const inflMap = new Map(inflData.map((p) => [p.turn, p.rate]));
  const sortedInfl = [...inflData].sort((a, b) => a.turn - b.turn);
  return gdpData.map(({ turn, rate }) => {
    const infl = inflMap.get(turn) ?? inflationAtOrBefore(sortedInfl, turn);
    return { turn, rate: rate - infl };
  });
}

export function EconomicTrendsChart({
  interestRateHistory: rawInterestRateHistory,
  inflationHistory: rawInflationHistory,
  expectedInflationHistory: rawExpectedInflationHistory = [],
  gdpGrowthHistory: rawGdpGrowthHistory,
  savingsFlowHistory: rawSavingsFlowHistory = [],
  forecastTrajectory = [],
  targetInflation,
  defaultSeries = "rate",
}: Props) {
  const [activeSeries, setActiveSeries] = useState<TrendSeries>(defaultSeries);
  const [hovered, setHovered] = useState<number | null>(null);
  const [gdpMode, setGdpMode] = useState<"nominal" | "real">("nominal");
  const [showForecast, setShowForecast] = useState(true);
  const [view, setView] = useState<"chart" | "table">("chart");

  const interestRateHistory = useMemo(
    () => uniqueTurnHistory(rawInterestRateHistory),
    [rawInterestRateHistory]
  );
  const inflationHistory = useMemo(
    () => uniqueTurnHistory(rawInflationHistory),
    [rawInflationHistory]
  );
  const expectedInflationHistory = useMemo(
    () => uniqueTurnHistory(rawExpectedInflationHistory),
    [rawExpectedInflationHistory]
  );
  const gdpGrowthHistory = useMemo(
    () => uniqueTurnHistory(rawGdpGrowthHistory),
    [rawGdpGrowthHistory]
  );
  const savingsFlowHistory = useMemo(
    () => uniqueTurnHistory(rawSavingsFlowHistory),
    [rawSavingsFlowHistory]
  );
  const realGdpData = useMemo(
    () => computeRealGdp(gdpGrowthHistory, inflationHistory),
    [gdpGrowthHistory, inflationHistory]
  );

  const dataMap: Record<TrendSeries, DataPoint[]> = {
    rate: interestRateHistory,
    inflation: inflationHistory,
    expectedInflation: expectedInflationHistory,
    gdpGrowth: gdpMode === "nominal" ? gdpGrowthHistory : realGdpData,
    savings: savingsFlowHistory,
  };

  const data = dataMap[activeSeries];
  const baseConfig = SERIES_CONFIG[activeSeries];
  const config =
    (activeSeries === "inflation" || activeSeries === "expectedInflation") &&
    typeof targetInflation === "number" &&
    Number.isFinite(targetInflation)
      ? { ...baseConfig, refLine: targetInflation }
      : baseConfig;
  const expectedByTurn = useMemo(
    () => new Map(expectedInflationHistory.map((p) => [p.turn, p.rate])),
    [expectedInflationHistory]
  );
  const forecastTurns = forecastTrajectory.length;
  const canForecast =
    (activeSeries === "inflation" || activeSeries === "expectedInflation") && forecastTurns > 0;
  const forecastActive = canForecast && showForecast;
  const showExpectedOverlay = activeSeries === "inflation" && expectedInflationHistory.length >= 2;

  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <SeriesToggle active={activeSeries} onChange={setActiveSeries} dataMap={dataMap} />
        {activeSeries === "gdpGrowth" && <GdpModeToggle mode={gdpMode} onChange={setGdpMode} />}
      </div>
      <ViewToggle view={view} onChange={setView} />
    </div>
  );

  if (!data || data.length < 2) {
    return (
      <div>
        {controls}
        <div className="flex h-24 items-center justify-center text-body text-muted">
          Not enough data yet. Check back after the next turn.
        </div>
      </div>
    );
  }

  if (view === "table") {
    return (
      <div>
        {controls}
        {canForecast && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-body-sm">
            <span className="text-muted">
              {forecastActive
                ? `Showing historical turns and ${forecastTurns}-turn policy-hold projection.`
                : "Showing historical turns only."}
            </span>
            <ForecastModeToggle
              showForecast={showForecast}
              horizonTurns={forecastTurns}
              onChange={setShowForecast}
            />
          </div>
        )}
        <SeriesTable
          data={data}
          config={config}
          activeSeries={activeSeries}
          gdpMode={gdpMode}
          nominalGdpData={gdpGrowthHistory}
          realGdpData={realGdpData}
          expectedByTurn={showExpectedOverlay ? expectedByTurn : undefined}
          forecastTrajectory={forecastActive ? forecastTrajectory : undefined}
        />
      </div>
    );
  }

  // Unified timeline: historical turns plus optional baseline projection.
  interface PlottedPoint {
    key: string;
    label: string;
    rate: number;
    expectedRate?: number;
    durableShiftPct?: number;
    isForecast: boolean;
  }
  const plotted: PlottedPoint[] = [
    ...data.map((d) => ({
      key: `t-${d.turn}`,
      label: `T${d.turn}`,
      rate: d.rate,
      expectedRate: showExpectedOverlay ? expectedByTurn.get(d.turn) : undefined,
      isForecast: false,
    })),
    ...(forecastActive
      ? forecastTrajectory.map((pt) => ({
          key: `f-${pt.step}`,
          label: `T+${pt.step}`,
          rate: activeSeries === "expectedInflation" ? pt.expected : pt.cpi,
          expectedRate: showExpectedOverlay ? pt.expected : undefined,
          durableShiftPct: pt.durableShiftPct,
          isForecast: true,
        }))
      : []),
  ];
  const lastActualIdx = data.length - 1;

  // Compute Y bounds with padding
  const overlayValues = showExpectedOverlay
    ? plotted.map((d) => d.expectedRate).filter((v): v is number => v !== undefined)
    : [];
  const values = [...plotted.map((d) => d.rate), ...overlayValues];
  let minVal = Math.min(...values);
  let maxVal = Math.max(...values);

  if (config.refLine !== undefined) {
    minVal = Math.min(minVal, config.refLine);
    maxVal = Math.max(maxVal, config.refLine);
  }

  const range = maxVal - minVal || 1;
  minVal = minVal - range * 0.1;
  maxVal = maxVal + range * 0.1;
  const yRange = maxVal - minVal;

  function toX(i: number): number {
    if (plotted.length <= 1) return PAD_LEFT + INNER_W / 2;
    return PAD_LEFT + (i / (plotted.length - 1)) * INNER_W;
  }

  function toY(value: number): number {
    return PAD_TOP + ((maxVal - value) / yRange) * INNER_H;
  }

  const points = plotted.map((d, i) => ({
    x: toX(i),
    y: toY(d.rate),
    expectedY: d.expectedRate !== undefined ? toY(d.expectedRate) : undefined,
    ...d,
  }));

  const actualPoints = points.slice(0, lastActualIdx + 1);
  const forecastPoints = forecastActive ? points.slice(lastActualIdx) : [];
  const actualPolyline = actualPoints.map((p) => `${p.x},${p.y}`).join(" ");
  const forecastPolyline = forecastPoints.map((p) => `${p.x},${p.y}`).join(" ");
  const fullPolyline = points.map((p) => `${p.x},${p.y}`).join(" ");

  const actualExpPoints = showExpectedOverlay
    ? actualPoints.filter(
        (p): p is typeof p & { expectedY: number; expectedRate: number } =>
          p.expectedY !== undefined && p.expectedRate !== undefined
      )
    : [];
  const forecastExpPoints =
    showExpectedOverlay && forecastActive
      ? forecastPoints.filter(
          (p): p is typeof p & { expectedY: number; expectedRate: number } =>
            p.expectedY !== undefined && p.expectedRate !== undefined
        )
      : [];
  const actualExpPolyline = actualExpPoints.map((p) => `${p.x},${p.expectedY}`).join(" ");
  const forecastExpPolyline = forecastExpPoints.map((p) => `${p.x},${p.expectedY}`).join(" ");
  const nowPoint = forecastActive ? points[lastActualIdx] : null;

  const yLabels: number[] = [];
  for (let i = 0; i <= 4; i++) {
    yLabels.push(minVal + (yRange * i) / 4);
  }

  const xLabelIndices: number[] = [];
  if (plotted.length <= 8) {
    plotted.forEach((_, i) => xLabelIndices.push(i));
  } else {
    const step = Math.floor((plotted.length - 1) / 4);
    for (let i = 0; i <= 4; i++) {
      xLabelIndices.push(Math.min(i * step, plotted.length - 1));
    }
    if (!xLabelIndices.includes(plotted.length - 1)) {
      xLabelIndices[xLabelIndices.length - 1] = plotted.length - 1;
    }
    if (forecastActive && !xLabelIndices.includes(lastActualIdx)) {
      xLabelIndices.push(lastActualIdx);
      xLabelIndices.sort((a, b) => a - b);
    }
  }

  const hoveredPoint = hovered !== null ? points[hovered] : null;
  const gradientId = `econTrend-${activeSeries}-${gdpMode}`;
  const hasLegendBar = showExpectedOverlay || canForecast;

  return (
    <div>
      {controls}
      {hasLegendBar && (
        <div className="mt-2.5 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-body-sm">
          {hoveredPoint ? (
            <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
              <span className="text-muted">
                {hoveredPoint.label}
                {hoveredPoint.isForecast ? " (proj)" : ""}
              </span>
              <span className="font-semibold" style={{ color: config.color }}>
                {hoveredPoint.rate.toFixed(2)}
                {config.unit}
              </span>
              {hoveredPoint.expectedRate !== undefined && (
                <span
                  className="font-semibold"
                  style={{ color: SERIES_CONFIG.expectedInflation.color }}
                >
                  Exp {hoveredPoint.expectedRate.toFixed(2)}%
                </span>
              )}
              {hoveredPoint.durableShiftPct !== undefined && (
                <span className="text-muted">
                  Durables {hoveredPoint.durableShiftPct > 0 ? "+" : ""}
                  {hoveredPoint.durableShiftPct}%
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 text-muted">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <span
                  aria-hidden
                  className="inline-block h-0.5 w-3"
                  style={{ backgroundColor: config.color }}
                />
                {config.label}
              </span>
              {showExpectedOverlay && (
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <span
                    aria-hidden
                    className="inline-block h-0.5 w-3"
                    style={{ backgroundColor: SERIES_CONFIG.expectedInflation.color }}
                  />
                  Expected CPI
                </span>
              )}
              {forecastActive && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="inline-block w-3 border-t-2 border-dashed"
                    style={{ borderColor: config.color }}
                  />
                  {forecastTurns}-turn policy-hold proj
                </span>
              )}
            </div>
          )}
          {canForecast && (
            <ForecastModeToggle
              showForecast={showForecast}
              horizonTurns={forecastTurns}
              onChange={setShowForecast}
            />
          )}
        </div>
      )}
      <div className={`relative select-none ${hasLegendBar ? "mt-1.5" : "mt-3"}`}>
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full"
          style={{ height: HEIGHT }}
          onMouseLeave={() => setHovered(null)}
        >
          {/* Forecast backdrop */}
          {nowPoint && (
            <rect
              x={nowPoint.x}
              y={PAD_TOP}
              width={WIDTH - PAD_RIGHT - nowPoint.x}
              height={INNER_H}
              fill="currentColor"
              className="text-card-muted/35"
            />
          )}

          {/* Y-axis grid lines + labels */}
          {yLabels.map((v, i) => {
            const y = toY(v);
            return (
              <g key={i}>
                <line
                  x1={PAD_LEFT}
                  y1={y}
                  x2={WIDTH - PAD_RIGHT}
                  y2={y}
                  stroke="currentColor"
                  strokeWidth={1}
                  className="text-card-border/40"
                />
                <text
                  x={PAD_LEFT - 4}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={9}
                  className="fill-muted/60"
                >
                  {v.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Reference line */}
          {config.refLine !== undefined && (
            <g>
              <line
                x1={PAD_LEFT}
                y1={toY(config.refLine)}
                x2={WIDTH - PAD_RIGHT}
                y2={toY(config.refLine)}
                stroke={config.color}
                strokeWidth={1}
                strokeDasharray="4 3"
                opacity={0.5}
              />
              <text
                x={WIDTH - PAD_RIGHT + 2}
                y={toY(config.refLine) + 3}
                fontSize={8}
                className="fill-muted/50"
              >
                {config.refLine}%
              </text>
            </g>
          )}

          {/* Vertical Now divider when forecast is active */}
          {nowPoint && (
            <line
              x1={nowPoint.x}
              y1={PAD_TOP}
              x2={nowPoint.x}
              y2={PAD_TOP + INNER_H}
              stroke="currentColor"
              strokeWidth={1}
              strokeDasharray="3 3"
              className="text-muted/50"
            />
          )}

          {/* Area fill */}
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={config.color} stopOpacity={0.2} />
              <stop offset="100%" stopColor={config.color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <polygon
            points={`${points[0].x},${PAD_TOP + INNER_H} ${fullPolyline} ${points[points.length - 1].x},${PAD_TOP + INNER_H}`}
            fill={`url(#${gradientId})`}
          />

          {/* Main historical line (solid) */}
          <polyline
            points={actualPolyline}
            fill="none"
            stroke={config.color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Forecast continuation line (dashed) */}
          {forecastActive && forecastPoints.length >= 2 && (
            <polyline
              points={forecastPolyline}
              fill="none"
              stroke={config.color}
              strokeWidth={2}
              strokeDasharray="5 3"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {/* Expected CPI overlay when viewing Inflation */}
          {showExpectedOverlay && actualExpPoints.length >= 2 && (
            <polyline
              points={actualExpPolyline}
              fill="none"
              stroke={SERIES_CONFIG.expectedInflation.color}
              strokeWidth={1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {showExpectedOverlay && forecastActive && forecastExpPoints.length >= 2 && (
            <polyline
              points={forecastExpPolyline}
              fill="none"
              stroke={SERIES_CONFIG.expectedInflation.color}
              strokeWidth={1.75}
              strokeDasharray="4 3"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {/* Anchor dots at Now and forecast horizon */}
          {nowPoint && (
            <>
              <circle cx={nowPoint.x} cy={nowPoint.y} r={3} fill={config.color} />
              {nowPoint.expectedY !== undefined && (
                <circle
                  cx={nowPoint.x}
                  cy={nowPoint.expectedY}
                  r={2.5}
                  fill={SERIES_CONFIG.expectedInflation.color}
                />
              )}
              <circle
                cx={points[points.length - 1].x}
                cy={points[points.length - 1].y}
                r={3}
                fill={config.color}
              />
            </>
          )}

          {/* Hover hit targets */}
          {points.map((p, i) => {
            const prevX = i > 0 ? points[i - 1].x : p.x;
            const nextX = i < points.length - 1 ? points[i + 1].x : p.x;
            const hitX = (prevX + p.x) / 2;
            const hitW = (nextX + p.x) / 2 - hitX;
            return (
              <rect
                key={p.key}
                x={hitX}
                y={PAD_TOP}
                width={Math.max(hitW, 8)}
                height={INNER_H}
                fill="transparent"
                onMouseEnter={() => setHovered(i)}
              />
            );
          })}

          {/* Hover crosshair + dot */}
          {hoveredPoint && (
            <>
              <line
                x1={hoveredPoint.x}
                y1={PAD_TOP}
                x2={hoveredPoint.x}
                y2={PAD_TOP + INNER_H}
                stroke={config.color}
                strokeWidth={1}
                strokeDasharray="3 2"
                opacity={0.6}
              />
              <circle cx={hoveredPoint.x} cy={hoveredPoint.y} r={4} fill={config.color} />
              {hoveredPoint.expectedY !== undefined && (
                <circle
                  cx={hoveredPoint.x}
                  cy={hoveredPoint.expectedY}
                  r={3.5}
                  fill={SERIES_CONFIG.expectedInflation.color}
                />
              )}
            </>
          )}

          {/* X-axis turn labels */}
          {xLabelIndices.map((i) => (
            <text
              key={points[i].key}
              x={points[i].x}
              y={HEIGHT - 6}
              textAnchor="middle"
              fontSize={9}
              className={
                forecastActive && i === lastActualIdx
                  ? "fill-foreground font-semibold"
                  : "fill-muted/70"
              }
            >
              {forecastActive && i === lastActualIdx ? `${points[i].label}` : points[i].label}
            </text>
          ))}
        </svg>

        {/* Tooltip for single-series views without inline legend bar */}
        {!hasLegendBar && hoveredPoint && (
          <div className="pointer-events-none absolute top-2 right-3 flex flex-wrap items-center gap-2 rounded-md border border-card-border bg-card px-2.5 py-1.5 text-body-sm shadow-card">
            <span className="text-muted">{hoveredPoint.label}</span>
            <span className="font-semibold tabular-nums" style={{ color: config.color }}>
              {hoveredPoint.rate.toFixed(2)}
              {config.unit}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function GdpModeToggle({
  mode,
  onChange,
}: {
  mode: "nominal" | "real";
  onChange: (m: "nominal" | "real") => void;
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-card-border bg-card-muted p-0.5">
      {(["nominal", "real"] as const).map((m) => (
        <button
          key={m}
          onClick={() => onChange(m)}
          className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all capitalize ${
            mode === m
              ? "bg-card text-foreground shadow-card border border-card-border"
              : "text-muted hover:text-foreground"
          }`}
        >
          {m}
        </button>
      ))}
    </div>
  );
}

function ForecastModeToggle({
  showForecast,
  horizonTurns,
  onChange,
}: {
  showForecast: boolean;
  horizonTurns: number;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-card-border bg-card-muted p-0.5">
      <button
        type="button"
        onClick={() => onChange(false)}
        className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
          !showForecast
            ? "bg-card text-foreground shadow-card border border-card-border"
            : "text-muted hover:text-foreground"
        }`}
      >
        History
      </button>
      <button
        type="button"
        onClick={() => onChange(true)}
        className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
          showForecast
            ? "bg-card text-foreground shadow-card border border-card-border"
            : "text-muted hover:text-foreground"
        }`}
      >
        +{horizonTurns}t forecast
      </button>
    </div>
  );
}

function ViewToggle({
  view,
  onChange,
}: {
  view: "chart" | "table";
  onChange: (v: "chart" | "table") => void;
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-md border border-card-border bg-card-muted p-0.5">
      <button
        onClick={() => onChange("chart")}
        className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
          view === "chart"
            ? "bg-card text-foreground shadow-card border border-card-border"
            : "text-muted hover:text-foreground"
        }`}
      >
        Chart
      </button>
      <button
        onClick={() => onChange("table")}
        className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
          view === "table"
            ? "bg-card text-foreground shadow-card border border-card-border"
            : "text-muted hover:text-foreground"
        }`}
      >
        Table
      </button>
    </div>
  );
}

function SeriesTable({
  data,
  config,
  activeSeries,
  gdpMode,
  nominalGdpData,
  realGdpData,
  expectedByTurn,
  forecastTrajectory,
}: {
  data: DataPoint[];
  config: { label: string; color: string; unit: string };
  activeSeries: TrendSeries;
  gdpMode: "nominal" | "real";
  nominalGdpData: DataPoint[];
  realGdpData: DataPoint[];
  expectedByTurn?: ReadonlyMap<number, number>;
  forecastTrajectory?: readonly ForecastPoint[];
}) {
  const showBothGdp = activeSeries === "gdpGrowth";
  const showExpectedCol = activeSeries === "inflation" && Boolean(expectedByTurn);

  // Build lookup for the other GDP column
  const nominalMap = new Map(nominalGdpData.map((p) => [p.turn, p.rate]));
  const realMap = new Map(realGdpData.map((p) => [p.turn, p.rate]));

  const sorted = [...data].sort((a, b) => b.turn - a.turn);
  const forecastDesc = forecastTrajectory ? [...forecastTrajectory].reverse() : [];

  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-card-border">
      <table className="w-full text-body-sm">
        <thead>
          <tr className="border-b border-card-border bg-card-muted">
            <th className="px-3 py-2 text-left font-medium text-muted">Turn</th>
            {showBothGdp ? (
              <>
                <th className="px-3 py-2 text-right font-medium text-muted">Nominal</th>
                <th className="px-3 py-2 text-right font-medium text-muted">Real</th>
              </>
            ) : showExpectedCol ? (
              <>
                <th className="px-3 py-2 text-right font-medium text-muted">{config.label}</th>
                <th className="px-3 py-2 text-right font-medium text-muted">Expected CPI</th>
              </>
            ) : (
              <th className="px-3 py-2 text-right font-medium text-muted">{config.label}</th>
            )}
          </tr>
        </thead>
        <tbody>
          {forecastDesc.map((pt, idx) => (
            <tr key={`f-${pt.step}`} className={idx % 2 === 0 ? "bg-card-muted/30" : "bg-card"}>
              <td className="px-3 py-1.5 tabular-nums text-muted">T+{pt.step} (proj)</td>
              {showExpectedCol ? (
                <>
                  <td
                    className="px-3 py-1.5 text-right tabular-nums font-medium"
                    style={{ color: config.color }}
                  >
                    {pt.cpi.toFixed(2)}%
                  </td>
                  <td
                    className="px-3 py-1.5 text-right tabular-nums font-medium"
                    style={{ color: SERIES_CONFIG.expectedInflation.color }}
                  >
                    {pt.expected.toFixed(2)}%
                  </td>
                </>
              ) : (
                <td
                  className="px-3 py-1.5 text-right tabular-nums font-medium"
                  style={{ color: config.color }}
                >
                  {(activeSeries === "expectedInflation" ? pt.expected : pt.cpi).toFixed(2)}
                  {config.unit}
                </td>
              )}
            </tr>
          ))}
          {sorted.map((point, i) => {
            const isEven = (i + forecastDesc.length) % 2 === 0;
            const expRate = expectedByTurn?.get(point.turn);
            return (
              <tr key={point.turn} className={isEven ? "bg-card" : "bg-card-muted/40"}>
                <td className="px-3 py-1.5 tabular-nums text-muted">T{point.turn}</td>
                {showBothGdp ? (
                  <>
                    <td
                      className="px-3 py-1.5 text-right tabular-nums font-medium"
                      style={{
                        color: gdpMode === "nominal" ? config.color : undefined,
                      }}
                    >
                      {(nominalMap.get(point.turn) ?? 0).toFixed(2)}%
                    </td>
                    <td
                      className="px-3 py-1.5 text-right tabular-nums font-medium"
                      style={{
                        color: gdpMode === "real" ? config.color : undefined,
                      }}
                    >
                      {(realMap.get(point.turn) ?? 0).toFixed(2)}%
                    </td>
                  </>
                ) : showExpectedCol ? (
                  <>
                    <td
                      className="px-3 py-1.5 text-right tabular-nums font-medium"
                      style={{ color: config.color }}
                    >
                      {point.rate.toFixed(2)}
                      {config.unit}
                    </td>
                    <td
                      className="px-3 py-1.5 text-right tabular-nums font-medium"
                      style={{ color: SERIES_CONFIG.expectedInflation.color }}
                    >
                      {expRate !== undefined ? `${expRate.toFixed(2)}%` : "-"}
                    </td>
                  </>
                ) : (
                  <td
                    className="px-3 py-1.5 text-right tabular-nums font-medium"
                    style={{ color: config.color }}
                  >
                    {point.rate.toFixed(2)}
                    {config.unit}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SeriesToggle({
  active,
  onChange,
  dataMap,
}: {
  active: TrendSeries;
  onChange: (s: TrendSeries) => void;
  dataMap: Record<TrendSeries, DataPoint[]>;
}) {
  const series: TrendSeries[] = ["rate", "inflation", "expectedInflation", "gdpGrowth", "savings"];
  return (
    <div className="flex flex-wrap gap-1.5">
      {series.map((s) => {
        const cfg = SERIES_CONFIG[s];
        const hasData = dataMap[s] && dataMap[s].length > 0;
        const isActive = active === s;
        return (
          <button
            key={s}
            onClick={() => onChange(s)}
            disabled={!hasData}
            className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-all ${
              isActive
                ? "bg-card-elevated text-foreground shadow-card border border-card-border"
                : hasData
                  ? "text-muted hover:text-foreground hover:bg-card-muted border border-transparent"
                  : "text-muted/30 cursor-not-allowed border border-transparent"
            }`}
          >
            <span
              className="mr-1.5 inline-block h-2 w-2 rounded-full"
              style={{
                backgroundColor: isActive ? cfg.color : "transparent",
                border: `1.5px solid ${cfg.color}`,
                opacity: hasData ? 1 : 0.3,
              }}
            />
            {cfg.label}
          </button>
        );
      })}
    </div>
  );
}
