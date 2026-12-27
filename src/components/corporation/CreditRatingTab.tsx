"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { DenseSection, KVList, KVRow, TableScroll, Td, Th } from "./dense/DenseKit";
import { DenseLineChart } from "./dense/DenseLineChart";
import { RatingScale } from "./ledger/RatingScale";
import { ProportionBar } from "./ledger/ProportionBar";
import { INDEX_INCLUSION_THRESHOLD } from "@/lib/corporations/indexOwnership";
import { useCurrency } from "@/contexts/CurrencyContext";
import {
  CORPORATE_BOND_SPREAD_PREMIUM,
  CREDIT_RATING_THRESHOLDS,
  CREDIT_RATING_WEIGHTS,
  calculateCreditScore,
  deflationCreditSpreadPct,
  getBondCouponRate,
  MAX_BOND_ISSUANCE_FRACTION,
  MIN_BOND_ISSUANCE_PER_ISSUE,
  CORPORATE_CREDIT_MATURITY_HORIZON_TURNS,
} from "@/lib/constants/bonds";
import { weightedComponentComposite } from "@/lib/corporations/creditStanding";
import { assessMaturityLiquidity } from "@/lib/bonds/rules/maturityLiquidity";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  CREDIT_RATING_SPREADS,
  CREDIT_RATINGS,
  type CreditRating,
} from "@/lib/db/types/centralBank";
import type {
  BondInfo,
  CorporationDetail,
  CorpHistoryPoint,
  CreditRatingData,
} from "./CorporationPageTypes";

interface CreditPeerStatsResponse {
  countryId: string;
  sectorType: string;
  you: { composite: number | null; rating: string | null };
  countryPeers: {
    n: number;
    avgComposite: number;
    avgNewIssueCouponPct: number;
  } | null;
  sectorPeers: {
    n: number;
    avgComposite: number;
    avgNewIssueCouponPct: number;
  } | null;
}

interface CreditRatingTabProps {
  bondInfo: BondInfo | null;
  bondLoading: boolean;
  corporation: CorporationDetail;
  corpId: string;
  modViewEnabled?: boolean;
  /** When the bonds/issuance section renders above this panel (CEO view), the
   *  jump links point up instead of down. */
  bondsAbove?: boolean;
}

const COMPONENT_COPY: Record<keyof typeof CREDIT_RATING_WEIGHTS, { label: string; hint: string }> =
  {
    debtToEquity: {
      label: "Debt vs what you own",
      hint: "Owe less compared to what the company is worth and you score higher.",
    },
    interestCoverage: {
      label: "Can profits cover the interest?",
      hint: "Whether last year's income was enough to pay a year of bond interest.",
    },
    profitability: {
      label: "Profit earned per unit owned",
      hint: "How much profit the company made for every unit of value it holds.",
    },
    liquidity: {
      label: "Cash cushion",
      hint: "Cash against annual interest and estimated coverage of bond repayments in the next half game year.",
    },
  };

function tierScoreRangeLabel(tierIndex: number): string {
  const min = CREDIT_RATING_THRESHOLDS[tierIndex][0];
  if (tierIndex === 0) return `≥${min}`;
  const prevMin = CREDIT_RATING_THRESHOLDS[tierIndex - 1][0];
  return `${min}-${prevMin - 1}`;
}

function improvementHint(
  compositeScore: number,
  rating: string,
  penaltyActive: boolean
): string | null {
  if (penaltyActive) {
    return "A default penalty holds the rating at CCC until it expires. Improving the scores below still helps once that floor lifts.";
  }
  const idx = CREDIT_RATINGS.indexOf(rating as CreditRating);
  if (idx <= 0) return null;
  const better = CREDIT_RATINGS[idx - 1];
  const threshold = CREDIT_RATING_THRESHOLDS.find(([, g]) => g === better)?.[0];
  if (threshold == null) return null;
  const need = threshold - compositeScore;
  if (need <= 0) return null;
  return `Roughly ${need} more composite point${need === 1 ? "" : "s"} to reach ${better} (threshold ${threshold}).`;
}

