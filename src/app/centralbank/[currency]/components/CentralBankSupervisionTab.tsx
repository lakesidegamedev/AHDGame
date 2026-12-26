"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  formatPercent,
  formatPercentDelta,
  formatPercentagePoints,
  formatScore,
} from "@/lib/ui/numbers";
import { formatBankMoney } from "@/components/banking/formatBankMoney";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  RESERVE_REQUIREMENT_MAX,
  RESERVE_REQUIREMENT_MIN,
} from "@/lib/banking/rules/reserveBounds";
import { computeReserveRequirementMacroEffect } from "@/lib/moneySupply/rules/reserveMultiplier";
import type {
  SupervisoryOrder,
  SupervisoryStressTestResult,
} from "@/lib/banking/rules/supervision";
import type { PolicyToolsSnapshot } from "./centralBankTypes";
import { CB_TH, CentralBankFigure, CentralBankRow, CentralBankSection } from "./CentralBankSection";
import { StandingFacilitiesEditor, type PolicyCorridorsView } from "./StandingFacilitiesEditor";
import { BankSupervisionDrawer } from "./BankSupervisionDrawer";

type SupervisedBank = {
  id: string;
  sequentialId: number | null;
  name: string;
  charterType: "retail" | "investment" | "universal";
  status: "active" | "revoked" | "failed";
  deposits: number;
  loans: number;
  cashReserves: number;
  liquidSecurities: number;
  postedCapital: number;
  requiredReserves: number;
  reserveCoverRatio: number;
  reserveRatioActual: number | null;
  capitalStanding: "adequate" | "stressed" | "undercapitalized";
  capitalRatio: number | null;
  stressedCapitalRatio: number | null;
  undercapitalizedSinceTurn: number | null;
  confidence: number;
  warningBand: "green" | "amber" | "red";
  panicTurns: number;
  discountWindowDebt: number;
  depositRate: number;
  lendingRate: number;
  lastBankingIorbIncome?: number;
  supervisoryOrder?: SupervisoryOrder | null;
  verdict: string;
};

type CurrencySupervisionPayload = {
  privateBankingEnabled: boolean;
  currency: CurrencyCode;
  reserveRatio: number;
  reserveMin: number;
  reserveMax: number;
  canEditReserve: boolean;
  isChair?: boolean;
  isAdmin?: boolean;
  insuranceFund: {
    balance: number;
    insuredCap: number;
    premiumsCollectedLifetime: number;
    payoutsLifetime: number;
    treasuryBackstopLifetime: number;
  };
  policyCorridors?: PolicyCorridorsView;
  systemSummary?: {
    activeBanks: number;
    inactiveBanks: number;
    totalDeposits: number;
    totalLoans: number;
    totalCashReserves: number;
    totalDiscountWindowDebt: number;
    aggregateReserveRatio: number | null;
    atRiskBanks: number;
    stressedBanks: number;
    undercapitalizedBanks: number;
    insuranceCoverageRatio: number | null;
  };
  banks?: SupervisedBank[];
};

interface Props {
  countryId?: CountryId;
  currency: CurrencyCode;
  policyTools?: PolicyToolsSnapshot;
  onChanged?: () => void;
  embedded?: boolean;
  showAllSubViews?: boolean;
}

const RESERVE_PRESETS = [5, 10, 15, 20] as const;
type SupervisionSubView = "banks" | "facilities" | "safety-net";

const BAND_STYLE: Record<"green" | "amber" | "red", string> = {
  green: "border-success/30 bg-success/10 text-success",
  amber: "border-warning/35 bg-warning/10 text-warning",
  red: "border-error/40 bg-error/10 text-error",
};

const STANDING_STYLE: Record<"adequate" | "stressed" | "undercapitalized", string> = {
  adequate: "border-card-border bg-card-elevated text-muted",
  stressed: "border-warning/35 bg-warning/10 text-warning",
  undercapitalized: "border-error/40 bg-error/10 text-error",
};

function formatCappedPct(ratio: number): string {
  const pct = ratio * 100;
  if (pct > 999) return ">999%";
  return formatPercent(pct, 1);
}

