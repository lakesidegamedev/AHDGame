"use client";

import { memo } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import { formatPct } from "../wikiElectionHelpers";
import type { PrimaryResult, PrimarySnapshotPoint } from "../wikiElectionTypes";

// Generate distinct shades of a hex color for multiple candidates in the same party.
function shadedColor(hex: string, index: number, total: number): string {
  if (total <= 1) return hex;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const factor = 1 - index * (0.45 / Math.max(total - 1, 1));
  const blend = (c: number) => Math.round(c * factor + 255 * (1 - factor));
  return `rgb(${blend(r)},${blend(g)},${blend(b)})`;
}

export interface PrimaryTrendChartProps {
  partyId: string;
  partyName: string;
  partyColor: string;
  candidates: PrimaryResult["candidates"];
  snapshotHistory: PrimarySnapshotPoint[];
}

export const PrimaryTrendChart = memo(function PrimaryTrendChart({
  partyId,
  partyName,
  partyColor,
  candidates,
  snapshotHistory,
}: PrimaryTrendChartProps) {
  const data = snapshotHistory
    .map((snap, i) => {
      const entries = snap.byParty[partyId] ?? [];
      const row: Record<string, number | string> = { t: i + 1 };
      for (const e of entries) {
        row[e.characterName] = Math.round(e.sharePct * 10) / 10;
      }
      return row;
    })
    .filter((row) => Object.keys(row).length > 1);

  if (data.length < 2) return null;

  const names = candidates.map((c) => c.characterName);
  const tickInterval = Math.max(1, Math.floor(data.length / 8));

  return (
    <div className="mb-4">
      <p className="text-body-sm font-medium text-muted mb-2">{partyName}: share over time</p>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart data={data} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
          <XAxis
            dataKey="t"
            tick={{ fontSize: 12, fill: "var(--color-muted)" }}
            interval={tickInterval - 1}
            tickLine={false}
            axisLine={false}
            label={{
              value: "Turn",
              position: "insideBottomRight",
              offset: 0,
              fontSize: 12,
              fill: "var(--color-muted)",
            }}
          />
          <YAxis
            domain={[0, 100]}
            tick={{ fontSize: 12, fill: "var(--color-muted)" }}
            tickFormatter={(v) => `${v}%`}
            tickLine={false}
            axisLine={false}
            width={36}
          />
          <RechartsTooltip
            contentStyle={{
              backgroundColor: "var(--color-card)",
              border: "1px solid var(--color-card-border)",
              borderRadius: "8px",
              fontSize: 12,
            }}
            labelStyle={{ color: "var(--color-muted)", marginBottom: 4 }}
            labelFormatter={(v) => `Turn ${v}`}
            formatter={(value) => [typeof value === "number" ? formatPct(value) : String(value)]}
          />
          <Legend
            wrapperStyle={{ fontSize: 12, paddingTop: 4 }}
            formatter={(value) => <span style={{ color: "var(--color-muted)" }}>{value}</span>}
          />
          {names.map((name, i) => (
            <Line
              key={name}
              type="monotone"
              dataKey={name}
              stroke={shadedColor(partyColor, i, names.length)}
              strokeWidth={i === 0 ? 2 : 1.5}
              dot={false}
              activeDot={{ r: 3 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
});
