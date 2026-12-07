"use client";
import { useState, type CSSProperties } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporationsClient";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { CorporationLogo } from "../CorporationLogo";
import { DenseLineChart } from "../dense/DenseLineChart";
import { DenseSection, KVList, KVRow, Td, Th, signTone } from "../dense/DenseKit";
import { FiguresGrid, type FigureCell } from "../ledger/FiguresGrid";
import { NoticeStrip } from "../ledger/NoticeStrip";
import { groupOverviewHistory } from "@/lib/corporations/groups/rules/overview";
import type { GroupBalanceSheet } from "@/lib/corporations/groups/groupBalanceSheet";
import type { GroupManagementView } from "./useGroupManagement";
import type { RestructureModalState } from "./GroupRestructureModals";
import styles from "./GroupPage.module.css";

const colors = ["var(--gold)", "var(--info)", "var(--secondary)", "var(--success)"];
const BTN_SM =
  "inline-flex h-7 items-center justify-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm font-medium text-foreground hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-45";
const BTN_SM_PRIMARY =
  "inline-flex h-7 items-center justify-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-45";

export function GroupOverviewDashboard({
  data,
  sheet,
  busy = false,
  onOpenModal,
  onFormalize,
}: {
  data: GroupManagementView;
  sheet: GroupBalanceSheet | null;
  busy?: boolean;
  onOpenModal?: (modal: RestructureModalState) => void;
  onFormalize?: (targetCorpId: string) => void;
}) {
  const t = useTranslations("corporations.group");
  const { formatAmount } = useCurrency();
  const [lookback, setLookback] = useState<12 | 24 | 48>(24);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const overview = groupOverviewHistory(
    data.members.map((m) => m.history),
    data.currentTurn,
    lookback
  );

  // Do not combine a stale balance sheet with a mismatched member set.
  const structure =
    sheet &&
    sheet.members.length === data.members.length &&
    data.members.every((m) => sheet.members.some((s) => s.corporationId === m.id))
      ? sheet
      : null;

  const current = overview.latest;
  const contributions = overview.contributions;
  const unknown = t("unavailable");

  const memberCashAvailable = data.members.every(
    (m) => typeof m.liquidCapitalAnchor === "number" && Number.isFinite(m.liquidCapitalAnchor)
  );
  const liveCashTotal = memberCashAvailable
    ? data.members.reduce((sum, m) => sum + (m.liquidCapitalAnchor ?? 0), 0)
    : null;
  const totalCash = structure ? structure.totalLiquidCapitalAnchor : liveCashTotal;

  const hasMemberSectors = data.members.some((m) => Array.isArray(m.sectors));
  const liveSectorCount = hasMemberSectors
    ? data.members.reduce((sum, m) => sum + (m.sectors?.length ?? 0), 0)
    : null;
  const liveRegionCount = hasMemberSectors
    ? new Set(data.members.flatMap((m) => (m.sectors ?? []).map((s) => s.stateId))).size
    : null;

  const sectorCount = structure ? structure.totalSectorCount : liveSectorCount;
  const regionCount =
    structure && Number.isFinite(structure.totalRegionCount)
      ? structure.totalRegionCount
      : liveRegionCount;

  const figureCells: FigureCell[] = [
    {
      key: "revenue",
      label: t("overviewRevenue"),
      value: current ? formatAmount(current.revenue) : unknown,
      sub: t("perTurnRevenue"),
    },
    {
      key: "income",
      label: t("overviewIncome"),
      value: (
        <span className={current ? signTone(current.income) : ""}>
          {current ? formatAmount(current.income) : unknown}
        </span>
      ),
      sub:
        overview.margin == null
          ? t("marginUnavailable")
          : t("combinedMargin", { percent: Number(overview.margin.toFixed(1)) }),
    },
    {
      key: "cash",
      label: t("overviewCash"),
      value: totalCash != null ? formatAmount(totalCash) : unknown,
      sub: t("separateCash"),
    },
    {
      key: "footprint",
      label: t("footprint"),
      value: sectorCount != null ? t("sectorCount", { count: sectorCount }) : unknown,
      sub: regionCount != null ? t("regionCount", { count: regionCount }) : unknown,
    },
  ];

  const transitions = data.pendingTransitions ?? [];
  const inTransitSectorIds = new Set(
    transitions.flatMap((tr) => (tr.kind === "transfer" ? tr.sectorIds : []))
  );

  return (
    <div className="space-y-6">
      {/* Active Mergers & Sector Transfers as native NoticeStrips */}
      {transitions.length > 0 && (
        <div className="space-y-2">
          {transitions.map((tr) => {
            const left = Math.max(0, tr.endsTurn - data.currentTurn);
            const pct = Math.min(
              100,
              Math.round(((tr.totalTurns - left) / Math.max(1, tr.totalTurns)) * 100)
            );
            const tag = tr.kind === "merge" ? "MERGING" : "HANDOFF";
            return (
              <NoticeStrip key={tr.id} tone="warning" tag={tag}>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {tr.kind === "merge" ? (
                        <>
                          <strong>{tr.fromName}</strong> into <strong>{tr.toName}</strong>
                          {tr.design?.name && tr.design.name !== tr.toName
                            ? ` -> ${tr.design.name}`
                            : ""}
                          {tr.dealMode === "stock" ? " (Stock-for-Stock)" : ""}
                          {tr.twoBanks ? " · Bank consolidation" : ""}
                        </>
                      ) : (
                        <>
                          Moving <strong>{tr.sectorIds.length} sector(s)</strong>: {tr.fromName}{" "}
                          -&gt; {tr.toName}
                        </>
                      )}
                    </span>
                    <span className="font-mono font-semibold tabular-nums">{left}t left</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-body-sm tabular-nums text-muted">
                    <span className="text-warning">{tr.marginPenaltyPts} pts margin</span>
                    {tr.advisoryPerTurnAnchor > 0 && (
                      <span>
                        {formatAmount(Math.round(tr.advisoryPerTurnAnchor))}/t financial services
                      </span>
                    )}
                    <span className="inline-block h-1.5 w-28 overflow-hidden rounded-full bg-card">
                      <span className="block h-full bg-primary" style={{ width: `${pct}%` }} />
                    </span>
                  </div>
                </div>
              </NoticeStrip>
            );
          })}
        </div>
      )}

      {/* Native FiguresGrid KPI strip */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
          <p>
            {current ? t("completedTurn", { turn: current.turn }) : t("completeHistoryUnavailable")}
          </p>
          <a className={BTN_SM} href="#financials">
            {t("compareCorporations")} <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </div>
        <FiguresGrid cells={figureCells} columns={{ base: 2, md: 4, lg: 4 }} />
      </div>

      {/* Group Companies Financial-Terminal Roster */}
      <DenseSection
        title={t("distinctBusinesses")}
        meta={t("separateBusinesses")}
        actions={
          onOpenModal && data.members.length >= 2 ? (
            <>
              <button
                type="button"
                className={BTN_SM_PRIMARY}
                onClick={() => onOpenModal({ kind: "merge" })}
              >
                Merge
              </button>
              <button
                type="button"
                className={BTN_SM}
                onClick={() => onOpenModal({ kind: "transfer", fromId: data.rootId })}
              >
                Move sectors
              </button>
            </>
          ) : undefined
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-body-sm">
            <thead>
              <tr>
                <Th>Company</Th>
                <Th>Focus</Th>
                <Th align="right">Control</Th>
                <Th align="right">{t("turnRevenue")}</Th>
                <Th align="right">{t("turnIncome")}</Th>
                <Th align="right">{t("footprint")}</Th>
                <Th align="right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => {
                const member = structure?.members.find((s) => s.corporationId === m.id);
                const snapshot = current
                  ? m.history?.find((h) => h.turn === current.turn)
                  : m.history?.[0];
                const parent =
                  m.parentControl &&
                  data.members.find((c) => c.id === m.parentControl!.corporationId);
                const sectors = m.sectors ?? [];
                const memberSectorCount =
                  member?.sectorCount ?? (m.sectors ? sectors.length : null);
                const memberRegionCount =
                  member && Number.isFinite(member.regionCount)
                    ? member.regionCount
                    : m.sectors
                      ? new Set(sectors.map((s) => s.stateId)).size
                      : null;
                const unformalized = !m.isRoot && m.isFormalized === false;
                const isExpanded = expandedId === m.id;
                const primaryLabel = m.primaryType
                  ? (OPERATING_SECTOR_TYPE_LABELS[m.primaryType] ?? m.primaryType)
                  : unknown;
                const secondaryLabel = m.secondaryType
                  ? (OPERATING_SECTOR_TYPE_LABELS[m.secondaryType] ?? m.secondaryType)
                  : null;
                const penalties: string[] = [];
                if ((m.restructuringMarginPenaltyPts ?? 0) < 0) {
                  penalties.push(`${m.restructuringMarginPenaltyPts} pts restructuring`);
                }
                if ((m.focusPenaltyLeft ?? 0) > 0) {
                  penalties.push(`-10 pts focus (${m.focusPenaltyLeft}t)`);
                }

                return (
                  <tr
                    key={m.id}
                    className="border-b border-card-border/60 transition-colors hover:bg-card-elevated/40"
                  >
                    <Td wrap>
                      <div className="flex items-start gap-2.5">
                        <CorporationLogo logoUrl={m.logoUrl} name={m.name} size="h-7 w-7" />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={"/corporation/" + m.pathId}
                              className="font-semibold text-foreground hover:underline"
                            >
                              {m.name}
                            </Link>
                            {m.isRoot ? (
                              <span className="rounded-[3px] border border-primary px-1.5 py-0.5 font-mono text-body-sm text-foreground">
                                {t("parentLabel")}
                              </span>
                            ) : m.tickerSymbol ? (
                              <span className="rounded-[3px] border border-card-border px-1.5 py-0.5 font-mono text-body-sm text-muted">
                                {m.tickerSymbol}
                              </span>
                            ) : null}
                            {unformalized && (
                              <span className="rounded-[3px] border border-warning/50 px-1.5 py-0.5 text-body-sm font-medium text-warning">
                                Unformalized
                              </span>
                            )}
                            {m.bankCharter && (
                              <span className="rounded-[3px] border border-success/50 px-1.5 py-0.5 font-mono text-body-sm text-success">
                                {m.bankCharter.currency} Bank
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-body-sm text-muted">
                            <span>{t(m.operator === "npp" ? "npp" : "player")}</span>
                            {!m.isRoot && parent && (
                              <span>
                                {t("parentVotingControl", {
                                  parent: parent.name,
                                  percent: m.parentControl!.votingPercent,
                                })}
                              </span>
                            )}
                            {m.isRoot && <span>{t("parentCorporation")}</span>}
                            {penalties.length > 0 && (
                              <span className="font-mono text-warning">
                                {penalties.join(" · ")}
                              </span>
                            )}
                          </div>
                          {isExpanded && sectors.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {sectors.map((s) => {
                                const moving = inTransitSectorIds.has(s.id);
                                const off =
                                  m.primaryType &&
                                  s.sectorType !== m.primaryType &&
                                  s.sectorType !== m.secondaryType;
                                return (
                                  <span
                                    key={s.id}
                                    className={`rounded-[3px] border px-1.5 py-0.5 font-mono text-body-sm ${
                                      moving
                                        ? "border-primary text-primary"
                                        : off
                                          ? "border-warning/50 text-warning"
                                          : "border-card-border text-muted"
                                    }`}
                                  >
                                    {s.name}
                                    {moving ? " (moving)" : ""}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </Td>
                    <Td>
                      {primaryLabel}
                      {secondaryLabel ? ` / ${secondaryLabel}` : ""}
                    </Td>
                    <Td align="right">
                      <span
                        className={
                          !m.isRoot && (m.parentControl?.votingPercent ?? 100) < 99.99
                            ? "font-semibold text-warning"
                            : "text-muted"
                        }
                      >
                        {m.isRoot
                          ? "100.0%"
                          : `${(m.parentControl?.votingPercent ?? 100).toFixed(1)}%`}
                      </span>
                    </Td>
                    <Td align="right">
                      {snapshot
                        ? formatAmount(snapshot.revenue)
                        : m.history === null
                          ? t("privateFinancial")
                          : unknown}
                    </Td>
                    <Td align="right">
                      <span className={snapshot ? signTone(snapshot.income) : ""}>
                        {snapshot
                          ? formatAmount(snapshot.income)
                          : m.history === null
                            ? t("privateFinancial")
                            : unknown}
                      </span>
                    </Td>
                    <Td align="right" numeric={false}>
                      {memberSectorCount != null && memberRegionCount != null ? (
                        sectors.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : m.id)}
                            className="font-mono text-body-sm text-foreground underline decoration-dotted underline-offset-4 hover:text-info"
                          >
                            {t("memberFootprint", {
                              sectors: memberSectorCount,
                              regions: memberRegionCount,
                            })}
                          </button>
                        ) : (
                          <span>
                            {t("memberFootprint", {
                              sectors: memberSectorCount,
                              regions: memberRegionCount,
                            })}
                          </span>
                        )
                      ) : (
                        unknown
                      )}
                    </Td>
                    <Td align="right" numeric={false}>
                      <div className="inline-flex flex-wrap items-center justify-end gap-1">
                        {unformalized && onFormalize && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onFormalize(m.id)}
                            className={BTN_SM_PRIMARY}
                          >
                            Formalize
                          </button>
                        )}
                        {onOpenModal && (
                          <>
                            <button
                              type="button"
                              className={BTN_SM}
                              onClick={() =>
                                onOpenModal({
                                  kind: "transfer",
                                  fromId: m.id,
                                  toId: m.isRoot ? undefined : data.rootId,
                                })
                              }
                            >
                              {m.isRoot ? "Give" : "Move"}
                            </button>
                            <button
                              type="button"
                              className={BTN_SM}
                              onClick={() => onOpenModal({ kind: "focus", targetId: m.id })}
                            >
                              Focus
                            </button>
                            {!m.isRoot && (
                              <button
                                type="button"
                                className={BTN_SM}
                                onClick={() => onOpenModal({ kind: "merge", fromId: m.id })}
                              >
                                Merge
                              </button>
                            )}
                          </>
                        )}
                        <Link
                          className="inline-flex h-7 items-center gap-0.5 px-1.5 text-body-sm font-medium text-info hover:underline"
                          href={"/corporation/" + m.pathId}
                        >
                          {t("viewCorporation")}
                          <ArrowUpRight size={12} aria-hidden="true" />
                        </Link>
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </DenseSection>

      {/* Revenue Trend & Contribution in native rule-separated DenseSections */}
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
        <DenseSection
          title={t("revenueTrend")}
          meta={t("overviewBasis")}
          actions={
            <div className={PILL_TRACK} role="group" aria-label={t("trendRange")}>
              {([12, 24, 48] as const).map((turns) => (
                <button
                  key={turns}
                  type="button"
                  aria-pressed={lookback === turns}
                  onClick={() => setLookback(turns)}
                  className={`px-2.5 py-1 text-body-sm focus-visible:outline-2 focus-visible:outline-info ${pillClass(lookback === turns)}`}
                >
                  {t("turnRange", { count: turns })}
                </button>
              ))}
            </div>
          }
        >
          <div className="space-y-3 pt-2">
            {overview.consecutive.length >= 2 ? (
              <DenseLineChart
                turns={overview.consecutive.map((p) => p.turn)}
                series={[
                  {
                    label: t("combinedRevenue"),
                    values: overview.consecutive.map((p) => p.revenue),
                    tone: "text-gold",
                  },
                ]}
                formatTick={formatAmount}
                ariaLabel={t("revenueTrend")}
                tooltip={(i) => (
                  <span>
                    {t("observationTurn", { turn: overview.consecutive[i].turn })}:{" "}
                    {formatAmount(overview.consecutive[i].revenue)}
                  </span>
                )}
              />
            ) : (
              <p className="flex min-h-40 items-center justify-center text-body-sm text-muted">
                {t("trendUnavailable")}
              </p>
            )}
            <p className="text-body-sm text-muted">
              {t("trendCoverage", { count: overview.points.length, range: lookback })}
            </p>
            <details>
              <summary className="cursor-pointer text-body-sm text-info">
                {t("viewTrendData")}
              </summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full border-collapse text-body-sm">
                  <caption className="sr-only">{t("revenueTrend")}</caption>
                  <thead>
                    <tr>
                      <Th>{t("turnLabel")}</Th>
                      <Th align="right">{t("turnRevenue")}</Th>
                      <Th align="right">{t("turnIncome")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.points.map((p) => (
                      <tr key={p.turn}>
                        <Td>{p.turn}</Td>
                        <Td align="right">{formatAmount(p.revenue)}</Td>
                        <Td align="right">{formatAmount(p.income)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        </DenseSection>

        <DenseSection title={t("revenueContribution")}>
          <div className="space-y-3 pt-2">
            {contributions ? (
              data.members.map((m, i) => (
                <div key={m.id} className="space-y-1.5">
                  <div className="flex justify-between gap-2 text-body-sm">
                    <span className="min-w-0 break-words text-foreground">{m.name}</span>
                    <span className="shrink-0 font-mono tabular-nums text-muted">
                      {t("percentage", { percent: Number(contributions![i].toFixed(1)) })}
                    </span>
                  </div>
                  <meter
                    className={styles.contribution}
                    style={{ "--member-color": colors[i % colors.length] } as CSSProperties}
                    min={0}
                    max={100}
                    value={contributions[i]}
                    aria-label={m.name}
                  />
                </div>
              ))
            ) : (
              <p className="text-body-sm text-muted">{t("contributionUnavailable")}</p>
            )}
            <p className="text-body-sm text-muted">{t("combinedOverviewNote")}</p>
            {(data.activeAdvisoryPerTurnAnchor ?? 0) > 0 && (
              <div className="border-t border-card-border pt-2">
                <KVList>
                  <KVRow
                    label="Active advisory spend"
                    value={`${formatAmount(data.activeAdvisoryPerTurnAnchor)}/t`}
                    hint="80% -> financial services"
                  />
                </KVList>
              </div>
            )}
          </div>
        </DenseSection>
      </div>
    </div>
  );
}
