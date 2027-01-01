"use client";

import { resolveCreditStanding } from "@/lib/corporations/creditStanding";
import { consolidateSiteStatements } from "@/lib/corporations/rules/siteStatement";
import { sectorDisplayProfit } from "./sectorSortUtils";
import { sortableColumnClass } from "@/lib/ui/tableColumns";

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
import { LOGISTICS_MAX_SPRAWL_EFFECT } from "@/lib/constants/corporations";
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
import { Toolbar, ToolbarButton, ToolbarSelect } from "@/components/ui/Toolbar";
import { Meter } from "./dense/InlineViz";
import { TransitionReviewCard } from "./TransitionReviewCard";
import { SectorHealthAlert } from "./overview/SectorHealthAlert";
import { KeyStatistics } from "./overview/KeyStatistics";
import { RevenueMixStrip } from "./overview/RevenueMixStrip";
import { SectorCards } from "./overview/SectorCards";
import { OwnershipRing } from "./overview/OwnershipRing";
import { ConductRows } from "./overview/ConductRows";
import { VoteDocket, type OpenVote } from "./overview/VoteDocket";
import QuarterlyReportPanel from "./QuarterlyReportPanel";
import { CollapsibleSection } from "./ledger/CollapsibleSection";
import { LedgerTicket } from "./ledger/LedgerTicket";
import { sectorTypeTones } from "./ledger/sectorTypeTone";
import { sectorMargin, sectorRevenue, RUNWAY_WARN_TURNS } from "./overviewModel";
import { yieldFromPayoutPool } from "@/lib/stockExchange/rules/dividendYield";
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
  /** Open votes pre-fetched by the page; when omitted, the tab fetches them. */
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

  // Redacted rows (private corp, outsider) carry no revenue; hide money columns.
  const hasMoney = sectors.some((s) => typeof s.revenue === "number");
  const scale = (daily: number) => Math.round(scaleMoney(daily, periodView));
  const totals = sectors.reduce(
    (acc, s) => ({
      revenue: acc.revenue + (sectorRevenue(s) ?? 0),
      profit: acc.profit + sectorDisplayProfit(s),
      workers: acc.workers + (s.workers ?? 0),
      plants: acc.plants + sectorPlantCount(s),
    }),
    { revenue: 0, profit: 0, workers: 0, plants: 0 }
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
        {sectors.length > 1 && (
          <Toolbar justify="between" className="mb-2 border-b border-card-border pb-2.5">
            <label className="flex items-center gap-2 text-body-sm text-muted">
              <span>Sort</span>
              <ToolbarSelect
                aria-label="Sort sectors"
                value={sortKey}
                onChange={(e) => {
                  const key = e.target.value as SectorSortKey;
                  setSortKey(key);
                  setSortDir("desc");
                }}
              >
                {hasMoney && <option value="revenue">Revenue</option>}
                {hasMoney && <option value="profit">Profit</option>}
                <option value="margin">Margin</option>
                <option value="share">Share</option>
                {hasMoney && <option value="workers">Workers</option>}
              </ToolbarSelect>
            </label>
            <ToolbarButton
              onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              aria-label={`Sort direction: ${sortDir === "asc" ? "lowest first" : "highest first"}`}
            >
              <span>{sortDir === "asc" ? "Lowest first" : "Highest first"}</span>
              <span aria-hidden>{sortDir === "asc" ? "▲" : "▼"}</span>
            </ToolbarButton>
          </Toolbar>
        )}
        <SectorCards
          sectors={visible}
          corpId={corpId}
          plantsMode={plantsMode}
          fogged={fogged}
          fmt={fmt}
          fmtSigned={fmtSigned}
          scale={scale}
          maxRevenue={maxRevenue}
          sortKey={sortKey}
        />
      </div>
      <div className="hidden md:block">
        <TableScroll>
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-card-border/15">
                <Th align="left">Region</Th>
                <Th align="left">Sector</Th>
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
                  className={sortableColumnClass(sortKey === "share", "lg")}
                >
                  Share
                </Th>
                {hasMoney && (
                  <Th
                    align="right"
                    onClick={() => sortBy("workers")}
                    sorted={sortState("workers")}
                    className={sortableColumnClass(sortKey === "workers", "xl")}
                  >
                    Workers
                  </Th>
                )}
                {plantsMode ? (
                  <>
                    <Th
                      align="right"
                      title="Active facilities built, plus facilities currently under construction."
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
                      align="left"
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
                    <Td align="left" className="text-muted">
                      {s.sectorLabel}
                    </Td>
                    {hasMoney && (
                      <Td align="right">
                        {typeof s.revenue === "number" ? est(fmt(scale(sectorRevenue(s)))) : "n/a"}
                      </Td>
                    )}
                    <Td align="right" className={signTone(margin)}>
                      {margin != null ? `${margin.toFixed(1)}%` : "n/a"}
                    </Td>
                    <Td align="right" className={signTone(sectorDisplayProfit(s))}>
                      {typeof s.profit === "number"
                        ? est(fmtSigned(scale(sectorDisplayProfit(s))))
                        : "n/a"}
                    </Td>
                    <Td
                      align="right"
                      className={`text-muted ${sortableColumnClass(sortKey === "share", "lg")}`}
                    >
                      {typeof s.marketSharePercent === "number"
                        ? `${s.marketSharePercent.toFixed(1)}%`
                        : "n/a"}
                    </Td>
                    {hasMoney && (
                      <Td
                        align="right"
                        className={`text-muted ${sortableColumnClass(sortKey === "workers", "xl")}`}
                      >
                        {typeof s.workers === "number" ? s.workers.toLocaleString("en-US") : "n/a"}
                      </Td>
                    )}
                    {plantsMode ? (
                      <>
                        <Td align="right">
                          <PlantCount sector={s} compact className="block leading-tight" />
                          <BuildQueueBadge
                            queue={s.buildQueueSummary}
                            plantUnits={plantSizeForSector(s)}
                            plantSingular={facilitySingular(s.sectorType)}
                            plantPlural={facilityPlural(s.sectorType)}
                            compact
                            className="leading-tight"
                          />
                        </Td>
                        <Td align="right">
                          <RunningSoldReading
                            produced={s.producedUnits}
                            capacity={s.capacityUnits}
                            fill={s.fillRate}
                            band={s.fillRateBand}
                            plantCount={sectorPlantCount(s)}
                            ownSiteShare={s.ownSiteShare}
                            ownTruckHaulTeu={s.ownTruckHaulTeu}
                            compact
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
                  <Td align="left" className="text-muted">
                    Total
                  </Td>
                  <Td align="left" className="text-muted">
                    {sectors.length} sectors
                  </Td>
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
                  <Td align="right" className={sortableColumnClass(sortKey === "share", "lg")} />
                  <Td align="right" className={sortableColumnClass(sortKey === "workers", "xl")}>
                    {totals.workers.toLocaleString("en-US")}
                  </Td>
                  {plantsMode ? (
                    <>
                      <Td align="right" className="text-muted">
                        {totals.plants.toLocaleString("en-US")}
                      </Td>
                      <Td align="right" />
                    </>
                  ) : (
                    <Td align="right" />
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
  inputs: "Input quality",
  wages: "Wages",
  operations: "Operations",
} as const;

function signedDeltaText(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}`;
}

/**
 * Compact per-turn delta chip for Operations metrics. Absent when the route
 * redacts a private corporation's books for an outside viewer.
 */
function compactDeltaHint(change: number | undefined) {
  if (change == null || !Number.isFinite(change)) return undefined;
  return <span className={signTone(change)}>{signedDeltaText(change)}</span>;
}

/**
 * Ticket #2086: every logistics benefit (sprawl threshold, sprawl-rate relief,
 * shipping discount) stops improving at LOGISTICS_MAX_SPRAWL_EFFECT strength,
 * so the Operations row says when more spending cannot raise any benefit.
 */
function logisticsCapHint(change: number | undefined, strength: number | undefined) {
  const delta = compactDeltaHint(change);
  const note =
    (strength ?? 0) >= LOGISTICS_MAX_SPRAWL_EFFECT ? (
      <span className="text-warning">Benefits maxed at {LOGISTICS_MAX_SPRAWL_EFFECT}</span>
    ) : (
      <span>Benefits improve to {LOGISTICS_MAX_SPRAWL_EFFECT}</span>
    );
  return delta ? (
    <>
      {delta} · {note}
    </>
  ) : (
    note
  );
}

function strengthTitle(
  label: string,
  change: number | undefined,
  realized?: number | null
): string | undefined {
  if (change == null || !Number.isFinite(change)) return undefined;
  const parts = [`${label}: ${signedDeltaText(change)} forecast next turn`];
  if (realized != null && Number.isFinite(realized)) {
    parts.push(`last turn ${signedDeltaText(realized)}`);
  }
  return parts.join(" · ");
}

function QualityPillarsBreakdown({
  pillarsView,
  change,
}: {
  pillarsView?: CorporationDetail["averageQualityPillars"];
  change?: CorporationDetail["averageQualityChange"];
}) {
  if (!pillarsView && !change) return null;
  const mover = pillarsView?.mover;
  return (
    <div className="mt-1.5 space-y-1 rounded border border-card-border bg-card-elevated/40 px-2.5 py-2 text-body-sm">
      {pillarsView && (
        <dl className="space-y-0.5">
          {(Object.keys(QUALITY_PILLAR_WEIGHTS) as (keyof typeof QUALITY_PILLAR_WEIGHTS)[]).map(
            (key) => (
              <div key={key} className="flex items-center justify-between gap-2">
                <dt className="text-muted">
                  {QUALITY_PILLAR_LABELS[key]} ({Math.round(QUALITY_PILLAR_WEIGHTS[key] * 100)}%)
                </dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {Math.round(pillarsView.pillars[key] * 10) / 10}
                  {mover && mover.key === key && (
                    <span className={`ml-1.5 ${signTone(mover.delta)}`}>
                      {mover.delta >= 0 ? "+" : ""}
                      {mover.delta}
                    </span>
                  )}
                </dd>
              </div>
            )
          )}
        </dl>
      )}
      {change && (
        <p className={`text-body-sm ${signTone(change.delta)}`}>
          {change.delta >= 0 ? "Up" : "Down"} {Math.abs(change.delta)} from{" "}
          {Math.round(change.from)} (turn {change.fromTurn}
          {change.biggestPillar
            ? `, ${QUALITY_PILLAR_LABELS[change.biggestPillar.key]} ${change.biggestPillar.delta >= 0 ? "+" : ""}${change.biggestPillar.delta}`
            : ""}
          )
        </p>
      )}
    </div>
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

  const [fetchedVotes, setFetchedVotes] = useState<OpenVote[]>([]);
  const [pillarsOpen, setPillarsOpen] = useState(false);
  const openVotes = seededOpenVotes ?? fetchedVotes;
  useEffect(() => {
    if (seededOpenVotes !== undefined) return;
    let cancelled = false;
    fetchJson<unknown>(
      `/api/corporations/${corporation.sequentialId ?? corporation._id}/votes?status=open`,
      { feature: "corp-open-votes" }
    )
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setFetchedVotes(data as OpenVote[]);
      })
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
  const activeBonds = bondInfo
    ? bondInfo.bonds.filter((b) => !b.defaulted && !b.matured).length
    : (corporation.bondSummary?.activeCount ?? 0);
  const creditStanding = resolveCreditStanding(corporation, bondInfo?.creditRating);
  const creditComposite = creditStanding.composite;

  const myHolding = myCharacterId
    ? corporation.shareholders.find((sh) => sh.characterId === myCharacterId)
    : undefined;
  const myShares = myHolding?.shares ?? 0;
  const canTrade = !corporation.isPrivate || isCeo;
  const canSeeMarket = canTrade || !!corporation.viewerIsControllingParentCeo;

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

  const leverageRating = creditStanding.rating;
  const perTurn = (daily: number) => scaleMoney(daily, "turn");
  const retainedPerTurn = basis ? perTurn(basis.retained) : null;
  const runwayTurns =
    retainedPerTurn != null && retainedPerTurn < 0 && corporation.liquidCapital > 0
      ? corporation.liquidCapital / -retainedPerTurn
      : null;
  const cashAccent = !financials
    ? undefined
    : corporation.liquidCapital < 0
      ? ("error" as const)
      : runwayTurns != null && runwayTurns < RUNWAY_WARN_TURNS
        ? ("warning" as const)
        : undefined;

  const hasQualityDetails =
    corporation.averageQualityPillars != null || corporation.averageQualityChange != null;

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
        {financials?.dividendPerShare && (
          <div className="mt-3 space-y-1 border-t border-card-border/60 pt-2 text-body-sm text-muted">
            <div>
              Dividend per share:{" "}
              <span className="text-foreground">
                {fmtPrice(perTurn(financials.dividendPerShare.indicativePerDay))}
              </span>{" "}
              per turn at the current rate
              {(() => {
                const yieldPct = yieldFromPayoutPool({
                  payoutPoolPerTurn: perTurn(financials.dividendPerShare.indicativePerDay),
                  totalShares: financials.dividendPerShare.denominator,
                  sharePrice: corporation.sharePrice,
                });
                if (yieldPct == null || yieldPct <= 0) return null;
                return <span className="text-muted"> ({(yieldPct * 100).toFixed(2)}% yield)</span>;
              })()}
            </div>
            {financials.dividendPerShare.lastTurnPerDay > 0 && (
              <div>
                Last payout:{" "}
                <span className="text-foreground">
                  {fmtPrice(perTurn(financials.dividendPerShare.lastTurnPerDay))}
                </span>{" "}
                per share
              </div>
            )}
            <div>
              Next board election:{" "}
              <span className="text-foreground">
                {corporation.nextBoardElectionTurn != null
                  ? `turn T${corporation.nextBoardElectionTurn}`
                  : "none scheduled"}
              </span>
            </div>
          </div>
        )}
      </LedgerTicket>
    ) : null;

  const periodControl = (
    <Segmented
      ariaLabel="Money period"
      options={PERIOD_OPTIONS}
      value={periodView}
      onChange={onPeriodViewChange}
    />
  );

  const votesPanel =
    openVotes.length > 0 ? (
      <CollapsibleSection title="Shareholder votes" summary={`${openVotes.length} open`}>
        <DenseSection
          title="Open shareholder votes"
          actions={<SmallButton onClick={() => onTabChange("shares")}>Vote</SmallButton>}
        >
          <VoteDocket votes={openVotes} currentTurn={corporation.currentTurn} />
        </DenseSection>
      </CollapsibleSection>
    ) : null;

  const operationsPanel = (
    <CollapsibleSection
      title="Operations"
      summary={
        physical?.settledSalesShare != null
          ? `${Math.round(physical.settledSalesShare * 100)}% sold externally`
          : `Marketing ${formatMarketingStrength(corporation.marketingStrength)}`
      }
    >
      <DenseSection title="Operations" meta="next turn delta">
        <KVList>
          <KVRow
            label="Marketing strength"
            value={formatMarketingStrength(corporation.marketingStrength)}
            hint={compactDeltaHint(corporation.marketingStrengthGrowth)}
            title={strengthTitle(
              "Marketing strength",
              corporation.marketingStrengthGrowth,
              corporation.lastTurnStrengthChange?.marketing
            )}
          />
          <KVRow
            label="Logistics"
            value={formatMarketingStrength(corporation.logisticsStrength)}
            hint={logisticsCapHint(
              corporation.logisticsStrengthNetChange,
              corporation.logisticsStrength
            )}
            title={strengthTitle(
              "Logistics",
              corporation.logisticsStrengthNetChange,
              corporation.lastTurnStrengthChange?.logistics
            )}
          />
          <KVRow
            label="R&D score"
            value={formatMarketingStrength(corporation.rdScore)}
            hint={compactDeltaHint(corporation.rdScoreNetChange)}
            title={strengthTitle(
              "R&D score",
              corporation.rdScoreNetChange,
              corporation.lastTurnStrengthChange?.rd
            )}
          />
          {brand && <KVRow label="Brand loyalty" value={brand} mono={false} />}
          {(corporation.managementOverheadPp ?? 0) > 0 && (
            <KVRow
              label="Management overhead"
              value={`${(corporation.managementOverheadPp ?? 0).toFixed(1)} pts`}
              title="Margin overhead across the group. Grows with every plant the whole group runs, subsidiaries included."
            />
          )}
          {corporation.averageQuality != null && (
            <div>
              <KVRow
                label={
                  <span className="inline-flex items-center gap-1.5">
                    <Link
                      href="/wiki/output-quality"
                      className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                      title="How quality is built from research, inputs, wages and operations"
                    >
                      Average quality
                    </Link>
                    {hasQualityDetails && (
                      <button
                        type="button"
                        aria-expanded={pillarsOpen}
                        onClick={() => setPillarsOpen((v) => !v)}
                        className="rounded border border-card-border px-1 text-body-sm text-muted hover:text-foreground"
                      >
                        {pillarsOpen ? "hide" : "pillars"}
                      </button>
                    )}
                  </span>
                }
                mark={<Meter pct={corporation.averageQuality} className="w-10" />}
                value={`${Math.round(corporation.averageQuality)} / 100`}
              />
              {pillarsOpen && (
                <QualityPillarsBreakdown
                  pillarsView={corporation.averageQualityPillars}
                  change={corporation.averageQualityChange}
                />
              )}
            </div>
          )}
          {physical && (
            <>
              <KVRow
                label="Plants"
                value={totalPlants.toLocaleString("en-US")}
                hint={runningShare != null ? `${Math.round(runningShare * 100)}% run` : undefined}
                title={`${totalPlants.toLocaleString("en-US")} facilities · ${formatUnits(physical.capacityUnits)} ${CAPACITY_UNIT_LABEL}`}
              />
              {(() => {
                const ext = physical.settledSalesShare;
                const own = physical.ownSiteShare ?? 0;
                const placed = ext != null ? Math.min(1, ext + own) : null;
                const hasOwn = ext != null && own > 0.005;
                const extPct = ext != null ? Math.round(ext * 100) : 0;
                const ownPct = ext != null ? Math.min(100 - extPct, Math.round(own * 100)) : 0;
                return (
                  <KVRow
                    label={hasOwn ? "Output placed" : "External sales"}
                    title={[
                      hasOwn
                        ? `${Math.round(placed! * 100)}% of offered output placed (${extPct}% sold externally, ${ownPct}% sent to your own sites).`
                        : "External sales divided by offered units on the last settled turn.",
                      physical.buildingSectorCount > 0
                        ? `${physical.buildingSectorCount} sectors building plants.`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    mark={
                      placed != null ? <Meter pct={placed * 100} className="w-10" /> : undefined
                    }
                    value={placed != null ? `${Math.round(placed * 100)}%` : "n/a"}
                    hint={
                      hasOwn
                        ? extPct === 0
                          ? "100% own"
                          : `${extPct}% sold · ${ownPct}% own`
                        : undefined
                    }
                  />
                );
              })()}
            </>
          )}
        </KVList>
      </DenseSection>
    </CollapsibleSection>
  );

  const secondaryCount = (ownershipSlices.length > 0 ? 1 : 0) + (votesPanel ? 1 : 0) + 1;
  const structureMultiCol = financials != null && secondaryCount === 1;
  const ownershipLayout = financials != null && secondaryCount >= 3 ? "stack" : "row";

  const ownershipPanel =
    ownershipSlices.length > 0 ? (
      <CollapsibleSection title="Ownership" summary={`${holderCount} holders`}>
        <DenseSection
          title="Ownership"
          meta={`${holderCount}`}
          actions={<SmallButton onClick={() => onTabChange("shares")}>All</SmallButton>}
        >
          <OwnershipRing
            slices={ownershipSlices}
            holderCount={holderCount}
            layout={ownershipLayout}
          />
        </DenseSection>
      </CollapsibleSection>
    ) : null;

  const structurePanel = (
    <CollapsibleSection title="Structure" summary={corporation.legalStructureLabel ?? undefined}>
      <DenseSection title="Structure">
        <KVList className={structureMultiCol ? "grid gap-x-8 sm:grid-cols-2" : undefined}>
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
          <KVRow label="Headquarters" value={corporation.headquartersStateName} mono={false} />
          {corporation.parentCorporation && (
            <KVRow
              mono={false}
              label={corporation.isFormalizedSubsidiary ? "Parent" : "Controlling shareholder"}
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
          <ConductRows conduct={corporation.conduct} licenceActions={corporation.licenceActions} />
          <KVRow label="Founded" value={<GameMonthTime value={corporation.createdAt} />} />
        </KVList>
      </DenseSection>
    </CollapsibleSection>
  );

  return (
    <div className="space-y-6">
      {financials ? (
        <>
          <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0 space-y-6">
              <TransitionReviewCard corpId={corpId} sectors={sectors} isCeo={isCeo} />
              <SectorHealthAlert
                corpId={corpId}
                sectors={sectors}
                isCeo={isCeo}
                fogged={fogged}
                periodView={periodView}
                onTabChange={onTabChange}
                fmt={fmt}
              />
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
            </div>

            <aside className="min-w-0 space-y-6">
              {positionSection}
              {operationsPanel}
            </aside>
          </div>

          <div
            data-testid="overview-secondary-grid"
            className={
              secondaryCount >= 3
                ? "grid gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-3"
                : secondaryCount === 2
                  ? "grid gap-x-8 gap-y-6 md:grid-cols-2"
                  : undefined
            }
          >
            {ownershipPanel}
            {structurePanel}
            {votesPanel}
          </div>
        </>
      ) : (
        <div className="space-y-6">
          <TransitionReviewCard corpId={corpId} sectors={sectors} isCeo={isCeo} />
          <p className="border-y border-card-border py-2 text-body-sm text-muted">
            Privately held. Revenue, cash and the books are disclosed to the CEO only.
          </p>
          <div className="grid gap-x-8 gap-y-6 md:grid-cols-2" data-testid="private-overview-grid">
            {positionSection}
            {operationsPanel}
            {ownershipPanel}
            {structurePanel}
            {votesPanel}
          </div>
        </div>
      )}

      <QuarterlyReportPanel
        corporationId={corpId}
        isCeo={isCeo}
        liquidCurrencyCode={corporation.liquidCurrencyCode}
        countryId={corporation.countryId}
      />

      {/* Full-width sectors table avoids desktop sideways scroll and the empty void below the sidebar. */}
      <DenseSection
        title="Sectors"
        meta={`${sectors.length} in ${stateCount} ${stateCount === 1 ? "region" : "regions"}`}
        actions={
          <>
            <CorpEconomicModelBadge countryId={corporation.countryId} sectorType={primaryType} />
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
  );
}
