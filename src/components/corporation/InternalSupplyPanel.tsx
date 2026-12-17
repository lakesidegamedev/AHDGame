"use client";

import { Fragment, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronRight } from "lucide-react";
import { DenseSection, Segmented, SmallButton, TableScroll, Td, Th } from "./dense/DenseKit";
import { DataBar } from "./dense/InlineViz";
import { FiguresGrid, type FigureCell } from "./ledger/FiguresGrid";
import { NoticeStrip } from "./ledger/NoticeStrip";
import { formatPercent } from "@/lib/ui/numbers";
import {
  DEFAULT_INTERNAL_SUPPLY_POLICY,
  type InternalSupplyPolicy,
} from "@/lib/market/internalSupply/rules";
import { apiErrorText } from "@/lib/errors/catalog";

interface OwnHaulRow {
  commodity: string;
  originStateId: string;
  destStateId: string;
  units: number;
  freightPerUnitAnchor: number;
}

interface OwnSiteRow {
  commodity: string;
  madeUnits: number;
  ownSiteUnits: number;
  soldUnits: number;
  valueAnchor: number;
}

interface PolicyView {
  policy: InternalSupplyPolicy;
  effectivePolicy: InternalSupplyPolicy;
  inherited: boolean;
  parentId: string | null;
  available: boolean;
  groupCoordinationActive?: boolean;
  fundedMarket?: boolean;
  lastTurn: number | null;
  received: Record<string, number>;
  reserved: Record<string, number>;
  discountCostAnchor: number;
  /** Funded worlds: what the company's sites sent each other last turn, per day. */
  ownSites?: {
    turn: number;
    rows: OwnSiteRow[];
  } | null;
  ownHaulTurn?: number | null;
  ownHauls?: OwnHaulRow[];
}

const SELECT_CLS =
  "h-7 min-w-0 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none disabled:opacity-50";

export interface InternalSupplyPanelProps {
  corpId: string;
  /** Render both policy and flows (default), only the compact policy bar, or only the flows table. */
  section?: "all" | "policy" | "flows";
  /** Optional jump from CEO Office policy bar to Operations > Commodities flows. */
  onOpenFlows?: () => void;
  /** Optional jump from Operations > Commodities flows back to CEO Office policy. */
  onOpenPolicy?: () => void;
}

