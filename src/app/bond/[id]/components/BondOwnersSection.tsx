"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { Avatar } from "@/components/Avatar";
import { useCurrency } from "@/contexts/CurrencyContext";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import type { BondOwnershipBalance, Holder } from "./bondTypes";
import { getBondHolderPresentation } from "./bondHolderPresentation";

const HOLDER_COLORS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#f59e0b",
  "#22c55e",
  "#14b8a6",
  "#ef4444",
  "#6366f1",
  "#f97316",
  "#06b6d4",
  "#84cc16",
  "#a855f7",
];
const PUBLIC_FLOAT_COLOR = "#6b7280";
const ITEMS_PER_PAGE = 10;

export function BondOwnersSection({
  holders,
  publicFloat,
  totalUnits,
  ownership,
}: {
  holders: Holder[];
  publicFloat: number;
  totalUnits: number;
  ownership?: BondOwnershipBalance;
}) {
  const { formatAmount } = useCurrency();
  const [hovered, setHovered] = useState<number | null>(null);
  const [page, setPage] = useState(0);

  const percentOfIssue = (units: number) => (totalUnits > 0 ? (units / totalUnits) * 100 : 0);
  const otherSources = [
    {
      key: "float",
      label: "Public float",
      units: publicFloat,
      value: ownership?.publicFloatValue,
      color: PUBLIC_FLOAT_COLOR,
    },
    {
      key: "unidentified",
      label: "Unidentified holders",
      units: ownership?.unidentifiedUnits ?? 0,
      value: ownership?.unidentifiedValue,
      color: "var(--muted)",
    },
    {
      key: "discrepancy",
      label: "Unit discrepancy",
      units: ownership?.unitDiscrepancy ?? 0,
      value: undefined,
      color: "var(--muted)",
    },
  ].filter((source) => source.units !== 0);
  const allRows = [
    ...holders.map((holder, i) => ({
      key: `${holder.type}:${holder.id}`,
      label: holder.name,
      units: holder.units,
      color: HOLDER_COLORS[i % HOLDER_COLORS.length],
      value: holder.value,
      holder,
    })),
    ...otherSources.map((source) => ({ ...source, holder: null })),
  ];
  const chartValid =
    totalUnits > 0 && ownership?.unitDiscrepancy === 0 && allRows.every((row) => row.units >= 0);
  const slices = chartValid ? allRows.filter((row) => row.units > 0) : [];

  // ── Donut ──────────────────────────────────────────────────────────────────
  const size = 200;
  const cx = size / 2;
  const cy = size / 2;
  const R = 82;
  const r = 50;
  const sliceAngles = slices.reduce<{ start: number; end: number }[]>((acc, slice) => {
    const prevEnd = acc.length > 0 ? acc[acc.length - 1].end : -Math.PI / 2;
    const angle = (slice.units / totalUnits) * 2 * Math.PI;
    return [...acc, { start: prevEnd, end: prevEnd + angle }];
  }, []);

  const segments = slices.map((slice, idx) => {
    const { start: startAngle, end: endAngle } = sliceAngles[idx];
    const angle = endAngle - startAngle;

    const isHovered = hovered === idx;
    const isDimmed = hovered !== null && !isHovered;

    if (slice.units === totalUnits) {
      return (
        <g key={slice.key}>
          <circle
            cx={cx}
            cy={cy}
            r={R}
            fill={slice.color}
            opacity={isDimmed ? 0.45 : 1}
            style={{ transition: "opacity 0.12s" }}
            onMouseEnter={() => setHovered(idx)}
            className="cursor-pointer"
          />
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="var(--color-card)"
            style={{ pointerEvents: "none" }}
          />
        </g>
      );
    }

    const x1 = cx + R * Math.cos(startAngle);
    const y1 = cy + R * Math.sin(startAngle);
    const x2 = cx + R * Math.cos(endAngle);
    const y2 = cy + R * Math.sin(endAngle);
    const x3 = cx + r * Math.cos(endAngle);
    const y3 = cy + r * Math.sin(endAngle);
    const x4 = cx + r * Math.cos(startAngle);
    const y4 = cy + r * Math.sin(startAngle);
    const largeArc = angle > Math.PI ? 1 : 0;
    const d = `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;

    return (
      <path
        key={slice.key}
        d={d}
        fill={slice.color}
        stroke="var(--color-card)"
        strokeWidth={2}
        opacity={isDimmed ? 0.45 : 1}
        style={{ transition: "opacity 0.12s" }}
        onMouseEnter={() => setHovered(idx)}
        className="cursor-pointer"
      />
    );
  });

  const hoveredSlice = hovered !== null ? slices[hovered] : null;
  const truncate = (s: string, max = 14) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

  // ── Pagination ─────────────────────────────────────────────────────────────
  const totalPages = Math.ceil(holders.length / ITEMS_PER_PAGE);
  const pageRows = [
    ...allRows.slice(page * ITEMS_PER_PAGE, Math.min((page + 1) * ITEMS_PER_PAGE, holders.length)),
    ...allRows.slice(holders.length),
  ];

  return (
    <div className="rounded-xl border border-card-border bg-card overflow-hidden shadow-card">
      <div className="px-6 py-4 border-b border-card-border flex items-center justify-between">
        <h2 className="text-heading font-bold text-foreground">Bond ownership</h2>
        <span className="font-mono text-body-sm text-muted tabular-nums">
          {totalUnits.toLocaleString("en-US")} total units
        </span>
      </div>

      <div className="p-6">
        <div className="flex flex-col lg:flex-row gap-8">
          {/* Donut + legend */}
          <div className="flex flex-col sm:flex-row lg:flex-col items-center gap-5 shrink-0">
            {chartValid ? (
              <svg
                viewBox={`0 0 ${size} ${size}`}
                className="w-44 h-44 shrink-0"
                onMouseLeave={() => setHovered(null)}
                role="img"
                aria-label="Bond ownership split"
              >
                {segments}
                {hoveredSlice ? (
                  <>
                    <text
                      x={cx}
                      y={cy - 7}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize="13"
                      fontWeight="700"
                      fill="var(--color-foreground)"
                    >
                      {percentOfIssue(hoveredSlice.units).toFixed(1)}%
                    </text>
                    <text
                      x={cx}
                      y={cy + 10}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize="8.5"
                      fill="var(--color-muted)"
                    >
                      {truncate(hoveredSlice.label)}
                    </text>
                  </>
                ) : (
                  <>
                    <text
                      x={cx}
                      y={cy - 7}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize="11"
                      fontWeight="600"
                      fill="var(--color-foreground)"
                    >
                      {totalUnits.toLocaleString("en-US")}
                    </text>
                    <text
                      x={cx}
                      y={cy + 10}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize="8.5"
                      fill="var(--color-muted)"
                    >
                      total units
                    </text>
                  </>
                )}
              </svg>
            ) : (
              <p className="text-body-sm text-muted">Ownership chart unavailable</p>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-body max-w-xs">
              {slices.map((slice, idx) => (
                <button
                  key={slice.key}
                  type="button"
                  onMouseEnter={() => setHovered(idx)}
                  onMouseLeave={() => setHovered(null)}
                  className={`flex items-center gap-2 text-left transition-opacity ${
                    hovered !== null && hovered !== idx ? "opacity-40" : "opacity-100"
                  }`}
                >
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span className="text-foreground">{slice.label}</span>
                  <span className="text-muted tabular-nums">
                    {percentOfIssue(slice.units).toFixed(1)}%
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Holder table */}
          <div className="flex-1 min-w-0 overflow-x-auto">
            <table className="w-full text-body">
              <thead>
                <tr className="border-b border-card-border">
                  {["Holder", "Units", "% Total", "Mkt Value"].map((h, i) => (
                    <th
                      key={h}
                      className={`pb-2.5 text-body-sm font-bold uppercase tracking-wider text-muted ${i === 0 ? "text-left" : "text-right"}`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-card-border">
                {pageRows.map(({ holder, key, label, units, color, value }) => {
                  if (!holder) {
                    const signed = key === "discrepancy";
                    const signDisplay = signed ? "always" : "auto";
                    return (
                      <tr key={key}>
                        <td className="py-2.5 pr-4">
                          <div className="flex items-center gap-2.5">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-sm shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span className="font-medium text-foreground">{label}</span>
                          </div>
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums font-medium text-foreground">
                          {units.toLocaleString("en-US", { signDisplay })}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-muted">
                          {percentOfIssue(units).toLocaleString("en-US", {
                            signDisplay,
                            minimumFractionDigits: 1,
                            maximumFractionDigits: 1,
                          })}
                          %
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums text-foreground">
                          {value === undefined ? "N/A" : formatAmount(value)}
                        </td>
                      </tr>
                    );
                  }
                  const { href, imageUrl: imgSrc, typeLabel } = getBondHolderPresentation(holder);
                  return (
                    <tr key={key}>
                      <td className="py-2.5 pr-4">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-sm shrink-0"
                            style={{
                              backgroundColor: color,
                            }}
                          />
                          {holder.type === "character" || holder.type === "npp" ? (
                            <Avatar url={imgSrc} name={holder.name} size="h-7 w-7" />
                          ) : (
                            <div className="h-7 w-7 rounded-full overflow-hidden bg-card-elevated border border-card-border shrink-0 flex items-center justify-center text-muted">
                              {imgSrc ? (
                                <Image
                                  src={imgSrc}
                                  alt={holder.name}
                                  width={28}
                                  height={28}
                                  className="h-full w-full object-cover"
                                  unoptimized={bypassNextImageOptimization(imgSrc)}
                                />
                              ) : (
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                >
                                  <circle cx="12" cy="8" r="4" />
                                  <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
                                </svg>
                              )}
                            </div>
                          )}
                          <div className="min-w-0">
                            {href ? (
                              <Link
                                href={href}
                                className="font-medium text-foreground hover:text-primary transition-colors truncate block"
                              >
                                {holder.name}
                              </Link>
                            ) : (
                              <span className="font-medium text-foreground truncate block">
                                {holder.name}
                              </span>
                            )}
                            <span className="text-body-sm font-medium text-muted">{typeLabel}</span>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium text-foreground">
                        {holder.units.toLocaleString("en-US")}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-muted">
                        {percentOfIssue(holder.units).toFixed(1)}%
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-foreground">
                        {formatAmount(holder.value)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {totalPages > 1 && (
              <div className="flex items-center justify-between mt-4 pt-3 border-t border-card-border">
                <span className="text-body-sm text-muted">
                  {page * ITEMS_PER_PAGE + 1} to{" "}
                  {Math.min((page + 1) * ITEMS_PER_PAGE, holders.length)} of {holders.length}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page === 0}
                    className="px-2.5 py-1 rounded-lg border border-card-border text-body-sm text-muted hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    ← Prev
                  </button>
                  {Array.from({ length: totalPages }, (_, i) => (
                    <button
                      key={i}
                      onClick={() => setPage(i)}
                      className={`px-2.5 py-1 rounded-lg text-body-sm transition-colors ${
                        i === page
                          ? "bg-primary text-primary-foreground"
                          : "border border-card-border text-muted hover:text-foreground"
                      }`}
                    >
                      {i + 1}
                    </button>
                  ))}
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                    disabled={page === totalPages - 1}
                    className="px-2.5 py-1 rounded-lg border border-card-border text-body-sm text-muted hover:text-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Next →
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
