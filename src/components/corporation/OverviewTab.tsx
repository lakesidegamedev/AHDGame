"use client";

import { resolveCreditStanding } from "@/lib/corporations/creditStanding";
import { consolidateSiteStatements } from "@/lib/corporations/rules/siteStatement";
import { sectorDisplayProfit } from "./sectorSortUtils";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  MONEY_PERIODS,
  MONEY_PERIOD_LABEL,
  MONEY_PERIOD_SUFFIX,
  scaleMoney,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { STATE_FLAGS } from "@/lib/constants/flags";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { formatMarketingStrength } from "@/lib/utils/formattersCore";
import { loyaltyLabel } from "@/lib/market/brandLoyalty";
import { QUALITY_PILLAR_WEIGHTS } from "@/lib/market/brandQuality";
import { CorpEconomicModelBadge } from "@/components/economy/CorpEconomicModelBadge";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { fetchJson } from "@/lib/observability/fetchJson";
import { corpIncomeBasis, netMarginPct } from "./financials/financialsModel";
import { buildOwnershipSlices } from "./OwnershipDonut";
import {
  BuildQueueBadge,
  CAPACITY_UNIT_LABEL,
  PlantCount,
  RUNNING_SOLD_HEADING,
  RUNNING_SOLD_HEADING_TITLE,
  RunningSoldReading,
  capacityUsedFraction,
  formatUnits,
  sectorPlantCount,
} from "./plantsPresentation";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import {
  DenseSection,
  KVList,
  KVRow,
  Segmented,
  SmallButton,
  TableScroll,
  Td,
  Th,
  signTone,
  useCorpMoney,
} from "./dense/DenseKit";
import { DataBar, DivergingBar, Meter } from "./dense/InlineViz";
import { OverviewSimple, type SimpleFigures } from "./OverviewSimple";
import { GrowthLeversPanel } from "./GrowthLeversPanel";
import { AntitrustCaseCard } from "./AntitrustCaseCard";
import { TransitionReviewCard } from "./TransitionReviewCard";
import { KeyStatistics } from "./overview/KeyStatistics";
import { perShareFigure } from "./overview/keyStatisticsModel";
import { RevenueMixStrip } from "./overview/RevenueMixStrip";
import { SectorCards } from "./overview/SectorCards";
import { OwnershipRing } from "./overview/OwnershipRing";
import { VoteDocket, type OpenVote } from "./overview/VoteDocket";
import { CollapsibleSection } from "./ledger/CollapsibleSection";
import { LedgerTicket } from "./ledger/LedgerTicket";
import { sectorTypeTones } from "./ledger/sectorTypeTone";
import {
  buildAttentionItems,
  sectorMargin,
  sectorRevenue,
  RUNWAY_WARN_TURNS,
} from "./overviewModel";
import { useCorpOverviewMode, type CorpOverviewMode } from "./useCorpOverviewMode";
import type {
  BalanceSheet,
  BondInfo,
  CorpTabId,
  CorporationDetail,
  FinancialFogMeta,
  Financials,
  SectorDetail,
} from "./CorporationPageTypes";

interface OverviewTabProps {
  corporation: CorporationDetail;
  /** Null for a private corporation viewed by an outsider (books redacted). */
  financials: Financials | null;
  balanceSheet: BalanceSheet | null;
  bondInfo: BondInfo | null;
  /** The bond and credit request failed, so `bondInfo` will not arrive on its own. */
  bondInfoFailed?: boolean;
  onRetryBondInfo?: () => void;
  sectors: SectorDetail[];
  corpId: string;
  periodView: MoneyPeriod;
  onPeriodViewChange: (period: MoneyPeriod) => void;
  onTabChange: (tab: CorpTabId) => void;
  financialFogOfWar?: FinancialFogMeta | null;
  isCeo: boolean;
  myCharacterId: string | null;
  /** Opens the trade ticket; omitted when the viewer cannot trade here. */
  onTrade?: () => void;
  /**
   * Open votes for this corporation, when the page has already asked for them.
   *
   * The page starts the request with its first paint, in parallel with the
   * corporation payload, so the docket does not wait a second round trip after
   * the page's own data arrives. Omitted, the tab fetches them itself.
   */
  openVotes?: OpenVote[];
}

const PERIOD_OPTIONS = MONEY_PERIODS.map((p) => ({ value: p, label: MONEY_PERIOD_LABEL[p] }));

type SectorSortKey = "revenue" | "margin" | "profit" | "share" | "workers";

