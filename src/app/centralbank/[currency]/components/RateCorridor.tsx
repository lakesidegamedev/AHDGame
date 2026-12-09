"use client";

import { useMemo, useState } from "react";
import { corridorVerdict, inflationTrendLabel } from "@/lib/centralBank/rateCorridor";
import { useTranslations } from "next-intl";
import { formatPercent, formatPercentagePoints, formatScore } from "@/lib/ui/numbers";
import type { TurnSnapshot } from "./centralBankTypes";
import { CentralBankFigure, CentralBankSection } from "./CentralBankSection";

const STANCE_STYLE: Record<"restrictive" | "neutral" | "accommodative", string> = {
  restrictive: "text-success",
  neutral: "text-foreground",
  accommodative: "text-error",
};

const STANCE_LABEL: Record<"restrictive" | "neutral" | "accommodative", string> = {
  restrictive: "Restrictive",
  neutral: "Neutral",
  accommodative: "Accommodative",
};

const PRIME_COLOR = "var(--color-primary, #6366f1)";
const INFLATION_COLOR = "var(--color-warning, #f59e0b)";

const WIDTH = 600;
const HEIGHT = 180;
const PAD_LEFT = 40;
const PAD_RIGHT = 32;
const PAD_TOP = 12;
const PAD_BOTTOM = 28;
const INNER_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const INNER_H = HEIGHT - PAD_TOP - PAD_BOTTOM;

interface AlignedPoint {
  turn: number;
  prime: number;
  inflation: number;
  real: number;
}

function dedupeByTurn(history: readonly TurnSnapshot[]): Map<number, number> {
  const byTurn = new Map<number, number>();
  for (const item of history) {
    if (Number.isFinite(item.turn) && Number.isFinite(item.rate)) {
      byTurn.set(item.turn, item.rate);
    }
  }
  return byTurn;
}

function alignRateAndInflation(
  primeHistory: readonly TurnSnapshot[],
  inflationHistory: readonly TurnSnapshot[],
  fallbackPrime: number,
  fallbackInflation: number
): AlignedPoint[] {
  const primeMap = dedupeByTurn(primeHistory);
  const inflMap = dedupeByTurn(inflationHistory);
  const turns = Array.from(new Set([...primeMap.keys(), ...inflMap.keys()])).sort((a, b) => a - b);
  if (turns.length === 0) return [];

  const firstPrime = primeMap.get(turns[0]) ?? primeHistory[0]?.rate ?? fallbackPrime;
  const firstInfl = inflMap.get(turns[0]) ?? inflationHistory[0]?.rate ?? fallbackInflation;

  let lastPrime = firstPrime;
  let lastInfl = firstInfl;
  return turns.map((turn) => {
    const prime = primeMap.get(turn) ?? lastPrime;
    const inflation = inflMap.get(turn) ?? lastInfl;
    lastPrime = prime;
    lastInfl = inflation;
    return { turn, prime, inflation, real: prime - inflation };
  });
}

/**
 * Dual-series Prime rate vs. Inflation (CPI) chart styled identically to
 * AHD's EconomicTrendsChart (same SVG canvas, gridlines, gradients, hover
 * crosshair/tooltip, and Chart/Table toggle).
 */