function formatCoverMultiple(cover: number): string {
  if (cover > 99.9) return ">99x";
  return `${formatScore(cover, 2)}x`;
}

export function CentralBankSupervisionTab({
  countryId,
  currency,
  policyTools,
  onChanged,
  embedded = false,
  showAllSubViews = false,
}: Props) {
  const { showToast } = useToast();
  const [data, setData] = useState<CurrencySupervisionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ratioStr, setRatioStr] = useState("");
  const [busy, setBusy] = useState(false);

  const [injectAmount, setInjectAmount] = useState("");
  const [injectReason, setInjectReason] = useState("");
  const [injectBusy, setInjectBusy] = useState(false);

  const [expandedBankId, setExpandedBankId] = useState<string | null>(null);
  const [stressResults, setStressResults] = useState<Record<string, SupervisoryStressTestResult>>(
    {}
  );
  const [subView, setSubView] = useState<SupervisionSubView>("banks");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/banking/currency/${currency.toLowerCase()}`);
      const json = (await res.json().catch(() => ({}))) as CurrencySupervisionPayload & {
        error?: string;
      };
      if (!res.ok) {
        setError(apiErrorText(json, "Failed to load banking supervision data"));
        setData(null);
        return;
      }
      setError(null);
      setData(json);
      setRatioStr((json.reserveRatio * 100).toFixed(1));
    } catch {
      setError("Failed to load banking supervision data");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [currency]);

  useEffect(() => {
    void load();
  }, [load]);

  const reloadAll = useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);

  const saveReserveRatio = async () => {
    const pct = parseFloat(ratioStr);
    if (!Number.isFinite(pct)) {
      showToast("Enter a valid percentage", "error");
      return;
    }
    const ratio = pct / 100;
    if (ratio < RESERVE_REQUIREMENT_MIN || ratio > RESERVE_REQUIREMENT_MAX) {
      showToast(
        `Reserve requirement must be between ${RESERVE_REQUIREMENT_MIN * 100}% and ${RESERVE_REQUIREMENT_MAX * 100}%`,
        "error"
      );
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/banking/reserve-requirement", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currency, ratio }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not update reserve requirement"), "error");
        return;
      }
      showToast("Reserve requirement updated", "success");
      await reloadAll();
    } finally {
      setBusy(false);
    }
  };

  const runEmergencyLiquidity = async () => {
    if (!countryId) return;
    const amount = Number(injectAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast("Enter a positive liquidity injection amount", "error");
      return;
    }
    setInjectBusy(true);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/monetary-operation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "liquidity_injection",
          operationId: crypto.randomUUID(),
          amount: Math.floor(amount),
          reason: injectReason.trim() || "Supervisory bank liquidity support",
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Liquidity injection failed"), "error");
        return;
      }
      showToast(
        `Injected ${formatBankMoney(Math.floor(amount), currency)} into commercial bank reserves`,
        "success"
      );
      setInjectAmount("");
      setInjectReason("");
      await reloadAll();
    } finally {
      setInjectBusy(false);
    }
  };

  if (loading && !data) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }

  if (error || !data) {
    return <EmptyState title="Banking supervision unavailable" description={error ?? undefined} />;
  }

  const fund = data.insuranceFund;
  const summary = data.systemSummary;
  const corridors = data.policyCorridors;
  const banks = data.banks ?? [];
  const canIntervene = Boolean(countryId && data.canEditReserve);
  const canSuperviseBanks = Boolean(data.canEditReserve);
  const reserveMacro = computeReserveRequirementMacroEffect(data.reserveRatio, 0.1);
  const iorbRateDisplay = corridors?.iorbRate ?? policyTools?.iorbRate ?? null;
  const iorbLifetimePaid = policyTools?.iorbInterestPaidLifetime ?? 0;
  const parsedInjectPreview = Number(injectAmount);
  const injectPreview =
    injectAmount.trim() !== "" && Number.isFinite(parsedInjectPreview) && parsedInjectPreview > 0
      ? formatBankMoney(Math.floor(parsedInjectPreview), currency)
      : null;

  return (
    <div className={embedded ? "space-y-6" : "space-y-6 pb-16"}>
      {/* Top KPI strip: always-visible Banking System Health */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-card-border py-3.5 sm:grid-cols-3 lg:grid-cols-5">
        <CentralBankFigure
          label="Active chartered banks"
          value={String(summary?.activeBanks ?? banks.filter((b) => b.status === "active").length)}
          hint={
            (summary?.atRiskBanks ?? 0) > 0
              ? `${summary!.atRiskBanks} at risk`
              : "All green & adequate"
          }
          valueClassName={(summary?.atRiskBanks ?? 0) > 0 ? "text-error" : "text-foreground"}
        />
        <CentralBankFigure
          label="System deposits"
          value={formatBankMoney(summary?.totalDeposits ?? 0, currency)}
          hint={`Loans ${formatBankMoney(summary?.totalLoans ?? 0, currency)}`}
        />
        <CentralBankFigure
          label="System reserve ratio"
          value={
            summary?.aggregateReserveRatio != null
              ? formatCappedPct(summary.aggregateReserveRatio)
              : "-"
          }
          hint={`Required ${formatPercent(data.reserveRatio * 100, 1)}`}
          valueClassName={
            summary?.aggregateReserveRatio != null &&
            summary.aggregateReserveRatio < data.reserveRatio
              ? "text-error"
              : "text-foreground"
          }
        />
        <CentralBankFigure
          label="Discount window drawn"
          value={formatBankMoney(summary?.totalDiscountWindowDebt ?? 0, currency)}
          hint={
            corridors
              ? `Rate ${formatPercent(corridors.discountWindowRate, 2)}`
              : "Emergency facility"
          }
          valueClassName={(summary?.totalDiscountWindowDebt ?? 0) > 0 ? "text-warning" : undefined}
        />
        <CentralBankFigure
          label="Insurance fund"
          value={formatBankMoney(fund.balance, currency)}
          hint={`Cap ${formatBankMoney(fund.insuredCap, currency)}`}
        />
      </div>

      {/* Focused 3-view switcher matching Money & FX tabs */}
      {!showAllSubViews && (
        <div className="space-y-2">
          <div
            role="tablist"
            aria-label="Banking supervision sections"
            className="flex gap-1 overflow-x-auto border-b border-card-border"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subView === "banks"}
              onClick={() => setSubView("banks")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "banks"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Chartered banks
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === "facilities"}
              onClick={() => setSubView("facilities")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "facilities"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Reserves &amp; facilities
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === "safety-net"}
              onClick={() => setSubView("safety-net")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "safety-net"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Insurance &amp; liquidity
            </button>
          </div>
          <p className="text-body-sm text-muted">
            {subView === "banks"
              ? "Monitor bank solvency, run stress tests, impose PCA orders, or resolve failed banks."
              : subView === "facilities"
                ? "Set reserve requirements, IORB, discount window penalty spread, and Reg Q rate bands."
                : "Inspect deposit insurance coverage and inject system-wide emergency bank liquidity."}
          </p>
        </div>
      )}

      {/* View 1: Chartered Banks Monitor & Targeted Intervention */}
      {(showAllSubViews || subView === "banks") && (
        <CentralBankSection
          title={`Chartered banks in ${currency}`}
          meta="Ordered by risk: red/amber solvency bands and undercapitalized institutions appear first. Select Supervise on any active bank to run stress tests, send targeted liquidity, or impose PCA orders."
        >
          {banks.length === 0 ? (
            <p className="py-6 text-body-sm text-muted">
              No private banks are chartered in {currency} yet. Once corporations charter retail,
              universal, or investment banks, their solvency, reserve cover, capital ratios, and
              supervisory controls appear here.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-body-sm">
                <thead>
                  <tr>
                    <th scope="col" className={`${CB_TH} pl-0 pr-3`}>
                      Bank
                    </th>
                    <th scope="col" className={`${CB_TH} px-3`}>
                      Health &amp; capital
                    </th>
                    <th scope="col" className={`${CB_TH} px-3 text-right`}>
                      Reserve cover
                    </th>
                    <th scope="col" className={`${CB_TH} px-3 text-right`}>
                      Capital ratio
                    </th>
                    <th scope="col" className={`${CB_TH} px-3 text-right`}>
                      Deposits &amp; loans
                    </th>
                    <th scope="col" className={`${CB_TH} px-3 text-right`}>
                      Rates &amp; IORB
                    </th>
                    <th scope="col" className={`${CB_TH} px-3 text-right`}>
                      Window debt
                    </th>
                    <th scope="col" className={`${CB_TH} pl-3 pr-0 text-right`}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border/50">
                  {banks.map((bank) => {
                    const corpHref = `/corporation/${bank.sequentialId ?? bank.id}`;
                    const coverTone =
                      bank.reserveCoverRatio < 1
                        ? "text-error"
                        : bank.reserveCoverRatio < 1.25
                          ? "text-warning"
                          : "text-success";
                    const isExpanded = expandedBankId === bank.id;

                    return (
                      <Fragment key={bank.id}>
                        <tr className="hover:bg-card-elevated/30">
                          <td className="py-2 pr-3">
                            <div className="font-semibold text-foreground">{bank.name}</div>
                            <div className="flex flex-wrap items-center gap-1.5 text-body-sm capitalize text-muted">
                              <span>
                                {bank.charterType}
                                {bank.status !== "active" ? ` · ${bank.status}` : ""}
                              </span>
                              {bank.supervisoryOrder?.dividendFreeze && (
                                <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-body-sm text-warning">
                                  Div frozen
                                </span>
                              )}
                              {typeof bank.supervisoryOrder?.lendingCapFraction === "number" &&
                                bank.supervisoryOrder.lendingCapFraction < 1 && (
                                  <span className="rounded border border-error/40 bg-error/10 px-1.5 py-0.5 text-body-sm text-error">
                                    {bank.supervisoryOrder.lendingCapFraction === 0
                                      ? "Lending frozen"
                                      : `Lend ${formatPercent(bank.supervisoryOrder.lendingCapFraction * 100, 0)}`}
                                  </span>
                                )}
                              {typeof bank.supervisoryOrder?.maxDepositOffset === "number" && (
                                <span className="rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-body-sm text-primary">
                                  Dep cap{" "}
                                  {formatPercentDelta(bank.supervisoryOrder.maxDepositOffset, 1)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <span
                                className={`rounded border px-1.5 py-0.5 text-body-sm font-semibold uppercase ${BAND_STYLE[bank.warningBand]}`}
                              >
                                {bank.warningBand}
                              </span>
                              <span
                                className={`rounded border px-1.5 py-0.5 text-body-sm capitalize ${STANDING_STYLE[bank.capitalStanding]}`}
                              >
                                {bank.capitalStanding}
                              </span>
                              {bank.panicTurns > 0 && (
                                <span className="rounded border border-error/40 bg-error/10 px-1.5 py-0.5 font-mono text-body-sm text-error">
                                  Panic {bank.panicTurns}t
                                </span>
                              )}
                            </div>
                            {(bank.warningBand !== "green" ||
                              bank.capitalStanding !== "adequate") && (
                              <p className="mt-1 max-w-xs text-body-sm text-muted">
                                {bank.verdict}
                              </p>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            <div
                              className={`font-semibold ${coverTone}`}
                              title={`${formatScore(bank.reserveCoverRatio, 2)}x required reserves`}
                            >
                              {formatCoverMultiple(bank.reserveCoverRatio)}
                            </div>
                            <div className="text-body-sm text-muted">
                              {bank.reserveRatioActual != null
                                ? `${formatCappedPct(bank.reserveRatioActual)} actual`
                                : formatBankMoney(bank.cashReserves, currency)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            <div className="text-foreground">
                              {bank.capitalRatio != null ? formatCappedPct(bank.capitalRatio) : "-"}
                            </div>
                            {bank.stressedCapitalRatio != null && (
                              <div className="text-body-sm text-muted">
                                Stress {formatCappedPct(bank.stressedCapitalRatio)}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            <div className="text-foreground">
                              {formatBankMoney(bank.deposits, currency)}
                            </div>
                            <div className="text-body-sm text-muted">
                              Loans {formatBankMoney(bank.loans, currency)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-muted">
                            <div>Dep {formatPercent(bank.depositRate, 2)}</div>
                            <div>Loan {formatPercent(bank.lendingRate, 2)}</div>
                            {(bank.lastBankingIorbIncome ?? 0) > 0 && (
                              <div className="text-body-sm text-success">
                                IORB +{formatBankMoney(bank.lastBankingIorbIncome!, currency)}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">
                            <span
                              className={
                                bank.discountWindowDebt > 0
                                  ? "font-semibold text-warning"
                                  : "text-muted"
                              }
                            >
                              {formatBankMoney(bank.discountWindowDebt, currency)}
                            </span>
                          </td>
                          <td className="py-2 pl-3 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {canSuperviseBanks && bank.status === "active" && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedBankId(isExpanded ? null : bank.id)}
                                  className={`h-7 rounded-md border px-2.5 text-body-sm font-medium transition-colors ${
                                    isExpanded
                                      ? "border-primary bg-primary/15 text-primary"
                                      : "border-card-border text-foreground hover:border-primary/50 hover:text-primary"
                                  }`}
                                >
                                  {isExpanded ? "Close" : "Supervise"}
                                </button>
                              )}
                              <Link
                                href={corpHref}
                                className="text-body-sm font-medium text-primary hover:underline"
                              >
                                Open
                              </Link>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && canSuperviseBanks && bank.status === "active" && (
                          <BankSupervisionDrawer
                            key={`drawer-${bank.id}`}
                            bank={bank}
                            currency={currency}
                            isAdmin={data.isAdmin === true}
                            stressResult={stressResults[bank.id]}
                            onStressResult={(result) =>
                              setStressResults((prev) => ({ ...prev, [bank.id]: result }))
                            }
                            onMutated={reloadAll}
                            onRevoked={() => setExpandedBankId(null)}
                          />
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CentralBankSection>
      )}

      {/* View 2: Reserve Requirement & Standing Facilities / Rate Corridors */}
      {(showAllSubViews || subView === "facilities") && (
        <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-2">
          <CentralBankSection
            title="Commercial bank reserve requirement"
            meta="Minimum share of customer deposits commercial banks must hold in cash reserves. Higher ratios tighten bank credit and cool inflation."
            action={
              <span className="font-mono text-body font-semibold tabular-nums text-foreground">
                {formatPercent(data.reserveRatio * 100, 1)}
              </span>
            }
          >
            {data.canEditReserve ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="space-y-1 text-body-sm text-muted">
                    <span className="block">New ratio (%)</span>
                    <input
                      value={ratioStr}
                      onChange={(e) => setRatioStr(e.target.value)}
                      inputMode="decimal"
                      aria-label="Reserve requirement percent"
                      disabled={busy}
                      className="w-28 rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                    />
                  </label>
                  <Button
                    size="sm"
                    type="button"
                    onClick={() => void saveReserveRatio()}
                    disabled={busy}
                  >
                    {busy ? "Saving..." : "Save"}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-body-sm text-muted">Presets:</span>
                  {RESERVE_PRESETS.filter(
                    (pct) => pct >= data.reserveMin * 100 && pct <= data.reserveMax * 100
                  ).map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      disabled={busy}
                      onClick={() => setRatioStr(pct.toFixed(1))}
                      className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                    >
                      {pct}%
                    </button>
                  ))}
                  <span className="ml-auto text-body-sm text-muted">
                    Range {formatPercent(data.reserveMin * 100, 0)} to{" "}
                    {formatPercent(data.reserveMax * 100, 0)}
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-body-sm text-muted">
                {data.privateBankingEnabled
                  ? "Only the chair of this central bank (or an admin) can change the reserve requirement."
                  : "Private banking is frozen. Supervisory controls are read-only."}
              </p>
            )}

            <div className="mt-3 border-t border-card-border/60 pt-1">
              <CentralBankRow
                label="Macro credit impact"
                note="Effect on CPI and broad credit vs. 10% baseline"
                value={
                  <span className="font-mono">
                    {Math.abs(reserveMacro.inflationPressurePp) < 0.005
                      ? "Neutral (10% baseline)"
                      : `${formatPercentagePoints(reserveMacro.inflationPressurePp, 2)} CPI · ${formatPercentDelta(
                          reserveMacro.annualizedM2ShiftPct,
                          1
                        )}/yr`}
                  </span>
                }
              />
            </div>
          </CentralBankSection>

          {corridors ? (
            <StandingFacilitiesEditor
              countryId={countryId}
              currency={currency}
              corridors={corridors}
              iorbRateDisplay={iorbRateDisplay}
              iorbLifetimePaid={iorbLifetimePaid}
              canEdit={canIntervene}
              onSaved={reloadAll}
            />
          ) : (
            <CentralBankSection
              title="Standing facilities & rate corridors"
              meta="IORB, discount window, and Regulation Q deposit/lending bounds."
            >
              <p className="text-body-sm text-muted">
                Standing facility corridor data is unavailable for this currency.
              </p>
            </CentralBankSection>
          )}
        </div>
      )}

      {/* View 3: Deposit Insurance Fund & System Emergency Liquidity */}
      {(showAllSubViews || subView === "safety-net") && (
        <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-2">
          <CentralBankSection
            title="Deposit insurance fund"
            meta="Protects depositors up to the insured cap if a chartered bank fails; funded by bank premiums with Treasury backstop."
          >
            <div>
              <CentralBankRow
                label="Fund balance"
                note="Available to cover insured depositors"
                value={<span className="font-mono">{formatBankMoney(fund.balance, currency)}</span>}
              />
              <CentralBankRow
                label="Insured cap per depositor"
                note="Maximum protected deposit per account"
                value={
                  <span className="font-mono">{formatBankMoney(fund.insuredCap, currency)}</span>
                }
              />
              <CentralBankRow
                label="Premiums collected"
                note="Lifetime assessments paid by chartered banks"
                value={
                  <span className="font-mono">
                    {formatBankMoney(fund.premiumsCollectedLifetime, currency)}
                  </span>
                }
              />
              <CentralBankRow
                label="Depositor payouts"
                note="Lifetime claims paid on failed banks"
                value={
                  <span className="font-mono">
                    {formatBankMoney(fund.payoutsLifetime, currency)}
                  </span>
                }
              />
              <CentralBankRow
                label="Treasury backstop"
                note="Emergency public funds drawn when fund is depleted"
                value={
                  <span className="font-mono">
                    {formatBankMoney(fund.treasuryBackstopLifetime, currency)}
                  </span>
                }
              />
            </div>
          </CentralBankSection>

          <CentralBankSection
            title="Emergency system liquidity"
            meta="Advance interest-free cash reserves across all active commercial banks (6-turn cooldown). For one bank, use Supervise under Chartered banks."
          >
            {canIntervene ? (
              <div className="space-y-3">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="space-y-1 text-body-sm text-muted">
                    <span className="flex items-baseline justify-between gap-2">
                      <span>Injection ({currency})</span>
                      {injectPreview && (
                        <span className="font-mono font-semibold text-foreground">
                          = {injectPreview}
                        </span>
                      )}
                    </span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={injectAmount}
                      onChange={(e) => setInjectAmount(e.target.value)}
                      placeholder={`Amount (${currency})`}
                      className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                      disabled={injectBusy}
                    />
                  </label>
                  <label className="space-y-1 text-body-sm text-muted">
                    <span className="block">Supervisory note</span>
                    <input
                      value={injectReason}
                      onChange={(e) => setInjectReason(e.target.value)}
                      placeholder="Liquidity support"
                      maxLength={160}
                      className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                      disabled={injectBusy}
                    />
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    type="button"
                    disabled={injectBusy || !injectAmount}
                    onClick={() => void runEmergencyLiquidity()}
                  >
                    {injectBusy ? "Sending..." : "Inject"}
                  </Button>
                  <span className="text-body-sm text-muted">
                    Distributed proportionally across active bank reserve vaults.
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-body-sm text-muted">
                Only the sitting Chair (when controls are unlocked) or an administrator can advance
                emergency system liquidity.
              </p>
            )}
          </CentralBankSection>
        </div>
      )}
    </div>
  );
}