/** One line of the peer comparison: composite on its 0 to 100 scale, then coupon. */
function PeerRow({
  label,
  you = false,
  n,
  composite,
  coupon,
}: {
  label: string;
  you?: boolean;
  n: number | null;
  composite: number | null | undefined;
  coupon: number | null | undefined;
}) {
  return (
    <tr className={you ? "bg-card-elevated/60 font-semibold" : undefined}>
      <Td className={you ? "text-foreground" : "text-muted"}>{label}</Td>
      <Td align="right">{you ? "" : (n ?? "n/a")}</Td>
      <Td align="right">
        {isFiniteNumber(composite) ? (
          <span className="inline-flex items-center justify-end gap-2">
            <ProportionBar
              pct={composite}
              tone={you ? "info" : "muted"}
              className="hidden w-8 sm:block"
            />
            {composite}
          </span>
        ) : (
          "n/a"
        )}
      </Td>
      <Td align="right">{isFiniteNumber(coupon) ? `${coupon.toFixed(2)}%` : "n/a"}</Td>
    </tr>
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasCreditRatingDetails(
  creditRating: CreditRatingData
): creditRating is CreditRatingData & {
  compositeScore: number;
  components: NonNullable<CreditRatingData["components"]>;
} {
  return (
    isFiniteNumber(creditRating.compositeScore) &&
    creditRating.components != null &&
    Object.values(creditRating.components).length === 4 &&
    Object.values(creditRating.components).every(isFiniteNumber)
  );
}

function CreditCompositeChart({ points }: { points: CorpHistoryPoint[] }) {
  const creditPts = points.filter(
    (p): p is CorpHistoryPoint & { creditComposite: number } =>
      typeof p.creditComposite === "number"
  );
  if (creditPts.length < 2) {
    return (
      <p className="py-2 text-body-sm text-muted">
        Composite history appears after at least two hourly turns with credit snapshots saved.
      </p>
    );
  }
  return (
    <DenseLineChart
      turns={creditPts.map((p) => p.turn)}
      series={[
        {
          label: "Composite",
          values: creditPts.map((p) => p.creditComposite),
          tone: "text-foreground",
        },
      ]}
      domain={[0, 100]}
      height={180}
      formatTick={(v) => v.toFixed(0)}
      ariaLabel="Composite credit score over time"
      tooltip={(i) => (
        <div className="font-mono tabular-nums text-foreground">
          {creditPts[i].creditComposite}/100
          {creditPts[i].creditRating ? ` ${creditPts[i].creditRating}` : ""}
        </div>
      )}
    />
  );
}

function WhatIfDebtPanel({
  bondInfo,
  corporation,
}: {
  bondInfo: BondInfo;
  corporation: CorporationDetail;
}) {
  const { formatAmount, toInternalFrom } = useCurrency();
  const [debtDelta, setDebtDelta] = useState(0);

  // corporation.liquidCapital is denominated in corporation.liquidCurrencyCode
  // (native), but creditDiagnostics.totalEquity / bondInfo.totalDebt / coupon
  // obligations are all anchor-denominated (server uses liquidCapitalAnchor in
  // computeCorporateCreditAtTurn). Convert once to anchor so this panel's math
  // (npv, newEquity, the slider bounds) operates in a single unit.
  const liqAnchor = toInternalFrom(
    corporation.liquidCapital,
    corporation.liquidCurrencyCode as Parameters<typeof toInternalFrom>[1]
  );

  const debtSliderBounds = useMemo(() => {
    if (!bondInfo.creditDiagnostics) return { min: 0, max: 0 };
    // Ceiling the POST enforces. Modelling a raise the panel would refuse is worse than not modelling it.
    if (bondInfo.maxAllowedIssuance !== undefined) {
      return { min: -bondInfo.totalDebt, max: Math.max(0, bondInfo.maxAllowedIssuance) };
    }
    // Fallback for a response from an older deploy.
    const maxIssue = Math.max(
      0,
      bondInfo.creditDiagnostics.totalEquity * MAX_BOND_ISSUANCE_FRACTION - bondInfo.totalDebt
    );
    const perIssuanceCap = bondInfo.maxPerIssuance ?? MIN_BOND_ISSUANCE_PER_ISSUE;
    return { min: -bondInfo.totalDebt, max: Math.min(perIssuanceCap, maxIssue) };
  }, [bondInfo]);

  const clampedDebtDelta = Math.min(
    debtSliderBounds.max,
    Math.max(debtSliderBounds.min, debtDelta)
  );

  const whatIf = useMemo(() => {
    if (!bondInfo.creditDiagnostics || !bondInfo.creditRating) return null;
    const cd = bondInfo.creditDiagnostics;
    const liq = liqAnchor;
    const npv = cd.totalEquity - liq;
    const totalDebt = bondInfo.totalDebt;
    const annualCoupon = cd.annualCouponObligations;
    const eff = bondInfo.creditRating.effectiveCouponRate;
    if (!isFiniteNumber(eff) || !isFiniteNumber(bondInfo.creditRating.primeRate)) return null;
    const d = clampedDebtDelta;
    const newDebt = Math.max(0, totalDebt + d);
    const newLiquid = liq + d;
    const newAnnual =
      totalDebt > 0
        ? annualCoupon * (newDebt / totalDebt)
        : newDebt > 0
          ? newDebt * (eff / 100)
          : 0;
    const newEquity = newLiquid + npv;
    const penalty = bondInfo.bondDefaultCreditPenalty?.active ?? false;
    const repaymentScale = totalDebt > 0 && d < 0 ? newDebt / totalDebt : 1;
    if (
      !Number.isSafeInteger(bondInfo.currentTurn) ||
      !isFiniteNumber(newLiquid) ||
      !isFiniteNumber(cd.annualIncome) ||
      !isFiniteNumber(newAnnual)
    ) {
      return null;
    }
    const obligations = bondInfo.bonds.map((bond) => ({
      principalAnchor:
        (bond.totalIssuedAnchor ??
          toInternalFrom(
            bond.totalIssued,
            bond.currencyCode as Parameters<typeof toInternalFrom>[1]
          )) * repaymentScale,
      maturityTurn: bond.maturityTurn,
      matured: bond.matured,
      defaulted: bond.defaulted,
    }));
    if (
      obligations.some(
        (o) =>
          !o.matured &&
          !o.defaulted &&
          (!Number.isSafeInteger(o.maturityTurn) ||
            !isFiniteNumber(o.principalAnchor) ||
            o.principalAnchor < 0)
      )
    ) {
      return null;
    }
    const maturity = assessMaturityLiquidity({
      obligations,
      liquidCapitalAnchor: newLiquid,
      incomePerTurn: cd.annualIncome / TURNS_PER_YEAR,
      annualCouponObligations: newAnnual,
      currentTurn: bondInfo.currentTurn,
      horizonTurns: CORPORATE_CREDIT_MATURITY_HORIZON_TURNS,
      turnsPerYear: TURNS_PER_YEAR,
    });
    return calculateCreditScore(newLiquid, newDebt, cd.annualIncome, newAnnual, newEquity, {
      bondDefaultCreditPenaltyActive: penalty,
      nearTermLiquidityScore: maturity.liquidityScore ?? undefined,
      insiderConcentrationPenalty: corporation.insiderConcentrationActive === true,
      indexInclusionUpgrade: corporation.indexInclusionActive === true,
    });
  }, [
    bondInfo,
    liqAnchor,
    clampedDebtDelta,
    toInternalFrom,
    corporation.insiderConcentrationActive,
    corporation.indexInclusionActive,
  ]);

  const canSlideDebt = debtSliderBounds.max > debtSliderBounds.min;
  if (!bondInfo.creditDiagnostics || !whatIf) return null;

  return (
    <DenseSection title="What-if debt" meta="simplified, ignores issuance fees">
      <div className="space-y-2 py-1">
        <p className="text-body-sm text-muted">
          Raise or repay face value at your current average coupon. Cash moves one for one with the
          debt. Repayments are spread proportionally across existing bonds; estimated future income
          stays fixed.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="credit-debt-delta" className="text-body-sm text-muted">
            Change in debt
          </label>
          <span className="font-mono text-body-sm tabular-nums text-foreground">
            {clampedDebtDelta >= 0 ? "+" : ""}
            {formatAmount(clampedDebtDelta)}
          </span>
        </div>
        {canSlideDebt ? (
          <input
            id="credit-debt-delta"
            type="range"
            min={debtSliderBounds.min}
            max={debtSliderBounds.max}
            step={100_000}
            value={clampedDebtDelta}
            onChange={(e) => setDebtDelta(Number(e.target.value))}
            className="w-full accent-primary"
          />
        ) : (
          <p className="text-body-sm text-muted">
            No range to explore: no debt to repay and no room to issue more, or debt is at the cap.
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-2 font-mono text-body-sm tabular-nums text-muted">
          <span>Repay up to {formatAmount(bondInfo.totalDebt)}</span>
          <span>
            Issue up to {formatAmount(debtSliderBounds.max)} (
            {bondInfo.issuanceLimitedBy === "exitEquity"
              ? "what you could realize by selling up"
              : bondInfo.issuanceLimitedBy === "perIssuance"
                ? "per-issuance cap"
                : "equity headroom"}
            )
          </span>
        </div>
        <KVList>
          <KVRow label="Simulated rating" value={whatIf.rating} />
          <KVRow
            label="Simulated composite"
            value={`${whatIf.compositeScore}/100`}
            hint="today's figures, before the turn's smoothing"
          />
          <KVRow
            label="New-issue coupon (2 years)"
            value={
              isFiniteNumber(bondInfo.creditRating.primeRate)
                ? `${getBondCouponRate(
                    bondInfo.creditRating.primeRate,
                    whatIf.rating,
                    96,
                    bondInfo.creditRating.expectedInflation
                  ).toFixed(2)}%`
                : "n/a"
            }
          />
        </KVList>
      </div>
    </DenseSection>
  );
}

export default function CreditRatingTab({
  bondInfo,
  bondLoading,
  corporation,
  corpId,
  modViewEnabled = false,
  bondsAbove = false,
}: CreditRatingTabProps) {
  const bondsArrow = bondsAbove ? "↑" : "↓";
  const { formatAmount, toInternalFrom } = useCurrency();
  const [history, setHistory] = useState<CorpHistoryPoint[]>([]);

  // liquidCapital is stored in the corp's native currency; convert to anchor
  // so formatAmount renders it consistently with bondInfo.totalDebt / equity.
  const liquidCapitalAnchor = toInternalFrom(
    corporation.liquidCapital,
    corporation.liquidCurrencyCode as Parameters<typeof toInternalFrom>[1]
  );
  const [peerStats, setPeerStats] = useState<CreditPeerStatsResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const historyUrl = modViewEnabled
          ? `/api/corporations/${corpId}/history?modView=1`
          : `/api/corporations/${corpId}/history`;
        const [hRes, pRes] = await Promise.all([
          fetch(historyUrl),
          fetch(`/api/corporations/${corpId}/credit-peer-stats`),
        ]);
        if (cancelled) return;
        if (hRes.ok) {
          const j = await hRes.json();
          setHistory(Array.isArray(j.history) ? j.history : []);
        }
        if (pRes.ok) {
          setPeerStats(await pRes.json());
        }
      } catch {
        // ignore
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [corpId, modViewEnabled]);

  if (bondLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (!bondInfo?.creditRating || !hasCreditRatingDetails(bondInfo.creditRating)) {
    return (
      <p className="border-y border-card-border py-2 text-body-sm text-muted">
        Credit rating data not available.{" "}
        <a href="#corp-bonds" className="text-foreground underline underline-offset-2">
          Bonds {bondsArrow}
        </a>
      </p>
    );
  }

  const cr = bondInfo.creditRating;
  const cd = bondInfo.creditDiagnostics;
  const componentComposite = weightedComponentComposite(cr.components, CREDIT_RATING_WEIGHTS);
  const currentSpread = CREDIT_RATING_SPREADS[cr.rating as CreditRating];
  const deflationSpread =
    isFiniteNumber(cr.deflationCreditSpreadPct) && cr.deflationCreditSpreadPct > 0
      ? cr.deflationCreditSpreadPct
      : deflationCreditSpreadPct(cr.expectedInflation);
  const couponHint =
    isFiniteNumber(cr.primeRate) && isFiniteNumber(currentSpread)
      ? deflationSpread > 0
        ? `prime ${cr.primeRate.toFixed(2)} + ${currentSpread.toFixed(2)} + ${CORPORATE_BOND_SPREAD_PREMIUM.toFixed(2)} + ${deflationSpread.toFixed(2)} deflation`
        : `prime ${cr.primeRate.toFixed(2)} + ${currentSpread.toFixed(2)} + ${CORPORATE_BOND_SPREAD_PREMIUM.toFixed(2)}`
      : undefined;
  const hint =
    improvementHint(
      cr.compositeScore,
      cr.rating,
      Boolean(bondInfo.bondDefaultCreditPenalty?.active)
    ) ??
    (CREDIT_RATINGS.indexOf(cr.rating as CreditRating) === 0 ? "At the top published tier." : null);

  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 space-y-6">
        {bondInfo.bondDefaultCreditPenalty?.active && (
          <p role="status" className="border-y border-error/40 py-2 text-body-sm text-foreground">
            <span className="font-semibold text-error">Default penalty.</span> The rating is held at
            CCC after a bond default
            {bondInfo.bondDefaultCreditPenalty.untilTurn != null
              ? ` until turn ${bondInfo.bondDefaultCreditPenalty.untilTurn}`
              : ""}
            .
          </p>
        )}

        <DenseSection
          title="Leverage rating"
          meta="debt load and coverage, recalculated each turn"
          actions={
            <a
              href="#corp-bonds"
              className="text-body-sm text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
            >
              Bonds and issuance {bondsArrow}
            </a>
          }
        >
          <div className="grid gap-x-8 sm:grid-cols-2">
            <KVList>
              <KVRow
                label="Rating"
                value={
                  <span
                    className={
                      cr.compositeScore >= 70
                        ? "text-success"
                        : cr.compositeScore >= 40
                          ? "text-warning"
                          : "text-error"
                    }
                  >
                    {cr.rating}
                  </span>
                }
              />
              <KVRow
                label="Composite"
                value={`${cr.compositeScore}/100`}
                hint={
                  componentComposite !== cr.compositeScore
                    ? `components below add up to ${componentComposite} today; the turn blends 75% of that with 25% of last turn's score`
                    : undefined
                }
                title={`Built from ${Math.round(CREDIT_RATING_WEIGHTS.debtToEquity * 100)}% debt, ${Math.round(CREDIT_RATING_WEIGHTS.interestCoverage * 100)}% interest cover, ${Math.round(CREDIT_RATING_WEIGHTS.profitability * 100)}% profit and ${Math.round(CREDIT_RATING_WEIGHTS.liquidity * 100)}% cash.`}
              />
            </KVList>
            <KVList>
              <KVRow
                label="Coupon on new issues (2 years)"
                value={
                  isFiniteNumber(cr.effectiveCouponRate)
                    ? `${cr.effectiveCouponRate.toFixed(2)}%`
                    : "n/a"
                }
                hint={couponHint}
                title={
                  deflationSpread > 0
                    ? "Prime, plus your tier's spread, plus the corporate premium, plus the deflation credit spread."
                    : "Prime, plus your tier's spread, plus the corporate premium."
                }
              />
              {corporation.indexOwnershipPercent != null &&
                corporation.indexOwnershipPercent > 0 && (
                  <KVRow
                    label="Index funds hold"
                    value={`${corporation.indexOwnershipPercent}%`}
                    hint={
                      corporation.indexInclusionActive
                        ? "one-notch upgrade"
                        : `${Math.round(INDEX_INCLUSION_THRESHOLD * 100)}% earns a notch`
                    }
                  />
                )}
              {corporation.insiderConcentrationActive && (
                <KVRow
                  label="Founder concentration"
                  value="one-notch downgrade"
                  mono={false}
                  hint="the CEO holds over 65% of the shares; selling below that removes it"
                />
              )}
            </KVList>
          </div>
          <div className="pb-1 pt-3">
            <RatingScale rating={cr.rating} />
          </div>
          {hint && <p className="pt-1.5 text-body-sm text-muted">{hint}</p>}
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>Component</Th>
                  <Th align="right">Weight</Th>
                  <Th align="right">Score</Th>
                  <Th className="hidden sm:table-cell">Basis</Th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(CREDIT_RATING_WEIGHTS) as (keyof typeof CREDIT_RATING_WEIGHTS)[]).map(
                  (key) => {
                    const value = cr.components[key];
                    const copy = COMPONENT_COPY[key];
                    const detail =
                      key === "debtToEquity"
                        ? cd?.debtToEquityRatio != null
                          ? `${cd.debtToEquityRatio.toFixed(2)}x debt to equity`
                          : null
                        : key === "interestCoverage"
                          ? cd?.interestCoverageRatio != null
                            ? `${cd.interestCoverageRatio.toFixed(1)}x income over coupons`
                            : cd && cd.annualCouponObligations <= 0
                              ? "No coupon burden"
                              : null
                          : key === "profitability"
                            ? cd && cd.totalEquity > 0
                              ? `${((cd.annualIncome / cd.totalEquity) * 100).toFixed(1)}% return on equity`
                              : null
                            : `${formatAmount(liquidCapitalAnchor)} cash on hand`;
                    return (
                      <tr key={key}>
                        <Td className="text-foreground" title={copy.hint}>
                          {copy.label}
                        </Td>
                        <Td align="right" className="text-muted">
                          {Math.round(CREDIT_RATING_WEIGHTS[key] * 100)}%
                        </Td>
                        <Td align="right">
                          <span className="inline-flex items-center gap-2">
                            {value}
                            <span
                              aria-hidden
                              className="hidden h-1 w-12 overflow-hidden rounded-sm bg-card-elevated sm:inline-block"
                            >
                              <span
                                className="block h-full bg-foreground/60"
                                style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
                              />
                            </span>
                          </span>
                        </Td>
                        <Td className="hidden text-body-sm text-muted sm:table-cell">
                          {detail ?? ""}
                        </Td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        </DenseSection>

        {cr.couponRatesByDuration && (
          <DenseSection title="Coupon by maturity" meta={`at ${cr.rating}`}>
            <div className="overflow-x-auto">
              <table className="w-full max-w-md border-collapse">
                <thead>
                  <tr>
                    <Th>Maturity</Th>
                    <Th align="right">Turns</Th>
                    <Th align="right">Coupon</Th>
                  </tr>
                </thead>
                <tbody>
                  {([96, 240, 336] as const).map((turns) => (
                    <tr key={turns}>
                      <Td className="text-foreground">{Math.round(turns / 48)} years</Td>
                      <Td align="right" className="text-muted">
                        {turns}
                      </Td>
                      <Td align="right">
                        {(() => {
                          const rate = cr.couponRatesByDuration?.[turns] ?? cr.effectiveCouponRate;
                          return isFiniteNumber(rate) ? `${rate.toFixed(2)}%` : "n/a";
                        })()}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DenseSection>
        )}

        <DenseSection title="History" meta="end-of-turn composite">
          <p className="py-1 text-body-sm text-muted">
            Tier changes also go out on the{" "}
            <Link href="/news" className="text-foreground underline underline-offset-2">
              wire
            </Link>{" "}
            and in your notifications.
          </p>
          <CreditCompositeChart points={history} />
        </DenseSection>

        {cd && (
          <WhatIfDebtPanel
            key={`whatif-${bondInfo.totalDebt}-${cd.totalEquity}`}
            bondInfo={bondInfo}
            corporation={corporation}
          />
        )}
      </div>

      <aside className="min-w-0 space-y-6">
        <DenseSection title="Balance sheet context">
          <KVList>
            <KVRow label="Outstanding debt" value={formatAmount(bondInfo.totalDebt)} />
            <KVRow label="Liquid capital" value={formatAmount(liquidCapitalAnchor)} />
            <KVRow
              label="Active bond issues"
              value={bondInfo.bonds.filter((b) => !b.matured && !b.defaulted).length}
            />
            {cd && (
              <>
                <KVRow
                  label="Equity used for score"
                  value={formatAmount(cd.totalEquity)}
                  title="Cash plus the estimated worth of working sectors and builds in progress, less arrears. This is not the balance sheet's book value, which counts assets at cost less debt."
                />
                <KVRow
                  label="Annual sector income (est.)"
                  value={formatAmount(cd.annualIncome)}
                  title="What your sectors earn per turn after their own running costs, times turns per year. It leaves out company-wide costs, so it is higher than the operating income on the CEO Office. Before tax and dividends."
                />
                <KVRow label="Annual coupons" value={formatAmount(cd.annualCouponObligations)} />
                <KVRow
                  label="Debt to equity"
                  value={cd.debtToEquityRatio != null ? cd.debtToEquityRatio.toFixed(2) : "n/a"}
                />
                <KVRow
                  label="Coverage"
                  value={
                    cd.interestCoverageRatio != null
                      ? `${cd.interestCoverageRatio.toFixed(2)}x`
                      : cd.annualCouponObligations <= 0
                        ? "No coupons"
                        : "n/a"
                  }
                  title="Estimated annual income over annual coupons."
                />
              </>
            )}
          </KVList>
        </DenseSection>

        {peerStats && (
          <DenseSection title="Peers" meta="rated corporations">
            {/* The sidebar is about 320px wide: short headers keep the table inside
                it, and the scroll wrapper catches anything narrower. */}
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th />
                    <Th align="right" title="Rated corporations in the average">
                      Peers
                    </Th>
                    <Th align="right">Composite</Th>
                    <Th align="right" title="Average coupon on new bond issues">
                      Coupon
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  <PeerRow
                    label="You"
                    you
                    n={null}
                    composite={peerStats.you.composite ?? cr.compositeScore}
                    coupon={cr.effectiveCouponRate}
                  />
                  <PeerRow
                    label="Country average"
                    n={peerStats.countryPeers?.n ?? null}
                    composite={peerStats.countryPeers?.avgComposite}
                    coupon={peerStats.countryPeers?.avgNewIssueCouponPct}
                  />
                  <PeerRow
                    label="Sector average"
                    n={peerStats.sectorPeers?.n ?? null}
                    composite={peerStats.sectorPeers?.avgComposite}
                    coupon={peerStats.sectorPeers?.avgNewIssueCouponPct}
                  />
                </tbody>
              </table>
            </TableScroll>
            {isFiniteNumber(peerStats.you.composite) &&
              isFiniteNumber(peerStats.countryPeers?.avgComposite) && (
                <p className="pt-1.5 text-body-sm text-muted">
                  You are{" "}
                  <span className="font-mono text-foreground">
                    {(peerStats.you.composite - peerStats.countryPeers.avgComposite).toFixed(1)}
                  </span>{" "}
                  points from the country average.
                </p>
              )}
          </DenseSection>
        )}

        <DenseSection title="Rating scale" meta="coupon add-on over prime">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th>Rating</Th>
                  <Th align="right">Composite</Th>
                  <Th align="right">Add-on</Th>
                </tr>
              </thead>
              <tbody>
                {CREDIT_RATING_THRESHOLDS.map(([, grade], i) => {
                  const current = grade === cr.rating;
                  return (
                    <tr
                      key={grade}
                      className={current ? "bg-card-elevated/60 font-semibold" : undefined}
                    >
                      <Td className={current ? "text-foreground" : "text-muted"}>
                        {grade}
                        {current && (
                          <span className="ml-1.5 text-body-sm font-normal text-muted">you</span>
                        )}
                      </Td>
                      <Td align="right" className={current ? "text-foreground" : "text-muted"}>
                        {tierScoreRangeLabel(i)}
                      </Td>
                      <Td align="right" className={current ? "text-foreground" : "text-muted"}>
                        +{(CREDIT_RATING_SPREADS[grade] + CORPORATE_BOND_SPREAD_PREMIUM).toFixed(1)}
                        %
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </DenseSection>
      </aside>
    </div>
  );
}