const SORT_VALUE: Record<SectorSortKey, (s: SectorDetail) => number> = {
  revenue: (s) => sectorRevenue(s) ?? -Infinity,
  margin: (s) => sectorMargin(s) ?? -Infinity,
  profit: (s) => sectorDisplayProfit(s),
  share: (s) => s.marketSharePercent ?? -Infinity,
  workers: (s) => s.workers ?? -Infinity,
};

const SECTOR_ROWS_COLLAPSED = 10;

function SectorTable({
  sectors,
  corpId,
  periodView,
  plantsMode,
  fogged,
  fmt,
  fmtSigned,
}: {
  sectors: SectorDetail[];
  corpId: string;
  periodView: MoneyPeriod;
  plantsMode: boolean;
  fogged: boolean;
  fmt: (local: number) => string;
  fmtSigned: (local: number) => string;
}) {
  const [sortKey, setSortKey] = useState<SectorSortKey>("revenue");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState(false);

  const sorted = useMemo(() => {
    const value = SORT_VALUE[sortKey];
    const dir = sortDir === "asc" ? 1 : -1;
    return [...sectors].sort((a, b) => (value(a) - value(b)) * dir);
  }, [sectors, sortKey, sortDir]);
  const visible = expanded ? sorted : sorted.slice(0, SECTOR_ROWS_COLLAPSED);

  const sortBy = (key: SectorSortKey) => {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("desc");
    }
  };
  const sortState = (key: SectorSortKey) => (key === sortKey ? sortDir : null);

  // Redacted rows (private corp, outsider) carry no revenue; hide money columns
  // rather than print a column of dashes.
  const hasMoney = sectors.some((s) => typeof s.revenue === "number");
  const scale = (daily: number) => Math.round(scaleMoney(daily, periodView));
  const totals = sectors.reduce(
    (acc, s) => ({
      revenue: acc.revenue + (sectorRevenue(s) ?? 0),
      profit: acc.profit + sectorDisplayProfit(s),
      workers: acc.workers + (s.workers ?? 0),
    }),
    { revenue: 0, profit: 0, workers: 0 }
  );
  const statements = sectors.flatMap((s) => (s.siteStatement ? [s.siteStatement] : []));
  if (statements.length === sectors.length && statements.length > 0) {
    const consolidated = consolidateSiteStatements(statements);
    totals.revenue = consolidated.revenue;
    totals.profit = consolidated.profit;
  }
  const est = (text: string) => (fogged ? `~${text}` : text);
  const maxRevenue = Math.max(0, ...sectors.map((s) => sectorRevenue(s) ?? 0));

  return (
    <>
      <div className="md:hidden">
        <SectorCards
          sectors={visible}
          corpId={corpId}
          plantsMode={plantsMode}
          fogged={fogged}
          fmt={fmt}
          fmtSigned={fmtSigned}
          scale={scale}
          maxRevenue={maxRevenue}
        />
      </div>
      <div className="hidden md:block">
        <TableScroll>
          <table className="w-full min-w-[640px] border-collapse">
            <thead>
              <tr className="bg-card-border/15">
                <Th>Region</Th>
                <Th>Sector</Th>
                {hasMoney && (
                  <Th align="right" onClick={() => sortBy("revenue")} sorted={sortState("revenue")}>
                    Revenue{MONEY_PERIOD_SUFFIX[periodView]}
                  </Th>
                )}
                <Th
                  align="right"
                  onClick={() => sortBy("margin")}
                  sorted={sortState("margin")}
                  title="Profit over the full cost bill where plants report it, else the operating margin."
                >
                  Margin
                </Th>
                <Th align="right" onClick={() => sortBy("profit")} sorted={sortState("profit")}>
                  Profit{MONEY_PERIOD_SUFFIX[periodView]}
                </Th>
                <Th
                  align="right"
                  onClick={() => sortBy("share")}
                  sorted={sortState("share")}
                  title="Share of this sector's market in the region."
                >
                  Share
                </Th>
                {hasMoney && (
                  <Th
                    align="right"
                    onClick={() => sortBy("workers")}
                    sorted={sortState("workers")}
                    className="hidden 2xl:table-cell"
                  >
                    Workers
                  </Th>
                )}
                {plantsMode ? (
                  <>
                    <Th
                      align="right"
                      className="hidden md:table-cell"
                      title="Plants built, and plants paid for and still being built."
                    >
                      Plants
                    </Th>
                    <Th align="right" title={RUNNING_SOLD_HEADING_TITLE}>
                      {RUNNING_SOLD_HEADING}
                    </Th>
                  </>
                ) : (
                  <Th align="right" title="Revenue growth rate per turn.">
                    Growth
                  </Th>
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => {
                const flag = STATE_FLAGS[s.stateId];
                const margin = sectorMargin(s);
                return (
                  <tr key={s._id} className="even:bg-card-border/[0.07] hover:bg-card-elevated/40">
                    <Td
                      className={`border-l-2 ${
                        typeof s.profit === "number" && sectorDisplayProfit(s) < 0
                          ? "border-l-error/70"
                          : "border-l-transparent"
                      }`}
                    >
                      <Link
                        href={`/corporation/${corpId}/sector/${s._id}`}
                        className="inline-flex max-w-[14rem] items-center gap-1.5 truncate text-foreground hover:underline"
                      >
                        {flag && (
                          <Image
                            src={flag}
                            alt=""
                            width={16}
                            height={11}
                            className="h-[11px] w-4 shrink-0 rounded-[2px] object-cover"
                            unoptimized={bypassNextImageOptimization(flag)}
                          />
                        )}
                        <span className="truncate">{s.displayName ?? s.stateName}</span>
                      </Link>
                      {s.embargoSuspended && (
                        <span
                          className="ml-1.5 text-body-sm text-error"
                          title="Suspended by embargo"
                        >
                          embargo
                        </span>
                      )}
                      {s.mothballed && (
                        <span className="ml-1.5 text-body-sm text-muted" title="Mothballed">
                          mothballed
                        </span>
                      )}
                    </Td>
                    <Td className="text-muted">{s.sectorLabel}</Td>
                    {hasMoney && (
                      <Td align="right">
                        {typeof s.revenue === "number" ? est(fmt(scale(sectorRevenue(s)))) : "n/a"}
                        <DataBar
                          value={sectorRevenue(s)}
                          max={maxRevenue}
                          className="ml-auto mt-0.5 w-16"
                        />
                      </Td>
                    )}
                    <Td align="right" className={signTone(margin)}>
                      <span className="inline-flex items-center gap-2">
                        <DivergingBar value={margin} className="hidden w-10 2xl:inline-block" />
                        {margin != null ? `${margin.toFixed(1)}%` : "n/a"}
                      </span>
                    </Td>
                    <Td align="right" className={signTone(sectorDisplayProfit(s))}>
                      {typeof s.profit === "number"
                        ? est(fmtSigned(scale(sectorDisplayProfit(s))))
                        : "n/a"}
                    </Td>
                    <Td align="right" className="text-muted">
                      {typeof s.marketSharePercent === "number"
                        ? `${s.marketSharePercent.toFixed(1)}%`
                        : "n/a"}
                    </Td>
                    {hasMoney && (
                      <Td align="right" className="hidden text-muted 2xl:table-cell">
                        {typeof s.workers === "number" ? s.workers.toLocaleString("en-US") : "n/a"}
                      </Td>
                    )}
                    {plantsMode ? (
                      <>
                        {/* The build-queue note under the count ("+12 building · done
                            turn 175") wraps inside a fixed width instead of widening
                            the whole table past the overview column. */}
                        <Td align="right" wrap className="hidden w-32 max-w-32 md:table-cell">
                          <PlantCount sector={s} className="block" />
                          <BuildQueueBadge
                            queue={s.buildQueueSummary}
                            plantUnits={plantSizeForSector(s)}
                            plantSingular={facilitySingular(s.sectorType)}
                            plantPlural={facilityPlural(s.sectorType)}
                            className="items-end"
                          />
                        </Td>
                        <Td align="right">
                          <RunningSoldReading
                            produced={s.producedUnits}
                            capacity={s.capacityUnits}
                            fill={s.fillRate}
                            band={s.fillRateBand}
                            plantCount={sectorPlantCount(s)}
                            className="items-end"
                          />
                        </Td>
                      </>
                    ) : (
                      <Td align="right" className="text-muted">
                        {Number.isFinite(s.currentGrowthRate) ? `${s.currentGrowthRate}%` : "n/a"}
                      </Td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            {hasMoney && sectors.length > 1 && (
              <tfoot>
                <tr className="border-t-2 border-card-border bg-card-border/15 font-semibold">
                  <Td className="text-muted">Total</Td>
                  <Td className="text-muted">{sectors.length} sectors</Td>
                  <Td
                    align="right"
                    title="Company total excludes income and charges between its own sites."
                  >
                    {est(fmt(scale(totals.revenue)))}
                  </Td>
                  <Td align="right" className={signTone(totals.revenue ? totals.profit : null)}>
                    {totals.revenue > 0
                      ? `${((totals.profit / totals.revenue) * 100).toFixed(1)}%`
                      : "n/a"}
                  </Td>
                  <Td align="right" className={signTone(totals.profit)}>
                    {est(fmtSigned(scale(totals.profit)))}
                  </Td>
                  <Td />
                  <Td align="right" className="hidden 2xl:table-cell">
                    {totals.workers.toLocaleString("en-US")}
                  </Td>
                  {plantsMode ? (
                    <>
                      <Td className="hidden md:table-cell" />
                      <Td />
                    </>
                  ) : (
                    <Td />
                  )}
                </tr>
              </tfoot>
            )}
          </table>
        </TableScroll>
      </div>
      {sectors.length > SECTOR_ROWS_COLLAPSED && (
        <div className="pt-2">
          <SmallButton onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show fewer" : `Show all ${sectors.length}`}
          </SmallButton>
        </div>
      )}
    </>
  );
}

const QUALITY_PILLAR_LABELS = {
  tech: "R&D",
  inputs: "input quality",
  wages: "wages",
  operations: "operations strength",
} as const;

/** The four pillar scores with their weights, and the mover when two rows recorded them. */
function qualityPillarsHint(view: CorporationDetail["averageQualityPillars"]) {
  if (!view) return null;
  const { pillars, mover, previousTurn } = view;
  const parts = (Object.keys(QUALITY_PILLAR_WEIGHTS) as (keyof typeof QUALITY_PILLAR_WEIGHTS)[])
    .map(
      (key) =>
        `${QUALITY_PILLAR_LABELS[key]} ${Math.round(pillars[key] * 10) / 10} (weight ${QUALITY_PILLAR_WEIGHTS[key]})`
    )
    .join(", ");
  return (
    <span
      className="block"
      title="Quality blends four pillar scores. A weak pillar pulls the result down more than a strong one lifts it."
    >
      {parts}
      {mover && previousTurn != null
        ? `. Biggest move since turn ${previousTurn}: ${QUALITY_PILLAR_LABELS[mover.key]} (${mover.delta >= 0 ? "+" : ""}${mover.delta})`
        : ""}
    </span>
  );
}

/** Where the last visible quality move came from, and what quality is built from. */
function qualityChangeHint(change: CorporationDetail["averageQualityChange"]) {
  if (!change) return undefined;
  const pillar = change.biggestPillar;
  return (
    <span
      className={signTone(change.delta)}
      title={
        pillar
          ? "Quality blends R&D, the quality of the inputs you buy, wages and operations strength. The pillar named is the one whose own score moved most between the two turns."
          : "Quality blends R&D, the quality of the inputs you buy, wages and operations strength. Turns recorded before pillar scores were kept cannot say which of them moved it."
      }
    >
      {change.delta >= 0 ? "up" : "down"} {Math.abs(change.delta)} from {Math.round(change.from)} at
      turn {change.fromTurn}
      {pillar
        ? `, mostly ${QUALITY_PILLAR_LABELS[pillar.key]} (${pillar.delta >= 0 ? "+" : ""}${pillar.delta})`
        : ""}
    </span>
  );
}

/**
 * Signed per-turn change for an operations metric. Absent when the route
 * redacts a private corporation's books for an outside viewer, which is
 * unknown rather than zero, so no hint is shown.
 */
function perTurnChangeHint(change: number | undefined, realized?: number | null) {
  if (change == null || !Number.isFinite(change)) return undefined;
  return (
    <span>
      <span className={signTone(change)}>
        {change >= 0 ? "+" : ""}
        {change.toFixed(2)}
      </span>{" "}
      forecast next turn
      {realized != null && Number.isFinite(realized) && (
        <>
          {", last turn "}
          <span className={signTone(realized)}>
            {realized >= 0 ? "+" : ""}
            {realized.toFixed(2)}
          </span>
        </>
      )}
    </span>
  );
}

export default function OverviewTab({
  corporation,
  financials,
  balanceSheet,
  bondInfo,
  bondInfoFailed,
  onRetryBondInfo,
  sectors,
  corpId,
  periodView,
  onPeriodViewChange,
  onTabChange,
  financialFogOfWar,
  isCeo,
  myCharacterId,
  onTrade,
  openVotes: seededOpenVotes,
}: OverviewTabProps) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const { fmt, fmtSigned, fmtPrice } = money;
  const fogged = financialFogOfWar != null;
  const scale = (daily: number) => Math.round(scaleMoney(daily, periodView));

  const [fetchedVotes, setFetchedVotes] = useState<OpenVote[]>([]);
  const openVotes = seededOpenVotes ?? fetchedVotes;
  useEffect(() => {
    // The page already asked for these with its first paint; fetching again
    // would be the second round trip this prop exists to remove.
    if (seededOpenVotes !== undefined) return;
    let cancelled = false;
    fetchJson<unknown>(
      `/api/corporations/${corporation.sequentialId ?? corporation._id}/votes?status=open`,
      { feature: "corp-open-votes" }
    )
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setFetchedVotes(data as OpenVote[]);
      })
      // fetchJson has already reported the failure; the list just stays empty.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [corporation._id, corporation.sequentialId, seededOpenVotes]);

  const basis = financials ? corpIncomeBasis(financials) : null;
  const netMargin = financials ? netMarginPct(financials) : null;
  const currentGrowthRate =
    financials && Number.isFinite(financials.currentGrowthRate)
      ? financials.currentGrowthRate
      : null;
  const stateCount = new Set(sectors.map((s) => s.stateId)).size;
  const primaryType = corporation.type;
  const sectorTones = sectorTypeTones(
    sectors.map((s) => s.sectorType),
    primaryType
  );
  const activeBonds = bondInfo?.bonds.filter((b) => !b.defaulted && !b.matured).length ?? 0;
  const creditStanding = resolveCreditStanding(corporation, bondInfo?.creditRating);
  const creditComposite = creditStanding.composite;

  const myHolding = myCharacterId
    ? corporation.shareholders.find((sh) => sh.characterId === myCharacterId)
    : undefined;
  const myShares = myHolding?.shares ?? 0;
  const canTrade = !corporation.isPrivate || isCeo;
  const canSeeMarket = canTrade || !!corporation.viewerIsControllingParentCeo;

  // Same destinations as the full shareholder register on the Shares tab.
  const holderHref = (sh: CorporationDetail["shareholders"][number]) =>
    sh.corporationId
      ? `/corporation/${sh.sequentialId ?? sh.corporationId}`
      : sh.isFund && sh.fundSlug
        ? sh.fundScope === "country" && sh.fundCountryId
          ? `/stockmarket/${sh.fundCountryId.toLowerCase()}/fund/${sh.fundSlug}`
          : `/stockmarket/global/fund/${sh.fundSlug}`
        : sh.isNpp || sh.isFund
          ? null
          : `/character/${sh.sequentialId ?? sh.characterId}`;
  const ownershipSlices = buildOwnershipSlices(corporation, holderHref, myCharacterId);
  const holderCount = corporation.shareholders.filter((sh) => sh.shares > 0).length;

  const brand =
    corporation.brandLoyaltyLabel ??
    (corporation.brandLoyalty != null ? loyaltyLabel(corporation.brandLoyalty) : undefined);
  const physical = corporation.physical ?? null;
  const totalPlants = sectors.reduce((sum, s) => sum + sectorPlantCount(s), 0);
  const runningShare = physical
    ? capacityUsedFraction(physical.producedUnits, physical.capacityUnits)
    : null;

  const { mode, setMode } = useCorpOverviewMode();
  const leverageRating = creditStanding.rating;
  const perTurn = (daily: number) => scaleMoney(daily, "turn");
  const retainedPerTurn = basis ? perTurn(basis.retained) : null;
  const runwayTurns =
    retainedPerTurn != null && retainedPerTurn < 0 && corporation.liquidCapital > 0
      ? corporation.liquidCapital / -retainedPerTurn
      : null;
  // Cash carries a verdict only when it is short: below zero, or under the
  // runway the Simple view warns about. A healthy balance stays neutral.
  const cashAccent = !financials
    ? undefined
    : corporation.liquidCapital < 0
      ? ("error" as const)
      : runwayTurns != null && runwayTurns < RUNWAY_WARN_TURNS
        ? ("warning" as const)
        : undefined;

  const positionSection =
    myCharacterId && canTrade && !isCeo ? (
      <LedgerTicket
        title="Your position"
        action={
          onTrade ? (
            <SmallButton tone="primary" onClick={onTrade}>
              {myShares > 0 ? "Buy / sell" : "Buy shares"}
            </SmallButton>
          ) : undefined
        }
      >
        {myShares > 0 ? (
          <>
            <div className="font-mono text-display font-semibold leading-none tracking-tight tabular-nums text-foreground">
              {fmt(myShares * corporation.sharePrice)}
            </div>
            <div className="mb-2 mt-1.5 text-body-sm text-muted">Market value</div>
            <KVList>
              <KVRow label="Shares held" value={myShares.toLocaleString("en-US")} />
              <KVRow
                label="Ownership"
                value={`${((myShares / Math.max(1, corporation.totalShares)) * 100).toFixed(2)}%`}
              />
            </KVList>
          </>
        ) : (
          <p className="py-1 text-body-sm text-muted">You hold no shares in this corporation.</p>
        )}
      </LedgerTicket>
    ) : null;

  const growthPanel =
    isCeo && corporation.plantsMode === true ? (
      <GrowthLeversPanel sectors={sectors} corpId={corpId} onTabChange={onTabChange} />
    ) : null;

  const periodControl = (
    <Segmented
      ariaLabel="Money period"
      options={PERIOD_OPTIONS}
      value={periodView}
      onChange={onPeriodViewChange}
    />
  );
  const modeBar = <OverviewModeBar mode={mode} onChange={setMode} />;

  if (mode === "simple") {
    const simplePerShare = perShareFigure({
      isPrivate: corporation.isPrivate === true,
      sharePrice: corporation.sharePrice,
      bookValue: balanceSheet?.equity.bookValue ?? null,
      totalShares: corporation.totalShares,
    });
    const figures: SimpleFigures = {
      revenue: financials ? fmt(scale(financials.totalRevenue)) : null,
      netIncome: basis ? { text: fmtSigned(scale(basis.netIncome)), raw: basis.netIncome } : null,
      netMargin,
      growth:
        financials && currentGrowthRate != null
          ? {
              value: currentGrowthRate,
              label: financials.growthRateIsRealized ? "Revenue growth" : "Growth rate",
              unit: financials.growthRateIsRealized ? "past year" : "per turn",
            }
          : null,
      cash: financials
        ? { text: fmt(corporation.liquidCapital), raw: corporation.liquidCapital }
        : null,
      cashTone: cashAccent,
      debt: bondInfo
        ? { text: fmt(bondInfo.totalDebt), rating: leverageRating, bonds: activeBonds }
        : null,
      sharePrice:
        simplePerShare.amount != null && canSeeMarket ? fmtPrice(simplePerShare.amount) : null,
      sharePriceLabel: simplePerShare.label,
      marketCap: canSeeMarket
        ? `${corporation.isPrivate ? "valuation" : "cap"} ${fmt(corporation.marketCapitalization)}`
        : null,
      fillPct: physical?.settledSalesShare != null ? physical.settledSalesShare * 100 : null,
    };
    const attention = buildAttentionItems({
      netIncomePerTurn: basis ? perTurn(basis.netIncome) : null,
      retainedPerTurn,
      cash: financials ? corporation.liquidCapital : null,
      sectors,
      bondInfo,
      openVoteCount: openVotes.length,
      leverageRating: bondInfo ? leverageRating : null,
      fmt: (local) => fmt(Math.round(local)),
    });
    return (
      <div className="space-y-5">
        {modeBar}
        {growthPanel}
        {!financials && (
          <p className="border-y border-card-border py-2 text-body-sm text-muted">
            Privately held. Revenue, cash and the books are disclosed to the CEO only.
          </p>
        )}
        <OverviewSimple
          attention={attention}
          figures={figures}
          sectors={sectors}
          corpId={corpId}
          periodView={periodView}
          periodControl={periodControl}
          fogged={fogged}
          fmt={fmt}
          plantsMode={corporation.plantsMode === true}
          scale={scale}
          onTabChange={onTabChange}
          aside={positionSection ?? undefined}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {modeBar}
      {growthPanel}
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-6">
          <TransitionReviewCard corpId={corpId} sectors={sectors} isCeo={isCeo} />
          <AntitrustCaseCard corpId={corpId} />
          {financials && (
            <DenseSection
              title="Key statistics"
              meta={fogged ? "~ estimated from the last quarterly report" : undefined}
              actions={periodControl}
            >
              <KeyStatistics
                corporation={corporation}
                financials={financials}
                basis={basis}
                netMargin={netMargin}
                currentGrowthRate={currentGrowthRate}
                balanceSheet={balanceSheet}
                bondInfo={bondInfo}
                bondInfoFailed={bondInfoFailed}
                onRetryBondInfo={onRetryBondInfo}
                leverageRating={leverageRating}
                creditComposite={creditComposite}
                activeBonds={activeBonds}
                money={money}
                periodView={periodView}
                fogged={fogged}
                canSeeMarket={canSeeMarket}
                isCeo={isCeo}
                onTrade={onTrade && canTrade ? onTrade : undefined}
                onTabChange={onTabChange}
                cashAccent={cashAccent}
              />
            </DenseSection>
          )}

          {!financials && (
            <p className="border-y border-card-border py-2 text-body-sm text-muted">
              Privately held. Revenue, cash and the books are disclosed to the CEO only.
            </p>
          )}

          <DenseSection
            title="Sectors"
            meta={`${sectors.length} in ${stateCount} ${stateCount === 1 ? "region" : "regions"}`}
            actions={
              <>
                <CorpEconomicModelBadge
                  countryId={corporation.countryId}
                  sectorType={primaryType}
                />
                <SmallButton onClick={() => onTabChange("sectors")}>
                  {isCeo ? "Manage" : "Details"}
                </SmallButton>
              </>
            }
          >
            {sectors.length === 0 ? (
              <p className="py-2 text-body-sm text-muted">
                No sectors yet.
                {isCeo ? " Open Sectors to found the first plant." : ""}
              </p>
            ) : (
              <>
                <RevenueMixStrip sectors={sectors} tones={sectorTones} />
                <SectorTable
                  sectors={sectors}
                  corpId={corpId}
                  periodView={periodView}
                  plantsMode={corporation.plantsMode === true}
                  fogged={fogged}
                  fmt={fmt}
                  fmtSigned={fmtSigned}
                />
              </>
            )}
          </DenseSection>
        </div>

        <aside className="min-w-0 space-y-6">
          {positionSection}

          {openVotes.length > 0 && (
            <CollapsibleSection title="Shareholder votes" summary={`${openVotes.length} open`}>
              <DenseSection
                title="Open shareholder votes"
                actions={<SmallButton onClick={() => onTabChange("shares")}>Vote</SmallButton>}
              >
                <VoteDocket votes={openVotes} currentTurn={corporation.currentTurn} />
              </DenseSection>
            </CollapsibleSection>
          )}

          <CollapsibleSection
            title="Operations"
            summary={
              physical?.settledSalesShare != null
                ? `${Math.round(physical.settledSalesShare * 100)}% of offers sold externally`
                : `Marketing ${formatMarketingStrength(corporation.marketingStrength)}`
            }
          >
            <DenseSection title="Operations" meta="forecast and last turn">
              <KVList>
                <KVRow
                  label="Marketing strength"
                  value={formatMarketingStrength(corporation.marketingStrength)}
                  hint={perTurnChangeHint(
                    corporation.marketingStrengthGrowth,
                    corporation.lastTurnStrengthChange?.marketing
                  )}
                />
                <KVRow
                  label="Logistics"
                  value={formatMarketingStrength(corporation.logisticsStrength)}
                  hint={perTurnChangeHint(
                    corporation.logisticsStrengthNetChange,
                    corporation.lastTurnStrengthChange?.logistics
                  )}
                />
                <KVRow
                  label="R&D score"
                  value={formatMarketingStrength(corporation.rdScore)}
                  hint={perTurnChangeHint(
                    corporation.rdScoreNetChange,
                    corporation.lastTurnStrengthChange?.rd
                  )}
                />
                {brand && <KVRow label="Brand loyalty" value={brand} mono={false} />}
                {(corporation.managementOverheadPp ?? 0) > 0 && (
                  <KVRow
                    label="Management overhead"
                    value={`${(corporation.managementOverheadPp ?? 0).toFixed(1)} pts of margin`}
                    title="Grows with every plant the whole group runs, subsidiaries included."
                  />
                )}
                {corporation.averageQuality != null && (
                  <KVRow
                    label={
                      <Link
                        href="/wiki/output-quality"
                        className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                        title="How quality is built from research, inputs, wages and operations"
                      >
                        Average quality
                      </Link>
                    }
                    mark={<Meter pct={corporation.averageQuality} className="w-10" />}
                    value={`${Math.round(corporation.averageQuality)} / 100`}
                    hint={
                      <>
                        {qualityChangeHint(corporation.averageQualityChange)}
                        {qualityPillarsHint(corporation.averageQualityPillars)}
                      </>
                    }
                  />
                )}
                {physical && (
                  <>
                    <KVRow
                      label="Plants"
                      value={totalPlants.toLocaleString("en-US")}
                      hint={
                        runningShare != null
                          ? `${Math.round(runningShare * 100)}% running`
                          : `${formatUnits(physical.capacityUnits)} ${CAPACITY_UNIT_LABEL}`
                      }
                    />
                    <KVRow
                      label="External sales, last settled turn"
                      title="External sales divided by units offered, including carried stock. Products and sectors are weighted by offered units, which can use different units."
                      mark={
                        physical.settledSalesShare != null ? (
                          <Meter pct={physical.settledSalesShare * 100} className="w-10" />
                        ) : undefined
                      }
                      value={
                        physical.settledSalesShare != null
                          ? `${Math.round(physical.settledSalesShare * 100)}% of offers`
                          : "n/a"
                      }
                      hint={
                        [
                          physical.ownSiteShare
                            ? `${Math.round(physical.ownSiteShare * 100)}% sent to your own sites, not unsold`
                            : null,
                          physical.buildingSectorCount > 0
                            ? `${physical.buildingSectorCount} building`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || undefined
                      }
                    />
                  </>
                )}
              </KVList>
            </DenseSection>
          </CollapsibleSection>

          {ownershipSlices.length > 0 && (
            <CollapsibleSection title="Ownership" summary={`${holderCount} holders`}>
              <DenseSection
                title="Ownership"
                meta={`${holderCount}`}
                actions={<SmallButton onClick={() => onTabChange("shares")}>All</SmallButton>}
              >
                <OwnershipRing slices={ownershipSlices} holderCount={holderCount} />
              </DenseSection>
            </CollapsibleSection>
          )}

          <CollapsibleSection
            title="Structure"
            summary={corporation.legalStructureLabel ?? undefined}
          >
            <DenseSection title="Structure">
              <KVList>
                <KVRow
                  label="Legal form"
                  value={
                    corporation.legalStructureLabel
                      ? corporation.legalStructureTaxLabel
                        ? `${corporation.legalStructureLabel} (${corporation.legalStructureTaxLabel})`
                        : corporation.legalStructureLabel
                      : "n/a"
                  }
                  mono={false}
                />
                <KVRow
                  label="Headquarters"
                  value={corporation.headquartersStateName}
                  mono={false}
                />
                {corporation.parentCorporation && (
                  <KVRow
                    mono={false}
                    label={
                      corporation.isFormalizedSubsidiary ? "Parent" : "Controlling shareholder"
                    }
                    value={
                      <Link
                        href={`/corporation/${corporation.parentCorporation.sequentialId ?? corporation.parentCorporation._id}`}
                        className="hover:underline"
                      >
                        {corporation.parentCorporation.name}
                      </Link>
                    }
                    hint={
                      corporation.isFormalizedSubsidiary
                        ? `${corporation.parentCorporation.ownershipPct.toFixed(1)}%`
                        : `${corporation.parentCorporation.ownershipPct.toFixed(1)}% of votes, no management control`
                    }
                  />
                )}
                {(corporation.subsidiaries ?? []).map((sub) => (
                  <KVRow
                    key={sub._id}
                    mono={false}
                    label="Subsidiary"
                    value={
                      <Link
                        href={`/corporation/${sub.sequentialId ?? sub._id}`}
                        className="hover:underline"
                      >
                        {sub.name}
                      </Link>
                    }
                    hint={`${sub.ownershipPct.toFixed(1)}%`}
                  />
                ))}
                <KVRow label="Founded" value={<GameMonthTime value={corporation.createdAt} />} />
              </KVList>
            </DenseSection>
          </CollapsibleSection>
        </aside>
      </div>
    </div>
  );
}

const MODE_OPTIONS: ReadonlyArray<{ value: CorpOverviewMode; label: string; title: string }> = [
  {
    value: "simple",
    label: "Simple",
    title: "What needs you, the core figures and the biggest sectors",
  },
  { value: "pro", label: "Pro", title: "Every figure and the full sector table" },
];

/** Simple / Pro switch for the Overview. The choice is saved to the account. */
function OverviewModeBar({
  mode,
  onChange,
}: {
  mode: CorpOverviewMode;
  onChange: (mode: CorpOverviewMode) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-body-sm text-muted">
        {mode === "simple"
          ? "Simple view: what needs you, the core figures and your biggest sectors."
          : "Pro view: every figure and the full sector table."}
      </p>
      <Segmented
        ariaLabel="Overview view"
        options={MODE_OPTIONS}
        value={mode}
        onChange={onChange}
      />
    </div>
  );
}
