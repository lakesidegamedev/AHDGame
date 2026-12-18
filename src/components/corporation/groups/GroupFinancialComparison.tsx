"use client";
import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { MONEY_PERIOD_HELP } from "@/lib/constants/moneyTimescale";
import { DenseLineChart } from "../dense/DenseLineChart";
import {
  DenseSection,
  Segmented,
  SmallButton,
  TableScroll,
  Td,
  Th,
  signTone,
} from "../dense/DenseKit";
import { FiguresGrid, type FigureCell } from "../ledger/FiguresGrid";
import { NoticeStrip } from "../ledger/NoticeStrip";
import {
  comparisonFlowFactor,
  comparisonHistory,
  comparisonCsv,
  computeConsolidatedExternalSummary,
  selectedFinancialSummary,
  sortComparisonMembers,
  type ComparisonSort,
  type ComparisonMetric,
  type FinancialBasis,
} from "@/lib/corporations/groups/rules/financialComparison";
import type { GroupBalanceSheet } from "@/lib/corporations/groups/groupBalanceSheet";
import type { GroupManagementView } from "./useGroupManagement";

const tones = ["text-gold", "text-info", "text-secondary", "text-success"];
const columns: ComparisonSort[] = ["name", "revenue", "costs", "income", "cash", "debt"];
const BASIS_KEYS: readonly FinancialBasis[] = ["turn", "day", "annual"];