export default function InternalSupplyPanel({
  corpId,
  section = "all",
  onOpenFlows,
  onOpenPolicy,
}: InternalSupplyPanelProps) {
  const t = useTranslations("corporations.internalSupply");
  const [view, setView] = useState<PolicyView | null>(null);
  const [draft, setDraft] = useState(DEFAULT_INTERNAL_SUPPLY_POLICY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const [rulesOpen, setRulesOpen] = useState(false);

  const showPolicy = section === "all" || section === "policy";
  const showFlows = section === "all" || section === "flows";

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/corporations/${corpId}/internal-supply`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(apiErrorText(data, t("loadFailed")));
        if (!controller.signal.aborted) {
          setError("");
          setView(data);
          setDraft(data.inherited ? data.effectivePolicy : data.policy);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setError(error instanceof Error ? error.message : t("loadFailed"));
      });
    return () => controller.abort();
  }, [corpId, reload, t]);

  async function save() {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const response = await fetch(`/api/corporations/${corpId}/internal-supply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, t("saveFailed")));
      setView((previous) =>
        previous ? { ...previous, policy: data.policy, effectivePolicy: data.policy } : previous
      );
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : t("saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const funded = view?.fundedMarket === true;
  const pricing = draft.transferPricing ?? "free";
  const disabled = busy || !view?.available || view.inherited;
  const changed =
    !!view &&
    (draft.priority !== view.policy.priority ||
      ((!funded || pricing === "market") && draft.discount !== view.policy.discount) ||
      (funded && pricing !== (view.policy.transferPricing ?? "free")) ||
      !!draft.ownFirstAcrossStates !== !!view.policy.ownFirstAcrossStates);

  const sectionId = section === "flows" ? "internal-supply-flows" : "ceo-internal-supply";
  const sectionTitle = section === "flows" ? "Internal supply flows" : t("title");
  const sectionMeta =
    section === "flows"
      ? view?.lastTurn != null
        ? `turn ${view.lastTurn}`
        : undefined
      : t("timing");

  return (
    <DenseSection
      id={sectionId}
      title={sectionTitle}
      meta={sectionMeta}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {showPolicy && view && (
            <SmallButton aria-expanded={rulesOpen} onClick={() => setRulesOpen((open) => !open)}>
              {rulesOpen ? "Hide rules" : "Rules"}
            </SmallButton>
          )}
          {section === "policy" && onOpenFlows && (
            <SmallButton onClick={onOpenFlows}>View flows &rarr;</SmallButton>
          )}
          {section === "flows" && onOpenPolicy && (
            <SmallButton onClick={onOpenPolicy}>Policy &rarr;</SmallButton>
          )}
          {view && (
            <SmallButton disabled={busy} onClick={() => setReload((n) => n + 1)}>
              {t("refresh")}
            </SmallButton>
          )}
        </div>
      }
    >
      {!view && !error && (
        <p className="py-1 text-body-sm text-muted" role="status">
          {t("loading")}
        </p>
      )}
      {view && (
        <div className={showPolicy && showFlows ? "space-y-4 pt-1" : "space-y-3 pt-1"}>
          {showPolicy && !view.available && (
            <NoticeStrip tone="info" tag="POLICY">
              {t(view.groupCoordinationActive ? "groupCoordinationActive" : "unavailable")}
            </NoticeStrip>
          )}
          {showPolicy && view.inherited && (
            <NoticeStrip tone="info" tag="INHERITED">
              {t("inherited")}{" "}
              <Link
                className="underline hover:text-foreground"
                href={`/corporation/${view.parentId}?tab=ceo#ceo-internal-supply`}
              >
                {t("parent")}
              </Link>
            </NoticeStrip>
          )}

          {showPolicy && (
            <>
              {/* Compact single-row policy controls */}
              <div className="flex flex-wrap items-end gap-3 py-1">
                <label className="grid gap-1 text-body-sm text-muted">
                  <span>{t("priority")}</span>
                  <select
                    className={SELECT_CLS}
                    aria-label={t("priority")}
                    disabled={disabled}
                    value={draft.priority}
                    onChange={(e) => {
                      setDraft({
                        ...draft,
                        priority: e.target.value as InternalSupplyPolicy["priority"],
                      });
                      setSaved(false);
                    }}
                  >
                    {funded ? (
                      <>
                        <option value="own">{t("fundedOwn")}</option>
                        <option value="market">{t("fundedMarket")}</option>
                      </>
                    ) : (
                      <>
                        <option value="market">{t("market")}</option>
                        <option value="own">{t("own")}</option>
                      </>
                    )}
                    {funded ? (
                      draft.priority === "group" && (
                        <option value="group" disabled>
                          {t("fundedSavedGroup")}
                        </option>
                      )
                    ) : (
                      <option value="group">{t("group")}</option>
                    )}
                  </select>
                </label>
                {funded && <p className="text-body-sm text-muted">{t("fundedGroupLimit")}</p>}
                {funded && (
                  <label className="grid gap-1 text-body-sm text-muted">
                    <span>{t("transferPricing")}</span>
                    <select
                      className={SELECT_CLS}
                      aria-label={t("transferPricing")}
                      disabled={disabled}
                      value={pricing}
                      onChange={(e) => {
                        setDraft({
                          ...draft,
                          transferPricing: e.target
                            .value as InternalSupplyPolicy["transferPricing"],
                        });
                        setSaved(false);
                      }}
                    >
                      <option value="free">{t("transferFree")}</option>
                      <option value="cost">{t("transferCost")}</option>
                      <option value="market">{t("transferMarket")}</option>
                    </select>
                  </label>
                )}
                {(!funded || pricing === "market") && (
                  <label className="grid gap-1 text-body-sm text-muted">
                    <span>{t("discount")}</span>
                    <select
                      className={SELECT_CLS}
                      aria-label={t("discount")}
                      disabled={disabled || (!funded && draft.priority === "market")}
                      value={draft.discount}
                      onChange={(e) => {
                        setDraft({ ...draft, discount: Number(e.target.value) });
                        setSaved(false);
                      }}
                    >
                      {[...new Set([0, 0.05, 0.1, 0.15, 0.2, draft.discount])]
                        .sort((a, b) => a - b)
                        .map((value) => (
                          <option key={value} value={value}>
                            {t("discountValue", { percent: value * 100 })}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <SmallButton tone="primary" disabled={disabled || !changed} onClick={save}>
                  {busy ? t("saving") : t("save")}
                </SmallButton>
                {saved && (
                  <span className="self-center text-body-sm text-success" role="status">
                    {t("saved")}
                  </span>
                )}
              </div>

              {!funded && (
                <label className="flex items-center gap-2 text-body-sm text-foreground">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 accent-primary"
                    disabled={disabled || draft.priority === "market"}
                    checked={draft.ownFirstAcrossStates === true}
                    onChange={(e) => {
                      setDraft({ ...draft, ownFirstAcrossStates: e.target.checked });
                      setSaved(false);
                    }}
                  />
                  {t("ownFirstAcrossStates")}
                </label>
              )}

              {rulesOpen && (
                <div className="space-y-1.5 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card-elevated/40 px-3 py-2 text-body-sm text-muted">
                  {funded && <p>{t(pricing === "free" ? "freeTransfer" : "pricedTransfer")}</p>}
                  <p>{t(funded ? "fundedPriorityNote" : "ownFirstFreightWarning")}</p>
                  <p>{t(funded ? "fundedScope" : "scope")}</p>
                  {!funded && <p>{t("priceNote")}</p>}
                  <p>{t(funded ? "fundedConstraints" : "constraints")}</p>
                </div>
              )}
            </>
          )}

          {/* Funded commodity flow table + integrated cross-state hauls */}
          {showFlows &&
            (funded ? (
              <FundedCommodityFlows
                lastTurn={view.lastTurn}
                ownSites={view.ownSites ?? null}
                ownHauls={view.ownHauls ?? []}
                ownHaulTurn={view.ownHaulTurn ?? null}
                separated={showPolicy}
              />
            ) : (
              <div
                className={showPolicy ? "space-y-4 border-t border-card-border pt-3" : "space-y-4"}
              >
                {view.ownHauls && view.ownHauls.length > 0 && (
                  <CrossStateHaulsTable turn={view.ownHaulTurn ?? 0} hauls={view.ownHauls} />
                )}
                <div>
                  <p className="mb-2 text-body-sm font-semibold text-foreground">
                    {view.lastTurn ? t("lastTurn", { turn: view.lastTurn }) : t("waiting")}
                  </p>
                  {view.lastTurn && (
                    <>
                      {Object.keys(view.received).length || Object.keys(view.reserved).length ? (
                        <TableScroll>
                          <table className="w-full border-collapse text-body-sm">
                            <caption className="sr-only">{t("deliveries")}</caption>
                            <thead>
                              <tr>
                                <Th>{t("commodity")}</Th>
                                <Th align="right">{t("received")}</Th>
                                <Th align="right">{t("reserved")}</Th>
                              </tr>
                            </thead>
                            <tbody>
                              {[
                                ...new Set([
                                  ...Object.keys(view.received),
                                  ...Object.keys(view.reserved),
                                ]),
                              ]
                                .sort()
                                .map((key) => (
                                  <tr key={key} className="border-b border-card-border/50">
                                    <Td align="left" numeric={false}>
                                      <Link
                                        href={`/commodity/${key}`}
                                        className="capitalize text-foreground hover:underline"
                                      >
                                        {key.replaceAll("_", " ")}
                                      </Link>
                                    </Td>
                                    <Td align="right">{units(view.received[key] ?? 0)}</Td>
                                    <Td align="right">{units(view.reserved[key] ?? 0)}</Td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </TableScroll>
                      ) : (
                        <p className="text-body-sm text-muted">{t("noDeliveries")}</p>
                      )}
                      <p className="mt-2 text-body-sm text-muted">{t("unitsNote")}</p>
                      {view.discountCostAnchor !== 0 && (
                        <p className="mt-1 text-body-sm text-muted">
                          {t(view.discountCostAnchor < 0 ? "netCredit" : "netCharge", {
                            amount: Math.abs(view.discountCostAnchor).toLocaleString(undefined, {
                              maximumFractionDigits: 2,
                            }),
                          })}
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
        </div>
      )}
      {error && (
        <p role="alert" className="py-2 text-body-sm text-error">
          {error}{" "}
          {!view && (
            <button type="button" className="underline" onClick={() => setReload((n) => n + 1)}>
              {t("retry")}
            </button>
          )}
        </p>
      )}
    </DenseSection>
  );
}

const units = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const anchorCost = (n: number) =>
  `₳${n.toLocaleString(undefined, { maximumFractionDigits: n >= 100 ? 0 : 2 })}`;

type FlowFilter = "internal" | "all" | "hauls";

/** Funded worlds: scannable commodity flow table with internal share bars and integrated cross-state hauls. */
function FundedCommodityFlows({
  lastTurn,
  ownSites,
  ownHauls,
  ownHaulTurn,
  separated = true,
}: {
  lastTurn: number | null;
  ownSites: { turn: number; rows: OwnSiteRow[] } | null;
  ownHauls: OwnHaulRow[];
  ownHaulTurn: number | null;
  separated?: boolean;
}) {
  const t = useTranslations("corporations.internalSupply");
  const [filter, setFilter] = useState<FlowFilter>("internal");
  const [expandedCommodity, setExpandedCommodity] = useState<string | null>(null);

  const allRows = ownSites?.rows ?? [];
  const internalRows = allRows.filter((r) => r.ownSiteUnits > 0);
  const haulsByCommodity = new Map<string, OwnHaulRow[]>();
  for (const h of ownHauls) {
    const list = haulsByCommodity.get(h.commodity) ?? [];
    list.push(h);
    haulsByCommodity.set(h.commodity, list);
  }

  // Union ownSites rows with any hauled commodities that had no ownSites row so
  // cross-state hauls never disappear when filtering by "Cross-state" or "All".
  const rowByCommodity = new Map<string, OwnSiteRow>(allRows.map((r) => [r.commodity, r]));
  const combinedRows: OwnSiteRow[] = [...allRows];
  for (const commodity of haulsByCommodity.keys()) {
    if (!rowByCommodity.has(commodity)) {
      combinedRows.push({
        commodity,
        madeUnits: 0,
        ownSiteUnits: 0,
        soldUnits: 0,
        valueAnchor: 0,
      });
    }
  }

  const totalHaulFreight = ownHauls.reduce((s, h) => s + h.units * h.freightPerUnitAnchor, 0);
  const fullInternalCount = internalRows.filter(
    (r) => r.madeUnits > 0 && r.ownSiteUnits / r.madeUnits >= 0.995
  ).length;

  const baseRows =
    filter === "internal"
      ? internalRows
      : filter === "hauls"
        ? combinedRows.filter((r) => haulsByCommodity.has(r.commodity))
        : combinedRows;
  const visibleRows = [...baseRows].sort((a, b) => {
    const shareA = a.madeUnits > 0 ? a.ownSiteUnits / a.madeUnits : 0;
    const shareB = b.madeUnits > 0 ? b.ownSiteUnits / b.madeUnits : 0;
    return shareB - shareA || b.ownSiteUnits - a.ownSiteUnits;
  });

  const kpis: FigureCell[] = [
    {
      key: "internal",
      label: t("flows.usedInternally"),
      value: `${internalRows.length} / ${allRows.length}`,
      sub:
        fullInternalCount > 0
          ? t("flows.fullySelfAbsorbed", { count: fullInternalCount })
          : t("flows.commoditiesLabel"),
    },
    {
      key: "hauls",
      label: t("flows.crossStateHauls"),
      value: String(ownHauls.length),
      sub:
        ownHauls.length > 0
          ? t("flows.crossStateMeta", {
              commodities: haulsByCommodity.size,
              freight: anchorCost(totalHaulFreight),
            })
          : t("flows.allTransfersLocal"),
    },
  ];

  return (
    <div className={separated ? "space-y-4 border-t border-card-border pt-3" : "space-y-4"}>
      {(allRows.length > 0 || ownHauls.length > 0) && (
        <FiguresGrid cells={kpis} columns={{ base: 2, md: 2, lg: 2 }} />
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body-sm font-semibold text-foreground">
            {lastTurn ? t("ownSitesTurn", { turn: lastTurn }) : t("waiting")}
          </p>
          {combinedRows.length > 0 && (
            <Segmented
              options={[
                {
                  value: "internal" as const,
                  label: t("flows.filterInternal", { count: internalRows.length }),
                },
                {
                  value: "all" as const,
                  label: t("flows.filterAll", { count: combinedRows.length }),
                },
                ...(ownHauls.length > 0
                  ? [
                      {
                        value: "hauls" as const,
                        label: t("flows.filterCrossState", { count: haulsByCommodity.size }),
                      },
                    ]
                  : []),
              ]}
              value={filter}
              onChange={setFilter}
              ariaLabel={t("flows.filterLabel")}
            />
          )}
        </div>

        {(ownSites || (filter === "hauls" && ownHauls.length > 0)) &&
          (internalRows.length === 0 && filter === "internal" ? (
            <p className="text-body-sm text-muted">{t("noOwnSiteUnits")}</p>
          ) : visibleRows.length === 0 ? (
            <p className="text-body-sm text-muted">{t("flows.noMatchingFlows")}</p>
          ) : (
            <>
              <TableScroll>
                <table className="w-full border-collapse text-body-sm">
                  <caption className="sr-only">{t("deliveries")}</caption>
                  <thead>
                    <tr>
                      <Th>{t("commodity")}</Th>
                      <Th align="right">{t("made")}</Th>
                      <Th align="right">{t("toOwnSites")}</Th>
                      <Th align="right">{t("flows.internalShare")}</Th>
                      <Th align="right">{t("soldOutside")}</Th>
                      <Th align="right">{t("flows.crossStateCol")}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((r) => {
                      const denom = Math.max(r.madeUnits, r.ownSiteUnits);
                      const pct = denom > 0 ? Math.min(100, (r.ownSiteUnits / denom) * 100) : 0;
                      const hauls = haulsByCommodity.get(r.commodity) ?? [];
                      const isExpanded = expandedCommodity === r.commodity;
                      const avgFreight =
                        hauls.length > 0
                          ? hauls.reduce((s, h) => s + h.units * h.freightPerUnitAnchor, 0) /
                            Math.max(
                              1,
                              hauls.reduce((s, h) => s + h.units, 0)
                            )
                          : 0;
                      return (
                        <Fragment key={r.commodity}>
                          <tr className="border-b border-card-border/60 transition-colors hover:bg-card-elevated/40">
                            <Td align="left" numeric={false}>
                              <Link
                                href={`/commodity/${r.commodity}`}
                                className="capitalize font-medium text-foreground hover:underline"
                              >
                                {r.commodity.replaceAll("_", " ")}
                              </Link>
                            </Td>
                            <Td align="right">{units(r.madeUnits)}</Td>
                            <Td
                              align="right"
                              className={r.ownSiteUnits > 0 ? "text-foreground" : "text-muted"}
                            >
                              {units(r.ownSiteUnits)}
                            </Td>
                            <Td align="right">
                              <div className="inline-flex items-center justify-end gap-2">
                                <DataBar
                                  value={pct}
                                  max={100}
                                  tone={pct >= 99.5 ? "success" : pct >= 20 ? "primary" : "muted"}
                                  className="w-16"
                                />
                                <span
                                  className={`w-12 text-right font-mono tabular-nums ${
                                    pct >= 99.5
                                      ? "text-success"
                                      : pct > 0
                                        ? "text-foreground"
                                        : "text-muted"
                                  }`}
                                >
                                  {formatPercent(pct, 1)}
                                </span>
                              </div>
                            </Td>
                            <Td
                              align="right"
                              className={r.soldUnits > 0 ? "text-foreground" : "text-muted"}
                            >
                              {units(r.soldUnits)}
                            </Td>
                            <Td align="right" numeric={false}>
                              {hauls.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedCommodity(isExpanded ? null : r.commodity)
                                  }
                                  className="inline-flex items-center gap-1 rounded-[3px] border border-card-border px-1.5 py-0.5 font-mono text-body-sm text-foreground hover:bg-card-elevated"
                                >
                                  {isExpanded ? (
                                    <ChevronDown size={11} aria-hidden="true" />
                                  ) : (
                                    <ChevronRight size={11} aria-hidden="true" />
                                  )}
                                  {t("flows.routeSummary", {
                                    count: hauls.length,
                                    avgFreight: anchorCost(avgFreight),
                                  })}
                                </button>
                              ) : (
                                <span className="text-body-sm text-muted">{t("flows.local")}</span>
                              )}
                            </Td>
                          </tr>
                          {isExpanded && hauls.length > 0 && (
                            <tr className="border-b border-card-border/60 bg-card/50">
                              <td colSpan={6} className="px-3 py-2">
                                <div className="grid gap-1 text-body-sm">
                                  {hauls.map((h, idx) => (
                                    <div
                                      key={idx}
                                      className="flex flex-wrap items-center justify-between gap-2 font-mono text-body-sm text-muted"
                                    >
                                      <span className="text-foreground">
                                        {h.originStateId} -&gt; {h.destStateId}
                                      </span>
                                      <span>
                                        {t("flows.routeLineDetail", {
                                          units: units(h.units),
                                          rate: anchorCost(h.freightPerUnitAnchor),
                                          total: anchorCost(h.units * h.freightPerUnitAnchor),
                                        })}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </TableScroll>
              <p className="text-body-sm text-muted">{t("ownSitesNote")}</p>
            </>
          ))}
      </div>

      {ownHauls.length > 0 && (
        <details className="border-t border-card-border pt-2">
          <summary className="cursor-pointer text-body-sm font-medium text-foreground hover:underline">
            {t("ownHaulTurn", { turn: ownHaulTurn ?? 0 })} ({ownHauls.length})
          </summary>
          <div className="mt-2">
            <CrossStateHaulsTable turn={ownHaulTurn ?? 0} hauls={ownHauls} hideHeading />
          </div>
        </details>
      )}
    </div>
  );
}

/** Dense ledger table for cross-state hauls (replaces unformatted plain-text paragraph dump). */
function CrossStateHaulsTable({
  turn,
  hauls,
  hideHeading = false,
}: {
  turn: number;
  hauls: OwnHaulRow[];
  hideHeading?: boolean;
}) {
  const t = useTranslations("corporations.internalSupply");
  return (
    <div className="space-y-1.5">
      {!hideHeading && (
        <p className="text-body-sm font-semibold text-foreground">{t("ownHaulTurn", { turn })}</p>
      )}
      <TableScroll>
        <table className="w-full border-collapse text-body-sm">
          <thead>
            <tr>
              <Th>{t("commodity")}</Th>
              <Th>{t("flows.haulRouteCol")}</Th>
              <Th align="right">{t("flows.haulUnitsCol")}</Th>
              <Th align="right">{t("flows.haulFreightPerUnitCol")}</Th>
              <Th align="right">{t("flows.haulTotalFreightCol")}</Th>
            </tr>
          </thead>
          <tbody>
            {hauls.map((haul, i) => (
              <tr key={i} className="border-b border-card-border/50">
                <Td align="left" numeric={false}>
                  <span className="capitalize text-foreground">
                    {haul.commodity.replaceAll("_", " ")}
                  </span>
                </Td>
                <Td align="left" numeric={false} className="font-mono text-muted">
                  {haul.originStateId} -&gt; {haul.destStateId}
                </Td>
                <Td align="right">{units(haul.units)}</Td>
                <Td align="right">{anchorCost(haul.freightPerUnitAnchor)}</Td>
                <Td align="right" className="text-muted">
                  {anchorCost(haul.units * haul.freightPerUnitAnchor)}
                </Td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
