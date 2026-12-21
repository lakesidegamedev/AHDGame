"use client";

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface ConfidenceGaugeChartPoint {
  index: number;
  turn: number | null;
  value: number;
  at: string;
  reason: string;
  turnLabel: string;
}

export interface ConfidenceGaugeChartProps {
  chartData: ConfidenceGaugeChartPoint[];
  strokeColor: string;
  valueLabel: string;
  unknownTurnLabel: string;
  formatTurnLabel: (turn: number) => string;
  formatReasonLabel: (reason: string) => string;
}

export function ConfidenceGaugeChart({
  chartData,
  strokeColor,
  valueLabel,
  unknownTurnLabel,
  formatTurnLabel,
  formatReasonLabel,
}: ConfidenceGaugeChartProps) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
        <XAxis
          dataKey="index"
          tick={{ fontSize: 12 }}
          stroke="var(--color-muted)"
          tickFormatter={(index: number) => chartData[index]?.turnLabel ?? ""}
          minTickGap={24}
        />
        <YAxis
          domain={[0, 100]}
          ticks={[0, 25, 50, 75, 100]}
          tick={{ fontSize: 12 }}
          stroke="var(--color-muted)"
        />
        <Tooltip
          labelFormatter={(_label, entries) => {
            const point = entries[0]?.payload as ConfidenceGaugeChartPoint | undefined;
            return point?.turn === null || point?.turn === undefined
              ? unknownTurnLabel
              : formatTurnLabel(point.turn);
          }}
          formatter={(entryValue, _name, item) => {
            const point = item.payload as ConfidenceGaugeChartPoint;
            return [
              `${Math.round(Number(entryValue))} / 100`,
              `${valueLabel} · ${formatReasonLabel(point.reason)}`,
            ];
          }}
          contentStyle={{
            backgroundColor: "var(--color-card)",
            border: "1px solid var(--color-border)",
            fontSize: 12,
          }}
        />
        <Line
          type="monotone"
          dataKey="value"
          name={valueLabel}
          stroke={strokeColor}
          strokeWidth={2}
          dot={{ r: 2 }}
          activeDot={{ r: 5 }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