export function RateCorridor({
  interestRateHistory,
  inflationHistory,
  primeRate,
  currentInflation,
  expectedInflation,
  neutralPrimeRate,
  isSharedPolicyArea,
}: {
  interestRateHistory: TurnSnapshot[];
  inflationHistory: TurnSnapshot[];
  primeRate: number;
  currentInflation: number;
  expectedInflation?: number;
  neutralPrimeRate?: number;
  isSharedPolicyArea: boolean;
}) {
  const t = useTranslations("centralBank");
  const [hovered, setHovered] = useState<number | null>(null);
  const [view, setView] = useState<"chart" | "table">("chart");

  const verdict = corridorVerdict(primeRate, currentInflation);
  const trend = inflationTrendLabel(inflationHistory);
  const realSpread = primeRate - currentInflation;

  const series = useMemo(
    () => alignRateAndInflation(interestRateHistory, inflationHistory, primeRate, currentInflation),
    [interestRateHistory, inflationHistory, primeRate, currentInflation]
  );

  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-4 text-body-sm">
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <span
            aria-hidden
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: PRIME_COLOR }}
          />
          Prime rate
        </span>
        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
          <span
            aria-hidden
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: INFLATION_COLOR }}
          />
          Inflation (CPI)
        </span>
        {neutralPrimeRate != null && (
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span aria-hidden className="inline-block w-3 border-t border-dashed border-muted" />
            Neutral {formatPercent(neutralPrimeRate, 1)}
          </span>
        )}
      </div>
      <div className="flex items-center gap-0.5 rounded-md border border-card-border bg-card-muted p-0.5">
        <button
          type="button"
          onClick={() => setView("chart")}
          className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
            view === "chart"
              ? "border border-card-border bg-card text-foreground shadow-card"
              : "text-muted hover:text-foreground"
          }`}
        >
          Chart
        </button>
        <button
          type="button"
          onClick={() => setView("table")}
          className={`rounded px-2.5 py-1 text-body-sm font-medium transition-all ${
            view === "table"
              ? "border border-card-border bg-card text-foreground shadow-card"
              : "text-muted hover:text-foreground"
          }`}
        >
          Table
        </button>
      </div>
    </div>
  );

  const renderChartBody = () => {
    if (series.length < 2) {
      return (
        <div className="flex h-24 items-center justify-center text-body-sm text-muted">
          Not enough data yet. Check back after the next turn.
        </div>
      );
    }

    if (view === "table") {
      const sorted = [...series].reverse();
      return (
        <div className="mt-3 overflow-x-auto rounded-lg border border-card-border">
          <table className="w-full text-body-sm">
            <thead>
              <tr className="border-b border-card-border bg-card-muted">
                <th className="px-3 py-2 text-left font-medium text-muted">Turn</th>
                <th className="px-3 py-2 text-right font-medium text-muted">Prime rate</th>
                <th className="px-3 py-2 text-right font-medium text-muted">Inflation</th>
                <th className="px-3 py-2 text-right font-medium text-muted">Real rate</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((point, i) => (
                <tr key={point.turn} className={i % 2 === 0 ? "bg-card" : "bg-card-muted/40"}>
                  <td className="px-3 py-1.5 font-mono tabular-nums text-muted">T{point.turn}</td>
                  <td
                    className="px-3 py-1.5 text-right font-mono font-medium tabular-nums"
                    style={{ color: PRIME_COLOR }}
                  >
                    {formatPercent(point.prime, 2)}
                  </td>
                  <td
                    className="px-3 py-1.5 text-right font-mono font-medium tabular-nums"
                    style={{ color: INFLATION_COLOR }}
                  >
                    {formatPercent(point.inflation, 2)}
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right font-mono font-medium tabular-nums ${
                      point.real > 0.5
                        ? "text-success"
                        : point.real < -0.5
                          ? "text-error"
                          : "text-foreground"
                    }`}
                  >
                    {formatPercentagePoints(point.real, 2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    const allValues = series.flatMap((d) => [d.prime, d.inflation]);
    if (neutralPrimeRate != null) allValues.push(neutralPrimeRate);
    let minVal = Math.min(...allValues);
    let maxVal = Math.max(...allValues);
    const range = maxVal - minVal || 1;
    minVal = minVal - range * 0.12;
    maxVal = maxVal + range * 0.12;
    const yRange = maxVal - minVal;

    const toX = (i: number) =>
      series.length <= 1 ? PAD_LEFT + INNER_W / 2 : PAD_LEFT + (i / (series.length - 1)) * INNER_W;
    const toY = (value: number) => PAD_TOP + ((maxVal - value) / yRange) * INNER_H;

    const points = series.map((d, i) => ({
      ...d,
      x: toX(i),
      primeY: toY(d.prime),
      inflY: toY(d.inflation),
    }));

    const primeLine = points.map((p) => `${p.x},${p.primeY}`).join(" ");
    const inflLine = points.map((p) => `${p.x},${p.inflY}`).join(" ");

    const yLabels: number[] = [];
    for (let i = 0; i <= 4; i++) {
      yLabels.push(minVal + (yRange * i) / 4);
    }

    const xLabelIndices: number[] = [];
    if (series.length <= 5) {
      series.forEach((_, i) => xLabelIndices.push(i));
    } else {
      const step = Math.floor((series.length - 1) / 4);
      for (let i = 0; i <= 4; i++) {
        xLabelIndices.push(Math.min(i * step, series.length - 1));
      }
      if (!xLabelIndices.includes(series.length - 1)) {
        xLabelIndices[xLabelIndices.length - 1] = series.length - 1;
      }
    }

    const hoveredPoint = hovered !== null ? points[hovered] : null;
    const baseY = PAD_TOP + INNER_H;

    return (
      <div className="relative mt-3 select-none">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full"
          style={{ height: HEIGHT }}
          onMouseLeave={() => setHovered(null)}
          role="img"
          aria-label="Policy rate and inflation history"
        >
          <defs>
            <linearGradient id="rateCorridorPrimeGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={PRIME_COLOR} stopOpacity={0.2} />
              <stop offset="100%" stopColor={PRIME_COLOR} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="rateCorridorInflGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={INFLATION_COLOR} stopOpacity={0.14} />
              <stop offset="100%" stopColor={INFLATION_COLOR} stopOpacity={0} />
            </linearGradient>
          </defs>

          {/* Y-axis gridlines + labels */}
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
                  {formatScore(v, 1)}
                </text>
              </g>
            );
          })}

          {/* Neutral rate reference line */}
          {neutralPrimeRate != null && (
            <g>
              <line
                x1={PAD_LEFT}
                y1={toY(neutralPrimeRate)}
                x2={WIDTH - PAD_RIGHT}
                y2={toY(neutralPrimeRate)}
                stroke="currentColor"
                strokeWidth={1}
                strokeDasharray="4 3"
                opacity={0.45}
                className="text-muted"
              />
              <text
                x={WIDTH - PAD_RIGHT + 3}
                y={toY(neutralPrimeRate) + 3}
                fontSize={8}
                className="fill-muted/60"
              >
                {formatPercent(neutralPrimeRate, 1)}
              </text>
            </g>
          )}

          {/* Soft area fills matching EconomicTrendsChart */}
          <polygon
            points={`${points[0].x},${baseY} ${inflLine} ${points[points.length - 1].x},${baseY}`}
            fill="url(#rateCorridorInflGrad)"
          />
          <polygon
            points={`${points[0].x},${baseY} ${primeLine} ${points[points.length - 1].x},${baseY}`}
            fill="url(#rateCorridorPrimeGrad)"
          />

          {/* Inflation line (amber) */}
          <polyline
            points={inflLine}
            fill="none"
            stroke={INFLATION_COLOR}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Prime rate line (indigo/purple) */}
          <polyline
            points={primeLine}
            fill="none"
            stroke={PRIME_COLOR}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {/* Hover hit targets */}
          {points.map((p, i) => {
            const prevX = i > 0 ? points[i - 1].x : p.x;
            const nextX = i < points.length - 1 ? points[i + 1].x : p.x;
            const hitX = (prevX + p.x) / 2;
            const hitW = (nextX + p.x) / 2 - hitX;
            return (
              <rect
                key={p.turn}
                x={hitX}
                y={PAD_TOP}
                width={Math.max(hitW, 8)}
                height={INNER_H}
                fill="transparent"
                onMouseEnter={() => setHovered(i)}
              />
            );
          })}

          {/* Hover crosshair + dual dots */}
          {hoveredPoint && (
            <>
              <line
                x1={hoveredPoint.x}
                y1={PAD_TOP}
                x2={hoveredPoint.x}
                y2={baseY}
                stroke="currentColor"
                strokeWidth={1}
                strokeDasharray="3 2"
                opacity={0.5}
                className="text-muted"
              />
              <circle cx={hoveredPoint.x} cy={hoveredPoint.inflY} r={3.5} fill={INFLATION_COLOR} />
              <circle cx={hoveredPoint.x} cy={hoveredPoint.primeY} r={3.5} fill={PRIME_COLOR} />
            </>
          )}

          {/* X-axis turn labels */}
          {xLabelIndices.map((i) => (
            <text
              key={series[i].turn}
              x={points[i].x}
              y={HEIGHT - 6}
              textAnchor="middle"
              fontSize={9}
              className="fill-muted/70"
            >
              T{series[i].turn}
            </text>
          ))}
        </svg>

        {/* Dual-series hover tooltip */}
        {hoveredPoint && (
          <div className="pointer-events-none absolute right-3 top-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md border border-card-border bg-card px-2.5 py-1.5 text-body-sm shadow-card">
            <span className="text-muted">T{hoveredPoint.turn}</span>
            <span className="font-mono font-semibold tabular-nums" style={{ color: PRIME_COLOR }}>
              Prime {formatPercent(hoveredPoint.prime, 2)}
            </span>
            <span
              className="font-mono font-semibold tabular-nums"
              style={{ color: INFLATION_COLOR }}
            >
              CPI {formatPercent(hoveredPoint.inflation, 2)}
            </span>
            <span className="font-mono tabular-nums text-muted">
              Real {formatPercentagePoints(hoveredPoint.real, 2)}
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <CentralBankSection
      title="Policy rate & inflation"
      meta={`${STANCE_LABEL[verdict.stance]} stance · ${trend}`}
    >
      <div
        className={`mb-4 grid grid-cols-2 gap-4 border-b border-card-border/60 pb-3.5 ${
          expectedInflation != null ? "sm:grid-cols-5" : "sm:grid-cols-4"
        }`}
      >
        <CentralBankFigure label="Prime rate" value={formatPercent(primeRate, 2)} />
        <CentralBankFigure label="Inflation (CPI)" value={formatPercent(currentInflation, 2)} />
        {expectedInflation != null && (
          <CentralBankFigure label="Expected CPI" value={formatPercent(expectedInflation, 2)} />
        )}
        <CentralBankFigure
          label="Real rate"
          value={formatPercentagePoints(realSpread, 2)}
          valueClassName={STANCE_STYLE[verdict.stance]}
        />
        <CentralBankFigure
          label="Neutral rate"
          value={neutralPrimeRate != null ? formatPercent(neutralPrimeRate, 2) : "-"}
        />
      </div>

      {controls}
      {renderChartBody()}

      <p className="mt-3 text-body-sm text-muted">
        {verdict.copy}{" "}
        {isSharedPolicyArea
          ? t("rateCorridor.sharedCredibilityNote")
          : t("rateCorridor.credibilityNote", {
              neutral: formatScore(neutralPrimeRate ?? primeRate, 2),
            })}
      </p>
    </CentralBankSection>
  );
}
