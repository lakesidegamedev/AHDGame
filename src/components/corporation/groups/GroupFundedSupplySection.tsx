"use client";
import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import { formatCount } from "@/lib/ui/numbers";
import { DenseSection, TableScroll, Td, Th } from "../dense/DenseKit";
import { FiguresGrid, type FigureCell } from "../ledger/FiguresGrid";
import { NoticeStrip } from "../ledger/NoticeStrip";
import type { GroupManagementView } from "./useGroupManagement";

const SELECT_CLS =
  "h-7 max-w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground";

export function GroupFundedSupplySection({ data }: { data: GroupManagementView }) {
  const t = useTranslations("corporations.group");
  const { formatAmount } = useCurrency();
  const [memberFilter, setMemberFilter] = useState("");
  const [commodityFilter, setCommodityFilter] = useState("");

  const summary = data.fundedSupplySummary;
  const memberNames = useMemo(
    () => new Map(data.members.map((m) => [m.id, m.name])),
    [data.members]
  );

  if (!summary) {
    return (
      <NoticeStrip tone="info" tag="SUPPLY">
        <span className="text-muted">{t("fundedSupply.pending")}</span>
      </NoticeStrip>
    );
  }

  const commodities = [
    ...new Map(summary.flows.map((f) => [f.commodity, f.commodityLabel ?? f.commodity])).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1]));

  const filteredFlows = summary.flows.filter(
    (f) =>
      (!memberFilter || f.supplierId === memberFilter || f.buyerId === memberFilter) &&
      (!commodityFilter || f.commodity === commodityFilter)
  );

  const totals = summary.totals;
  const totalPriorityRebate = totals?.groupPriorityRebateAnchor ?? 0;
  const totalPriorityNet =
    totals?.groupPriorityNetValueAnchor ??
    Math.max(0, (totals?.groupPriorityValueAnchor ?? 0) - totalPriorityRebate);
  const showRebateCols =
    (summary.discountRate ?? 0) > 0 ||
    totalPriorityRebate > 0 ||
    summary.flows.some((f) => (f.rebateAnchor ?? 0) > 0);
  const prioritySub =
    totals && totalPriorityRebate > 0
      ? totalPriorityNet <= 0.005
        ? t("fundedSupply.priorityFreeSub", { rebate: formatAmount(totalPriorityRebate) })
        : t("fundedSupply.priorityNetSub", {
            net: formatAmount(totalPriorityNet),
            rebate: formatAmount(totalPriorityRebate),
          })
      : formatAmount(totals?.groupPriorityValueAnchor ?? 0);

  const cells: FigureCell[] = totals
    ? [
        {
          key: "own",
          label: t("fundedSupply.ownTransfer"),
          value: formatCount(totals.ownTransferUnits),
          sub: t("perTurn"),
        },
        {
          key: "groupPriority",
          label: t("fundedSupply.groupPriority"),
          value: formatCount(totals.groupPriorityUnits),
          sub: prioritySub,
        },
        {
          key: "groupOpen",
          label: t("fundedSupply.groupOpenMarket"),
          value: formatCount(totals.groupOpenMarketUnits),
          sub: t("perTurn"),
        },
        {
          key: "external",
          label: t("fundedSupply.externalMarket"),
          value: formatCount(totals.externalMarketUnits),
          sub: t("perTurn"),
        },
        {
          key: "total",
          label: t("fundedSupply.totalInput"),
          value: formatCount(totals.totalInputUnits),
          sub: t("fundedSupply.turnLabel", { turn: summary.turn }),
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      {cells.length > 0 && (
        <section aria-label={t("fundedSupply.title")} className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
              {t("fundedSupply.title")}
            </p>
            <span className="font-mono text-body-sm text-muted">
              {t("fundedSupply.turnLabel", { turn: summary.turn })}
            </span>
          </div>
          <FiguresGrid cells={cells} columns={{ base: 2, md: 3, lg: 5 }} />
        </section>
      )}

      {data.canManage && (
        <DenseSection
          title={t("fundedSupply.flowsTitle")}
          actions={
            summary.flows.length > 0 ? (
              <>
                <select
                  aria-label={t("fundedSupply.filterMember")}
                  className={SELECT_CLS}
                  value={memberFilter}
                  onChange={(e) => setMemberFilter(e.target.value)}
                >
                  <option value="">{t("fundedSupply.allMembers")}</option>
                  {data.members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t("fundedSupply.filterCommodity")}
                  className={SELECT_CLS}
                  value={commodityFilter}
                  onChange={(e) => setCommodityFilter(e.target.value)}
                >
                  <option value="">{t("fundedSupply.allCommodities")}</option>
                  {commodities.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </>
            ) : undefined
          }
        >
          {filteredFlows.length === 0 ? (
            <p className="py-3 text-body-sm text-muted">{t("fundedSupply.noFlows")}</p>
          ) : (
            <TableScroll>
              <table className="w-full border-collapse text-body-sm">
                <thead>
                  <tr>
                    <Th>{t("fundedSupply.supplierCol")}</Th>
                    <Th>{t("fundedSupply.buyerCol")}</Th>
                    <Th>{t("fundedSupply.commodityCol")}</Th>
                    <Th>{t("fundedSupply.channelCol")}</Th>
                    <Th align="right">{t("fundedSupply.unitsCol")}</Th>
                    <Th align="right">{t("fundedSupply.valueCol")}</Th>
                    {showRebateCols && <Th align="right">{t("fundedSupply.rebateCol")}</Th>}
                    {showRebateCols && <Th align="right">{t("fundedSupply.netCol")}</Th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredFlows.map((flow) => {
                    const rebate = flow.rebateAnchor ?? 0;
                    const netVal = flow.netValueAnchor ?? Math.max(0, flow.valueAnchor - rebate);
                    const isFree = rebate > 0 && netVal <= 0.005;
                    return (
                      <tr
                        key={`${flow.supplierId}|${flow.buyerId}|${flow.commodity}|${flow.channel}`}
                        className="border-b border-card-border/60 transition-colors hover:bg-card-elevated/40"
                      >
                        <Td className="font-medium text-foreground">
                          {memberNames.get(flow.supplierId) ?? flow.supplierId}
                        </Td>
                        <Td>{memberNames.get(flow.buyerId) ?? flow.buyerId}</Td>
                        <Td>{flow.commodityLabel ?? flow.commodity}</Td>
                        <Td>
                          <span
                            className={
                              flow.channel === "group_priority"
                                ? "font-medium text-gold"
                                : "text-muted"
                            }
                          >
                            {t(
                              flow.channel === "group_priority"
                                ? "fundedSupply.channelPriority"
                                : "fundedSupply.channelOpenMarket"
                            )}
                          </span>
                        </Td>
                        <Td align="right" numeric>
                          {formatCount(flow.units)} {flow.unit ?? ""}
                        </Td>
                        <Td align="right" numeric>
                          {formatAmount(flow.valueAnchor)}
                        </Td>
                        {showRebateCols && (
                          <Td
                            align="right"
                            numeric
                            className={rebate > 0 ? "text-success" : "text-muted"}
                          >
                            {rebate > 0 ? `-${formatAmount(rebate)}` : formatAmount(0)}
                          </Td>
                        )}
                        {showRebateCols && (
                          <Td
                            align="right"
                            numeric
                            className={isFree ? "font-semibold text-success" : "text-foreground"}
                          >
                            {isFree ? t("fundedSupply.freeBadge") : formatAmount(netVal)}
                          </Td>
                        )}
                      </tr>
                    );
                  })}
                  <tr className="border-t-2 border-card-border font-semibold text-foreground">
                    <Td colSpan={4}>{t("fundedSupply.flowsTotal")}</Td>
                    <Td align="right" numeric>
                      {formatCount(filteredFlows.reduce((sum, f) => sum + f.units, 0))}
                    </Td>
                    <Td align="right" numeric>
                      {formatAmount(filteredFlows.reduce((sum, f) => sum + f.valueAnchor, 0))}
                    </Td>
                    {showRebateCols && (
                      <Td align="right" numeric className="text-success">
                        -
                        {formatAmount(
                          filteredFlows.reduce((sum, f) => sum + (f.rebateAnchor ?? 0), 0)
                        )}
                      </Td>
                    )}
                    {showRebateCols && (
                      <Td align="right" numeric>
                        {formatAmount(
                          filteredFlows.reduce(
                            (sum, f) =>
                              sum +
                              (f.netValueAnchor ??
                                Math.max(0, f.valueAnchor - (f.rebateAnchor ?? 0))),
                            0
                          )
                        )}
                      </Td>
                    )}
                  </tr>
                </tbody>
              </table>
            </TableScroll>
          )}
        </DenseSection>
      )}

      {summary.byMember.length > 0 && (
        <DenseSection title={t("fundedSupply.memberTableTitle")}>
          <TableScroll>
            <table className="w-full border-collapse text-body-sm">
              <thead>
                <tr>
                  <Th>{t("fundedSupply.memberCol")}</Th>
                  <Th align="right">{t("fundedSupply.ownTransfer")}</Th>
                  <Th align="right">{t("fundedSupply.groupPriority")}</Th>
                  <Th align="right">{t("fundedSupply.groupOpenMarket")}</Th>
                  <Th align="right">{t("fundedSupply.externalMarket")}</Th>
                  <Th align="right">{t("fundedSupply.totalInput")}</Th>
                  <Th align="right">{t("fundedSupply.suppliedCol")}</Th>
                </tr>
              </thead>
              <tbody>
                {summary.byMember.map((row) => (
                  <tr
                    key={row.memberId}
                    className="border-b border-card-border/60 transition-colors hover:bg-card-elevated/40"
                  >
                    <Td className="font-medium text-foreground">
                      {memberNames.get(row.memberId) ?? row.memberId}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(row.ownTransferUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(row.groupPriorityUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(row.groupOpenMarketUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(row.externalMarketUnits)}
                    </Td>
                    <Td align="right" numeric className="font-semibold text-foreground">
                      {formatCount(row.totalInputUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(row.groupSuppliedUnits)}
                    </Td>
                  </tr>
                ))}
                {totals && (
                  <tr className="border-t-2 border-card-border font-semibold text-foreground">
                    <Td>{t("groupTotal")}</Td>
                    <Td align="right" numeric>
                      {formatCount(totals.ownTransferUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(totals.groupPriorityUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(totals.groupOpenMarketUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(totals.externalMarketUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(totals.totalInputUnits)}
                    </Td>
                    <Td align="right" numeric>
                      {formatCount(
                        summary.byMember.reduce((sum, row) => sum + row.groupSuppliedUnits, 0)
                      )}
                    </Td>
                  </tr>
                )}
              </tbody>
            </table>
          </TableScroll>
        </DenseSection>
      )}

      {data.canManage && summary.blockedLanes.length > 0 && (
        <details className="rounded-[var(--corp-rad,6px)] border border-card-border bg-background px-3.5 py-2.5">
          <summary className="cursor-pointer text-body-sm font-medium text-muted hover:text-foreground">
            {t("fundedSupply.blockedTitle")} ({formatCount(summary.blockedLanes.length)})
          </summary>
          <ul className="mt-2 space-y-1 border-t border-card-border/60 pt-2 text-body-sm text-muted">
            {summary.blockedLanes.map((lane) => (
              <li key={`${lane.supplierId}|${lane.buyerId}|${lane.commodity}|${lane.reason}`}>
                <strong className="font-medium text-foreground">
                  {memberNames.get(lane.supplierId) ?? lane.supplierId} {"->"}{" "}
                  {memberNames.get(lane.buyerId) ?? lane.buyerId}
                </strong>{" "}
                ({lane.commodityLabel ?? lane.commodity}):{" "}
                {t("fundedSupply.blockedReasons." + lane.reason)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