export function GroupFinancialComparison({
  data,
  sheet,
}: {
  data: GroupManagementView;
  sheet: GroupBalanceSheet | null;
}) {
  const t = useTranslations("corporations.group"),
    { formatAmount } = useCurrency();
  const [selection, setSelection] = useState<string[] | null>(null),
    [basis, setBasis] = useState<FinancialBasis>("turn"),
    [metric, setMetric] = useState<ComparisonMetric>("revenue"),
    [range, setRange] = useState<12 | 24 | 48>(24),
    [sort, setSort] = useState<{ key: ComparisonSort; direction: 1 | -1 }>({
      key: "revenue",
      direction: -1,
    });
  const chosen = selection ?? data.members.map((m) => m.id),
    ids = new Set(chosen);
  const validSheet =
    sheet &&
    sheet.members.length === data.members.length &&
    data.members.every((m) => sheet.members.some((s) => s.corporationId === m.id))
      ? sheet
      : null;
  const selected = data.members
    .filter((m) => ids.has(m.id))
    .map((m) => ({
      ...m,
      currentCash:
        validSheet?.members.find((s) => s.corporationId === m.id)?.liquidCapitalAnchor ??
        m.liquidCapitalAnchor ??
        null,
      debt: m.currentDebtAnchor ?? null,
    }));
  const rows = sortComparisonMembers(selected, sort.key, sort.direction);
  const totals = selectedFinancialSummary(selected),
    consolidated = computeConsolidatedExternalSummary({
      latest: totals.latest,
      fundedSupplySummary: data.fundedSupplySummary,
      selectedMemberIds: chosen,
    }),
    history = comparisonHistory(selected, metric, data.currentTurn, range, basis),
    factor = comparisonFlowFactor(basis);
  const format = (n: number) => (Number.isFinite(n) ? formatAmount(n) : t("unavailable"));
  const amount = (n: number | null | undefined) => (n == null ? t("unavailable") : format(n));
  const label = (key: ComparisonSort) => t("comparisonColumns." + key);
  const tone = (id: string) => tones[data.members.findIndex((m) => m.id === id) % tones.length];

  function download() {
    const csv = comparisonCsv(rows, basis, [
      t("member"),
      t("turnLabel"),
      label("revenue"),
      label("costs"),
      label("income"),
      label("cash"),
      label("debt"),
      t("financialBasis"),
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
      a = document.createElement("a");
    a.href = url;
    a.download = "subsidiary-group-" + basis + "-anchor.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  const chartName = t("comparisonTrend", { metric: t("chartMetrics." + metric) });
  const figureCells: FigureCell[] = [
    {
      key: "revenue",
      label: t("selectedRevenue"),
      value: totals.latest ? format(totals.latest.revenue * factor) : t("unavailable"),
    },
    {
      key: "income",
      label: t("selectedIncome"),
      value: (
        <span className={totals.latest ? signTone(totals.latest.income) : ""}>
          {totals.latest ? format(totals.latest.income * factor) : t("unavailable")}
        </span>
      ),
    },
    {
      key: "margin",
      label: t("weightedMargin"),
      value:
        totals.margin == null
          ? t("unavailable")
          : t("percentage", { percent: Number(totals.margin.toFixed(1)) }),
    },
    {
      key: "cash",
      label: t("selectedCash"),
      value: amount(totals.cash),
    },
    ...(consolidated?.eliminationApplied
      ? [
          {
            key: "externalRevenue",
            label: t("externalRevenueCard"),
            value: format(consolidated.externalRevenueAnchor * factor),
          },
          {
            key: "eliminatedInternal",
            label: t("eliminatedInternalCard"),
            value: format(consolidated.eliminatedInternalTradeAnchor * factor),
          },
        ]
      : []),
  ];

  const selectionSummaryMeta =
    t("selectionCount", { count: selected.length, total: data.members.length }) +
    (totals.latest
      ? " · " + t("observationTurn", { turn: totals.latest.turn })
      : selected.length
        ? " · " + t("commonTurnUnavailable")
        : "");

  return (
    <div className="space-y-6">
      {/* Header & native Corporation Segmented toggles (Per turn | Daily | Annual + Currency + Export) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-card-border pb-3">
        <div className="min-w-0">
          <h2 className="text-heading font-semibold text-foreground">{t("financials")}</h2>
          <p className="mt-0.5 text-body-sm text-muted">{t("comparisonIntro")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            options={BASIS_KEYS.map((key) => ({
              value: key,
              label: t("periodShort." + key),
              title: MONEY_PERIOD_HELP,
            }))}
            value={basis}
            onChange={setBasis}
            ariaLabel={t("financialBasis")}
          />
          <SmallButton disabled={!selected.length} onClick={download}>
            <Download size={13} aria-hidden="true" />
            {t("export")}
          </SmallButton>
        </div>
      </div>

      {data.members.some((m) => m.history === null) && (
        <NoticeStrip tone="info" tag="PRIVACY">
          {t("comparisonPrivate")}
        </NoticeStrip>
      )}

      {/* Compact Member Selector bar */}
      <section
        className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-3"
        aria-label={t("compareMembers")}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {data.members.map((m) => (
            <label
              key={m.id}
              className={`inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border px-2.5 text-body-sm transition-colors ${
                ids.has(m.id)
                  ? "border-primary/60 bg-primary/10 text-foreground"
                  : "border-card-border bg-background text-muted hover:text-foreground"
              }`}
            >
              <input
                className="h-3.5 w-3.5 accent-primary"
                type="checkbox"
                checked={ids.has(m.id)}
                onChange={(e) =>
                  setSelection(
                    e.target.checked ? [...chosen, m.id] : chosen.filter((id) => id !== m.id)
                  )
                }
              />
              <span className="truncate">{m.name}</span>
              <span className={`shrink-0 text-body-sm ${tone(m.id)}`} aria-hidden="true">
                ●
              </span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <SmallButton onClick={() => setSelection(data.members.map((m) => m.id))}>
            {t("selectAll")}
          </SmallButton>
          <SmallButton
            onClick={() => setSelection(data.members.filter((m) => !m.isRoot).map((m) => m.id))}
          >
            {t("subsidiariesOnly")}
          </SmallButton>
          <SmallButton onClick={() => setSelection([])}>{t("clear")}</SmallButton>
        </div>
      </section>

      {/* KPI Strip via native FiguresGrid */}
      <div className="space-y-2">
        <p className="text-body-sm text-muted">{selectionSummaryMeta}</p>
        <FiguresGrid cells={figureCells} columns={{ base: 2, md: 4, lg: 4 }} />
      </div>

      {/* Left-aligned company + right-aligned numeric DenseSection table */}
      <DenseSection title={t("comparisonTable")}>
        <p className="mb-2 pt-1 text-body-sm text-muted">{t("comparisonBasisNote")}</p>
        <TableScroll>
          <table className="w-full border-collapse text-body-sm">
            <caption className="sr-only">{t("comparisonTable")}</caption>
            <thead>
              <tr>
                {columns.map((key) => {
                  const isName = key === "name";
                  const sorted = sort.key === key ? (sort.direction === 1 ? "asc" : "desc") : null;
                  return (
                    <Th
                      key={key}
                      align={isName ? "left" : "right"}
                      className={isName ? "min-w-48" : ""}
                      sorted={sorted}
                      onClick={() =>
                        setSort({
                          key,
                          direction: sort.key === key && sort.direction === 1 ? -1 : 1,
                        })
                      }
                    >
                      {label(key)}
                    </Th>
                  );
                })}
                <Th align="right">{t("turnLabel")}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.map((row) => {
                  const m = data.members.find((c) => c.id === row.id)!,
                    point = row.history?.[0];
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-card-border/60 transition-colors hover:bg-card-elevated/40"
                    >
                      <Td align="left" numeric={false} wrap className="min-w-48">
                        <Link
                          href={"/corporation/" + m.pathId}
                          className="font-semibold text-foreground hover:underline"
                        >
                          {row.name}
                        </Link>
                        <small className="mt-0.5 block text-body-sm text-muted">
                          {!m.isRoot && m.parentControl
                            ? t("parentVotingControl", {
                                parent:
                                  data.members.find((c) => c.id === m.parentControl!.corporationId)
                                    ?.name ?? t("parentCorporation"),
                                percent: m.parentControl.votingPercent,
                              })
                            : t(m.isRoot ? "parentLabel" : "subsidiaryLabel")}{" "}
                          · {t(m.operator === "npp" ? "npp" : "player")}
                        </small>
                      </Td>
                      {(["revenue", "costs", "income"] as const).map((k) => (
                        <Td
                          key={k}
                          align="right"
                          className={k === "income" && point ? signTone(point.income) : ""}
                        >
                          {point
                            ? format(point[k] * factor)
                            : row.history === null
                              ? t("privateFinancial")
                              : t("unavailable")}
                        </Td>
                      ))}
                      <Td align="right">{amount(row.currentCash)}</Td>
                      <Td align="right">
                        {row.debt == null && row.history === null
                          ? t("privateFinancial")
                          : amount(row.debt)}
                      </Td>
                      <Td align="right" className="text-muted">
                        {point?.turn ?? t("unavailable")}
                      </Td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-body-sm text-muted">
                    {t("noComparisonMembers")}
                  </td>
                </tr>
              )}
            </tbody>
            {selected.length > 0 && (
              <tfoot>
                <tr className="border-t border-card-border font-semibold">
                  <th
                    scope="row"
                    className="whitespace-nowrap border-t border-card-border px-2 py-1.5 text-left text-body-sm font-semibold text-foreground"
                  >
                    {t("selectedTotal")}
                  </th>
                  <Td align="right" className="font-semibold">
                    {amount(totals.latest ? totals.latest.revenue * factor : null)}
                  </Td>
                  <Td align="right" className="font-semibold">
                    {amount(totals.latest ? totals.latest.costs * factor : null)}
                  </Td>
                  <Td
                    align="right"
                    className={`font-semibold ${totals.latest ? signTone(totals.latest.income) : ""}`}
                  >
                    {amount(totals.latest ? totals.latest.income * factor : null)}
                  </Td>
                  <Td align="right" className="font-semibold">
                    {amount(totals.cash)}
                  </Td>
                  <Td align="right" className="font-semibold">
                    {amount(totals.debt)}
                  </Td>
                  <Td align="right" className="font-semibold text-muted">
                    {totals.latest?.turn ?? t("unavailable")}
                  </Td>
                </tr>
              </tfoot>
            )}
          </table>
        </TableScroll>
        <p className="pt-2 text-body-sm text-muted">
          {consolidated?.eliminationApplied
            ? t("consolidatedEliminationNote", {
                eliminated: format(consolidated.eliminatedInternalTradeAnchor * factor),
                external: format(consolidated.externalRevenueAnchor * factor),
              })
            : t("comparisonCombinedNote")}
        </p>
      </DenseSection>

      {/* Comparison Trend Chart via native DenseSection + Segmented toggles */}
      <DenseSection
        title={chartName}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              options={(["revenue", "income", "cash"] as const).map((k) => ({
                value: k,
                label: t("chartMetrics." + k),
              }))}
              value={metric}
              onChange={setMetric}
              ariaLabel={t("chartMetric")}
            />
            <Segmented
              options={([12, 24, 48] as const).map((n) => ({
                value: n,
                label: t("turnRange", { count: n }),
              }))}
              value={range}
              onChange={setRange}
              ariaLabel={t("trendRange")}
            />
          </div>
        }
      >
        <div className="space-y-3 pt-2">
          {history.consecutive.length >= 2 ? (
            <DenseLineChart
              turns={history.consecutive.map((p) => p.turn)}
              series={selected.map((m, i) => ({
                label: m.name,
                values: history.consecutive.map((p) => p.values[i]),
                tone: tone(m.id),
                dashed: data.members.findIndex((c) => c.id === m.id) >= tones.length,
              }))}
              formatTick={format}
              ariaLabel={chartName}
              tooltip={(i) => (
                <div className="space-y-1">
                  <p>{t("observationTurn", { turn: history.consecutive[i].turn })}</p>
                  {selected.map((m, j) => (
                    <p key={m.id}>
                      {m.name}: {format(history.consecutive[i].values[j])}
                    </p>
                  ))}
                </div>
              )}
            />
          ) : (
            <p className="flex min-h-40 items-center justify-center text-body-sm text-muted">
              {selected.length ? t("comparisonHistoryUnavailable") : t("noComparisonMembers")}
            </p>
          )}
          <p className="text-body-sm text-muted">
            {t("comparisonHistoryNote", { count: history.all.length, range })}
          </p>
          <details>
            <summary className="cursor-pointer text-body-sm text-info">
              {t("viewComparisonData")}
            </summary>
            <div className="mt-2">
              <TableScroll>
                <table className="w-full border-collapse text-body-sm">
                  <caption className="sr-only">{t("comparisonHistoryTable")}</caption>
                  <thead>
                    <tr>
                      <Th>{t("turnLabel")}</Th>
                      {selected.map((m) => (
                        <Th key={m.id} align="right">
                          {m.name}
                        </Th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {history.all.map((p) => (
                      <tr key={p.turn}>
                        <Td>{p.turn}</Td>
                        {p.values.map((v, i) => (
                          <Td key={selected[i].id} align="right">
                            {format(v)}
                          </Td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </div>
          </details>
        </div>
      </DenseSection>
    </div>
  );
}
