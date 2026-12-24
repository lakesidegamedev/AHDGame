"use client";

import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { InlineError } from "@/components/ui/InlineError";
import { useTranslations } from "next-intl";
import { policyMoneyStock } from "@/lib/moneySupply/rules/policyGrowth";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
import { MONEY_ACCOUNTING_VERSION } from "@/lib/moneySupply/rules/calculate";
import { useRef, useState, type FormEvent } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { Button } from "@/components/ui";
import { pillClass } from "@/components/ui/selectedState";
import { ProportionBar } from "@/components/corporation/ledger/ProportionBar";
import { formatPercent, formatPercentDelta } from "@/lib/ui/numbers";
import { formatNativeCurrency } from "./centralBankUtils";
import type { MoneySupplyView, PolicyToolsSnapshot } from "./centralBankTypes";
import { CentralBankFigure, CentralBankRow, CentralBankSection } from "./CentralBankSection";
import { OvernightRepoSection } from "./OvernightRepoSection";
import { apiErrorText } from "@/lib/errors/catalog";

type MaturityBucket = "short" | "medium" | "long" | "all";
type MoneySubView = "operations" | "repo" | "breakdown";

const OPERATION_LABEL: Record<string, string> = {
  qe: "QE",
  qt: "QT",
  treasury_advance: "Treasury advance",
  liquidity_injection: "Liquidity injection",
};

const BUCKET_META: Record<MaturityBucket, { label: string; horizon: string }> = {
  short: { label: "Short", horizon: "<= 6m" },
  medium: { label: "Medium", horizon: "6-18m" },
  long: { label: "Long", horizon: "> 18m" },
  all: { label: "All", horizon: "Full curve" },
};

function operationLabel(type: string): string {
  const known = OPERATION_LABEL[type];
  if (known) return known;
  const words = type.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function sharePct(part: number, total: number): string {
  if (!(total > 0) || !(part > 0)) return "0.0%";
  const pct = (part / total) * 100;
  if (pct < 0.05) return "<0.1%";
  return formatPercent(pct, 1);
}

function shareRatio(part: number, total: number): number {
  if (!(total > 0) || !(part > 0)) return 0;
  return Math.min(100, (part / total) * 100);
}

export function CentralBankMoneySupplyTab({
  countryId,
  data,
  policyTools,
  primeRate = 4,
  canOperate,
  onChanged,
  initialSubView,
  embedded = false,
  showAllSubViews = false,
}: {
  countryId: CountryId;
  data: MoneySupplyView;
  policyTools?: PolicyToolsSnapshot;
  primeRate?: number;
  canOperate: boolean;
  onChanged: () => void;
  initialSubView?: MoneySubView;
  embedded?: boolean;
  showAllSubViews?: boolean;
}) {
  const t = useTranslations("centralBank");
  const growth = currentMoneyGrowth(data);
  const policyGrowth = currentMoneyGrowth(data.lastPolicyEvaluation);

  const [subView, setSubView] = useState<MoneySubView>(
    initialSubView ?? (canOperate ? "operations" : "breakdown")
  );

  const curveSummary = data.curveSummary ?? [];
  const hasCurveSummary = curveSummary.some((entry) => entry.seriesCount > 0);
  const [routingMode, setRoutingMode] = useState<"bucket" | "series">(
    hasCurveSummary ? "bucket" : "series"
  );
  const [maturityBucket, setMaturityBucket] = useState<MaturityBucket>("all");

  const [type, setType] = useState<"qe" | "qt" | "treasury_advance" | "liquidity_injection">("qe");
  const [bondId, setBondId] = useState(data.eligibleBonds[0]?._id ?? "");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingOperation = useRef<{ signature: string; operationId: string } | null>(null);

  // Overnight Reverse Repo (ON RRP) summary values
  const currentRepoRate = policyTools?.overnightRepoRate ?? null;
  const currentRepoTarget = policyTools?.overnightRepoTargetDrain ?? 0;
  const currentRepoBalance = policyTools?.overnightRepoBalance ?? data.overnightRepoBalance ?? 0;
  const repoInterestLifetime = policyTools?.overnightRepoInterestPaidLifetime ?? 0;

  const fmt = (amount: number) => formatNativeCurrency(amount, data.currencyCode);
  const isBondOperation = type === "qe" || type === "qt";
  const isRoutedBondOp = isBondOperation && hasCurveSummary && routingMode === "bucket";

  const selectedBucketInfo =
    curveSummary.find((entry) => entry.bucket === maturityBucket) ?? curveSummary[0];
  const bucketAvailableValue = selectedBucketInfo
    ? type === "qt"
      ? selectedBucketInfo.availableSellValue
      : selectedBucketInfo.availableBuyValue
    : 0;

  const selectedBond = data.eligibleBonds.find((bond) => bond._id === bondId);
  const availableUnits = selectedBond
    ? type === "qt"
      ? (selectedBond.centralBankHoldings ?? 0)
      : selectedBond.publicFloat
    : 0;
  const numeric = Number(value);
  const unitPrice = selectedBond
    ? BOND_UNIT_FACE_VALUE * Math.max(0.01, selectedBond.marketPrice)
    : NaN;
  const estimatedConsideration = selectedBond
    ? Math.round(numeric * BOND_UNIT_FACE_VALUE * Math.max(0.01, selectedBond.marketPrice) * 100) /
      100
    : NaN;
  const validSeriesQuantity =
    !!selectedBond &&
    Number.isFinite(selectedBond.marketPrice) &&
    Number.isFinite(availableUnits) &&
    Number.isSafeInteger(numeric) &&
    numeric > 0 &&
    numeric <= availableUnits &&
    Number.isFinite(estimatedConsideration);
  const validRoutedAmount =
    Number.isFinite(numeric) &&
    numeric > 0 &&
    bucketAvailableValue > 0 &&
    numeric <= bucketAvailableValue;
  const validBondSubmission = isRoutedBondOp ? validRoutedAmount : validSeriesQuantity;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (isBondOperation && !validBondSubmission) {
      setError(
        isRoutedBondOp
          ? "Enter a positive amount within the available liquidity for this maturity bucket."
          : t("money.invalidBondQuantity")
      );
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const signature = JSON.stringify({
        countryId,
        type,
        routingMode: isBondOperation ? routingMode : "amount",
        maturityBucket: isRoutedBondOp ? maturityBucket : undefined,
        bondId: isBondOperation && !isRoutedBondOp ? bondId : undefined,
        amount: numeric,
        reason: reason.trim(),
      });
      if (pendingOperation.current?.signature !== signature) {
        pendingOperation.current = { signature, operationId: crypto.randomUUID() };
      }
      const payload = isRoutedBondOp
        ? {
            type,
            operationId: pendingOperation.current?.operationId,
            maturityBucket,
            amount: numeric,
            reason: reason || undefined,
          }
        : isBondOperation
          ? {
              type,
              operationId: pendingOperation.current?.operationId,
              bondId,
              units: numeric,
              reason: reason || undefined,
            }
          : {
              type,
              operationId: pendingOperation.current?.operationId,
              amount: numeric,
              reason: reason || undefined,
            };
      const response = await fetch(`/api/country/${countryId}/central-bank/monetary-operation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await response.json();
      if (!response.ok) {
        if ([400, 403, 409, 422].includes(response.status)) pendingOperation.current = null;
        throw new Error(apiErrorText(json, "Monetary operation failed"));
      }
      const legsNote =
        Array.isArray(json.legs) && json.legs.length > 1
          ? ` across ${json.legs.length} bond series`
          : "";
      setMessage(`${operationLabel(type)} completed: ${fmt(json.operation.amount)}${legsNote}`);
      pendingOperation.current = null;
      setValue("");
      setReason("");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Monetary operation failed");
    } finally {
      setBusy(false);
    }
  }

  const observedBondCash =
    data.observedBondPoolCash ??
    Math.max(0, (data.bondPoolCash ?? 0) - (data.excludedBondPoolCash ?? 0));

  const m1Components = [
    ["Household cash", data.householdLiquid],
    ["Campaign balances", data.campaignLiquid],
    ["NPP balances", data.nppLiquid],
    ["Corporate cash", data.corporateLiquid],
    ["Government deposits", data.governmentLiquid],
    ["Party and fund cash", data.partyLiquid + data.fundLiquid],
    ["International organization cash", data.organizationLiquid],
  ] as const;

  const nonM1Components = [
    ["Savings deposits", data.householdSavings],
    ["Rest-of-economy deposits", data.externalBroadMoney],
    [t("money.npcDeposits"), data.bankDeposits ?? 0],
    [t("money.bondCash"), observedBondCash],
    [t("money.equityCash"), data.equityPoolCash ?? 0],
  ] as const;

  const marketPoolsTotal = observedBondCash + (data.equityPoolCash ?? 0);
  const visualPools = [
    {
      label: "Rest-of-economy deposits",
      amount: data.externalBroadMoney,
      tone: "info" as const,
      swatch: "bg-info",
    },
    {
      label: "M1 spendable cash",
      amount: data.m1,
      tone: "foreground" as const,
      swatch: "bg-foreground",
    },
    {
      label: "Commercial bank deposits",
      amount: data.bankDeposits ?? 0,
      tone: "success" as const,
      swatch: "bg-success",
    },
    {
      label: "Savings deposits",
      amount: data.householdSavings,
      tone: "gold" as const,
      swatch: "bg-gold",
    },
    {
      label: "Market pools (bond & equity)",
      amount: marketPoolsTotal,
      tone: "warning" as const,
      swatch: "bg-warning",
    },
  ];

  const hasValidAmount = !isBondOperation && Number.isFinite(numeric) && numeric > 0;
  const projectedM2Delta = isBondOperation
    ? validBondSubmission
      ? type === "qe"
        ? isRoutedBondOp
          ? numeric
          : estimatedConsideration
        : -(isRoutedBondOp ? numeric : estimatedConsideration)
      : null
    : hasValidAmount
      ? type === "treasury_advance"
        ? numeric
        : 0
      : null;
  const gdpAnchor = data.lastPolicyEvaluation?.gdp ?? 0;
  const amountPreview =
    value.trim() !== "" && Number.isFinite(numeric) && numeric > 0
      ? isBondOperation && !isRoutedBondOp
        ? Number.isFinite(estimatedConsideration)
          ? fmt(estimatedConsideration)
          : null
        : fmt(numeric)
      : null;

  return (
    <div className={embedded ? "space-y-6" : "space-y-6 pb-16"}>
      {/* Top KPI band: always-visible 5-metric macro summary */}
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-card-border py-3.5 sm:grid-cols-3 lg:grid-cols-5">
        <CentralBankFigure
          label="M2 · spendable money plus savings"
          value={fmt(data.m2)}
          hint={`M1 ${sharePct(data.m1, data.m2)} of M2`}
        />
        <CentralBankFigure label="M1 · spendable money" value={fmt(data.m1)} />
        <CentralBankFigure
          label="ON RRP sterilized"
          value={fmt(currentRepoBalance)}
          hint={
            currentRepoRate != null && currentRepoTarget > 0
              ? `${formatPercent(currentRepoRate, 2)} · target ${fmt(currentRepoTarget)}`
              : "Facility idle"
          }
        />
        <CentralBankFigure
          label="Central-bank bond holdings"
          value={fmt(data.centralBankBondHoldings)}
          hint={`of ${fmt(data.sovereignBondsOutstanding)} sovereign`}
        />
        <CentralBankFigure
          label="Net explicit money creation"
          value={fmt(data.netMoneyCreatedLifetime)}
          hint={`Credit ${fmt(data.creditOutstanding)}`}
        />
      </div>

      <div className="my-4 space-y-1 text-body-sm">
        <strong>Policy money growth</strong>{" "}
        {growth == null ? t("money.unavailable") : formatPercentDelta(growth, 2) + " annualized"}
        <p className="text-muted">
          For inflation, the game takes M2, subtracts unspent treasury cash and international
          organization funds, then adds back overnight reverse repos. That leaves{" "}
          {fmt(policyMoneyStock(data))} on turn {data.turn}. Growth compares 24 turns (12 during
          warmup) and averages up to four readings. The next turn uses this growth rate against GDP
          growth.
        </p>
        <p className="text-muted">
          Bond sales can drain money. Bond purchases can add it. Overnight repos cool demand while
          active. A treasury advance affects this measure as the government spends it.
        </p>
      </div>
      {/* Focused 3-view switcher: one clear workflow at a time */}
      {!showAllSubViews && (
        <div className="space-y-2">
          <div
            role="tablist"
            aria-label="Money and liquidity sections"
            className="flex gap-1 overflow-x-auto border-b border-card-border"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subView === "operations"}
              onClick={() => setSubView("operations")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "operations"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Open market (QE / QT)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === "repo"}
              onClick={() => setSubView("repo")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "repo"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              Overnight repo (ON RRP)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === "breakdown"}
              onClick={() => setSubView("breakdown")}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
                subView === "breakdown"
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:border-card-border hover:text-foreground"
              }`}
            >
              M2 breakdown
            </button>
          </div>
          <p className="text-body-sm text-muted">
            {subView === "operations"
              ? "Buy or sell sovereign bonds, advance to Treasury, or inject bank liquidity."
              : subView === "repo"
                ? "Sterilize excess broad money each turn without selling sovereign bonds."
                : "Inspect where M2 sits, full M1/M2 reconciliation, and credit outside M2."}
          </p>
        </div>
      )}

      {/* View 1: Open Market Operations (QE / QT) + Committee Signal + Recent Ops */}
      {(showAllSubViews || subView === "operations") && (
        <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <CentralBankSection
              title={t("money.operationTitle")}
              meta={`${
                data.lastOperationTurn == null
                  ? t("money.noPreviousOperation")
                  : t("money.lastOperation", { turn: data.lastOperationTurn })
              } ${t("money.cooldown", { turns: 6 })}`}
              action={
                isBondOperation && hasCurveSummary && canOperate ? (
                  <button
                    type="button"
                    onClick={() => {
                      setRoutingMode((prev) => (prev === "bucket" ? "series" : "bucket"));
                      setValue("");
                      setError(null);
                    }}
                    className="text-body-sm font-medium text-primary hover:underline"
                  >
                    {routingMode === "bucket" ? "Pick specific series" : "Auto-route by maturity"}
                  </button>
                ) : (
                  <span className="font-mono text-body-sm text-muted">
                    {data.eligibleBonds.length} bond series
                  </span>
                )
              }
            >
              {canOperate ? (
                <form onSubmit={submit} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-body-sm text-muted">
                      <span className="block">{t("money.operationType")}</span>
                      <select
                        aria-label={t("money.operationType")}
                        value={type}
                        onChange={(event) => {
                          setType(event.target.value as typeof type);
                          setValue("");
                          setError(null);
                        }}
                        className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                      >
                        <option value="qe">{t("money.qe")}</option>
                        <option value="qt">{t("money.qt")}</option>
                        <option value="treasury_advance">{t("money.treasuryAdvance")}</option>
                        <option value="liquidity_injection">{t("money.liquidityInjection")}</option>
                      </select>
                    </label>

                    <label className="space-y-1 text-body-sm text-muted">
                      <span className="flex items-baseline justify-between gap-2">
                        <span>
                          {isBondOperation && !isRoutedBondOp
                            ? t("money.bondUnits")
                            : t("money.amount", { currency: data.currencyCode })}
                        </span>
                        {amountPreview && (
                          <span className="font-mono font-semibold text-foreground">
                            = {amountPreview}
                          </span>
                        )}
                      </span>
                      <input
                        aria-label={
                          isBondOperation && !isRoutedBondOp
                            ? t("money.bondUnits")
                            : t("money.amount", { currency: data.currencyCode })
                        }
                        type="number"
                        min="1"
                        max={
                          isBondOperation
                            ? isRoutedBondOp
                              ? Math.floor(bucketAvailableValue)
                              : availableUnits
                            : undefined
                        }
                        step="1"
                        required
                        value={value}
                        onChange={(event) => setValue(event.target.value)}
                        placeholder={
                          isBondOperation && !isRoutedBondOp
                            ? t("money.bondUnits")
                            : t("money.amount", { currency: data.currencyCode })
                        }
                        className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                      />
                    </label>

                    {isBondOperation && !isRoutedBondOp && (
                      <label className="space-y-1 text-body-sm text-muted sm:col-span-2">
                        <span className="block">{t("money.bondSeries")}</span>
                        <select
                          aria-label={t("money.bondSeries")}
                          value={selectedBond ? bondId : ""}
                          onChange={(event) => setBondId(event.target.value)}
                          className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                        >
                          {!selectedBond && (
                            <option value="" disabled>
                              {t(data.eligibleBonds.length ? "money.chooseBond" : "money.noBonds")}
                            </option>
                          )}
                          {data.eligibleBonds.map((bond) => (
                            <option key={bond._id} value={bond._id}>
                              {t("money.seriesOption", {
                                issuer: bond.issuerName ?? t("money.sovereign"),
                                coupon: bond.couponRate.toFixed(2),
                                maturity: bond.maturityTurn,
                                id: bond._id,
                              })}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>

                  {/* Clean 2-line maturity bucket selector */}
                  {isRoutedBondOp && (
                    <div className="space-y-2">
                      <div className="flex items-baseline justify-between gap-2 text-body-sm text-muted">
                        <span>Target maturity</span>
                        {selectedBucketInfo && (
                          <span className="font-mono tabular-nums">
                            {selectedBucketInfo.seriesCount} series · avg{" "}
                            {formatPercent(selectedBucketInfo.weightedAvgCoupon, 2)} ·{" "}
                            <strong className="text-foreground">{fmt(bucketAvailableValue)}</strong>{" "}
                            available
                          </span>
                        )}
                      </div>
                      <div
                        className="grid grid-cols-2 gap-2 sm:grid-cols-4"
                        role="radiogroup"
                        aria-label="Maturity bucket"
                      >
                        {(["short", "medium", "long", "all"] as const).map((bucketKey) => {
                          const summary = curveSummary.find((entry) => entry.bucket === bucketKey);
                          const avail = summary
                            ? type === "qt"
                              ? summary.availableSellValue
                              : summary.availableBuyValue
                            : 0;
                          const active = maturityBucket === bucketKey;
                          return (
                            <button
                              key={bucketKey}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={busy}
                              onClick={() => {
                                setMaturityBucket(bucketKey);
                                setValue("");
                              }}
                              className={`border px-3.5 py-2 text-left ${
                                active
                                  ? "border-primary"
                                  : "border-card-border/80 hover:border-foreground/30"
                              } ${pillClass(active)}`}
                            >
                              <div className="flex items-baseline justify-between gap-1">
                                <span
                                  className={`text-body-sm font-semibold ${
                                    active ? "text-primary-foreground" : "text-foreground"
                                  }`}
                                >
                                  {BUCKET_META[bucketKey].label}
                                </span>
                                <span
                                  className={`font-mono text-body-sm ${
                                    active ? "text-primary-foreground/80" : "text-muted"
                                  }`}
                                >
                                  {BUCKET_META[bucketKey].horizon}
                                </span>
                              </div>
                              <div
                                className={`mt-1 font-mono text-body-sm font-semibold tabular-nums ${
                                  active ? "text-primary-foreground" : "text-foreground"
                                }`}
                              >
                                {fmt(avail)}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {bucketAvailableValue > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-body-sm text-muted">Quick size:</span>
                          {(
                            [
                              [
                                "0.5% M2",
                                Math.min(bucketAvailableValue, Math.round(data.m2 * 0.005)),
                              ],
                              ["1% M2", Math.min(bucketAvailableValue, Math.round(data.m2 * 0.01))],
                              ["2% M2", Math.min(bucketAvailableValue, Math.round(data.m2 * 0.02))],
                              ["25% bucket", Math.round(bucketAvailableValue * 0.25)],
                            ] as const
                          )
                            .filter(([, amt]) => amt >= 1)
                            .map(([label, amt]) => (
                              <button
                                key={label}
                                type="button"
                                disabled={busy}
                                onClick={() => setValue(String(Math.floor(amt)))}
                                className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                              >
                                {label}
                              </button>
                            ))}
                        </div>
                      )}
                      {bucketAvailableValue <= 0 && (
                        <p className="text-body-sm text-warning">
                          {type === "qt"
                            ? "The central bank holds no sovereign bonds in this maturity bucket to sell."
                            : "No public sovereign float available to buy in this maturity bucket."}
                        </p>
                      )}
                    </div>
                  )}

                  {isBondOperation && !isRoutedBondOp && selectedBond && availableUnits > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-body-sm text-muted">Quick size:</span>
                      {(
                        [
                          ["10%", 0.1],
                          ["25%", 0.25],
                          ["50%", 0.5],
                          ["Max", 1],
                        ] as const
                      ).map(([label, frac]) => {
                        const units = Math.max(1, Math.floor(availableUnits * frac));
                        return (
                          <button
                            key={label}
                            type="button"
                            disabled={busy}
                            onClick={() => setValue(String(units))}
                            className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {!isBondOperation && gdpAnchor > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-body-sm text-muted">Quick size:</span>
                      {(
                        [
                          ["0.25% GDP", 0.0025],
                          ["0.5% GDP", 0.005],
                          ["1% GDP", 0.01],
                        ] as const
                      ).map(([label, frac]) => {
                        const amount = Math.max(1, Math.round(gdpAnchor * frac));
                        return (
                          <button
                            key={label}
                            type="button"
                            disabled={busy}
                            onClick={() => setValue(String(amount))}
                            className="h-6 rounded-md border border-card-border px-2 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-40"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {projectedM2Delta !== null && (
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-y border-card-border/70 py-2 text-body-sm">
                      <span className="text-muted">
                        Projected M2 impact:{" "}
                        <strong className="font-mono tabular-nums text-foreground">
                          {projectedM2Delta > 0 ? "+" : projectedM2Delta < 0 ? "-" : ""}
                          {fmt(Math.abs(projectedM2Delta))}
                        </strong>
                        {type === "liquidity_injection" && " (bank reserves, outside M2)"}
                      </span>
                      <span className="text-muted">
                        New M2:{" "}
                        <strong className="font-mono tabular-nums text-foreground">
                          {fmt(Math.max(0, data.m2 + projectedM2Delta))}
                        </strong>
                      </span>
                    </div>
                  )}

                  {isBondOperation && !isRoutedBondOp && selectedBond && (
                    <div
                      role="group"
                      aria-label={t("money.bondQuote", { currency: data.currencyCode })}
                      className="border-y border-card-border/70 py-2.5 text-body-sm"
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
                        <span>
                          {t(type === "qe" ? "money.availableToBuy" : "money.availableToSell", {
                            units: availableUnits.toLocaleString(),
                          })}
                        </span>
                        <span>{t("money.indicative", { currency: data.currencyCode })}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
                        <QuoteStat
                          label={t("money.facePerUnit")}
                          value={fmt(BOND_UNIT_FACE_VALUE)}
                        />
                        <QuoteStat
                          label={t("money.marketPerUnit")}
                          value={
                            Number.isFinite(unitPrice) ? fmt(unitPrice) : t("money.unavailable")
                          }
                        />
                        {validSeriesQuantity && (
                          <>
                            <QuoteStat
                              label={t("money.orderFace")}
                              value={fmt(numeric * BOND_UNIT_FACE_VALUE)}
                            />
                            <QuoteStat
                              label={t("money.estimatedTotal")}
                              value={fmt(estimatedConsideration)}
                            />
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {isBondOperation &&
                    !isRoutedBondOp &&
                    selectedBond &&
                    value !== "" &&
                    !validSeriesQuantity && (
                      <p className="text-body-sm text-error">{t("money.invalidBondQuantity")}</p>
                    )}

                  {/* Compact bottom submit row with optional rationale */}
                  <div className="flex flex-wrap items-end gap-2.5 border-t border-card-border/60 pt-3">
                    <label className="min-w-0 flex-1 space-y-1 text-body-sm text-muted">
                      <span className="block">{t("money.rationale")} (optional)</span>
                      <input
                        aria-label={t("money.rationale")}
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        placeholder={t("money.rationale")}
                        maxLength={240}
                        className="w-full rounded-md border border-card-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
                      />
                    </label>
                    <Button
                      size="sm"
                      type="submit"
                      disabled={busy || (isBondOperation && !validBondSubmission)}
                    >
                      {t(busy ? "money.executing" : "money.execute")}
                    </Button>
                  </div>
                  {message && <p className="text-body-sm text-success">{message}</p>}
                  <InlineError error={error} className="text-body-sm text-error" />
                </form>
              ) : (
                <p className="text-body-sm text-muted">
                  Only the sitting Chair (when controls are unlocked) or an administrator can
                  execute open-market operations, Treasury advances, or bank liquidity injections.
                </p>
              )}
            </CentralBankSection>
          </div>

          <div className="min-w-0 space-y-8 lg:col-span-5">
            {data.lastPolicyEvaluation && (
              <CentralBankSection
                title={`Committee signal · turn ${data.lastPolicyEvaluation.turn}`}
                action={
                  <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm font-semibold text-foreground">
                    {operationLabel(data.lastPolicyEvaluation.decision)}
                  </span>
                }
              >
                <p className="text-body-sm text-muted">{data.lastPolicyEvaluation.rationale}</p>
                <div className="mt-3 grid grid-cols-3 gap-3 border-t border-card-border/60 pt-3">
                  <MiniStat
                    label="CPI / target"
                    value={`${formatPercent(data.lastPolicyEvaluation.inflation, 2)} / ${formatPercent(data.lastPolicyEvaluation.targetInflation, 2)}`}
                  />
                  <MiniStat
                    label="Real GDP"
                    value={formatPercent(data.lastPolicyEvaluation.gdpGrowth, 2)}
                  />
                  <MiniStat
                    label="Annualized policy growth"
                    value={
                      policyGrowth == null || !data.lastPolicyEvaluation.moneyGrowthReliable
                        ? t("money.unavailable")
                        : formatPercent(policyGrowth, 2)
                    }
                  />
                </div>
              </CentralBankSection>
            )}

            <CentralBankSection title="Recent policy operations">
              {data.operations.length === 0 ? (
                <p className="text-body-sm text-muted">No operations executed yet.</p>
              ) : (
                <div className="divide-y divide-card-border/60">
                  {[...data.operations]
                    .reverse()
                    .slice(0, 6)
                    .map((operation, index) => (
                      <div
                        key={`${operation.turn}:${operation.type}:${index}`}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-body-sm"
                      >
                        <span className="font-medium text-foreground">
                          T{operation.turn} · {operationLabel(operation.type)}
                        </span>
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {fmt(operation.amount)}
                        </span>
                        <span className="w-full text-body-sm text-muted">
                          {operation.actorName}
                          {operation.reason ? ` · ${operation.reason}` : ""}
                        </span>
                      </div>
                    ))}
                </div>
              )}
            </CentralBankSection>
          </div>
        </div>
      )}

      {/* View 2: Dedicated Overnight Reverse Repo (ON RRP) Sterilization Desk */}
      {(showAllSubViews || subView === "repo") && (
        <OvernightRepoSection
          countryId={countryId}
          currencyCode={data.currencyCode}
          m2={data.m2}
          primeRate={primeRate}
          currentRate={currentRepoRate}
          currentTarget={currentRepoTarget}
          currentBalance={currentRepoBalance}
          interestPaidLifetime={repoInterestLifetime}
          canOperate={canOperate}
          onChanged={onChanged}
        />
      )}

      {/* View 3: M2 Breakdown, Visual Distribution & Reconciled Stock Ledger */}
      {(showAllSubViews || subView === "breakdown") && (
        <div className="space-y-8">
          <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-12">
            <div className={showAllSubViews ? "min-w-0 lg:col-span-12" : "min-w-0 lg:col-span-7"}>
              <CentralBankSection title="Where M2 sits">
                <div className="space-y-3">
                  <div
                    aria-hidden
                    className="flex h-2.5 w-full overflow-hidden rounded-[2px] bg-track"
                  >
                    {visualPools.map((pool) => {
                      const pct = shareRatio(pool.amount, data.m2);
                      if (pct <= 0) return null;
                      return (
                        <div
                          key={pool.label}
                          className={`h-full ${pool.swatch}`}
                          style={{ width: `${Math.max(pct, 0.5)}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="space-y-2">
                    {visualPools.map((pool) => (
                      <div key={pool.label} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2 text-body-sm">
                          <span className="flex items-center gap-1.5 text-foreground">
                            <span className={`inline-block h-2 w-2 rounded-[1px] ${pool.swatch}`} />
                            {pool.label}
                          </span>
                          <span className="font-mono tabular-nums text-muted">
                            {sharePct(pool.amount, data.m2)} ·{" "}
                            <strong className="text-foreground">{fmt(pool.amount)}</strong>
                          </span>
                        </div>
                        <ProportionBar pct={shareRatio(pool.amount, data.m2)} tone={pool.tone} />
                      </div>
                    ))}
                  </div>
                </div>
              </CentralBankSection>
            </div>

            {!showAllSubViews && data.lastPolicyEvaluation && (
              <div className="min-w-0 lg:col-span-5">
                <CentralBankSection
                  title={`Committee signal · turn ${data.lastPolicyEvaluation.turn}`}
                  action={
                    <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm font-semibold text-foreground">
                      {operationLabel(data.lastPolicyEvaluation.decision)}
                    </span>
                  }
                >
                  <p className="text-body-sm text-muted">{data.lastPolicyEvaluation.rationale}</p>
                  <div className="mt-3 grid grid-cols-3 gap-3 border-t border-card-border/60 pt-3">
                    <MiniStat
                      label="CPI / target"
                      value={`${formatPercent(data.lastPolicyEvaluation.inflation, 2)} / ${formatPercent(data.lastPolicyEvaluation.targetInflation, 2)}`}
                    />
                    <MiniStat
                      label="Real GDP"
                      value={formatPercent(data.lastPolicyEvaluation.gdpGrowth, 2)}
                    />
                    <MiniStat
                      label="Annualized policy growth"
                      value={
                        policyGrowth == null || !data.lastPolicyEvaluation.moneyGrowthReliable
                          ? t("money.unavailable")
                          : formatPercent(policyGrowth, 2)
                      }
                    />
                  </div>
                </CentralBankSection>
              </div>
            )}
          </div>

          <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
            <CentralBankSection title={`M2 composition · turn ${data.turn}`}>
              <div data-testid="m2-reconciliation-rows">
                <p className="mb-1 text-body-sm font-medium text-muted">
                  M1 spendable cash ({fmt(data.m1)} · {sharePct(data.m1, data.m2)})
                </p>
                {m1Components.map(([label, amount]) => (
                  <ShareRow
                    key={label}
                    label={label}
                    value={fmt(amount)}
                    share={sharePct(amount, data.m2)}
                  />
                ))}
                <p className="mb-1 mt-3 text-body-sm font-medium text-muted">
                  Savings, deposits &amp; market pools
                </p>
                {nonM1Components.map(([label, amount]) => (
                  <ShareRow
                    key={label}
                    label={label}
                    value={fmt(amount)}
                    share={sharePct(amount, data.m2)}
                  />
                ))}
              </div>
              <div className="mt-2 border-t border-card-border pt-2">
                <CentralBankRow
                  label={<span className="font-semibold text-foreground">Observed M2 total</span>}
                  value={
                    <span className="font-mono font-bold text-foreground">{fmt(data.m2)}</span>
                  }
                />
              </div>
            </CentralBankSection>

            <CentralBankSection title="Outside M1 / M2 & credit">
              <div>
                <Row label="ON RRP sterilized (outside M2)" value={fmt(currentRepoBalance)} />
                <Row
                  label="Bond settlement cash (outside M2)"
                  value={fmt(data.excludedBondPoolCash ?? 0)}
                />
                {(data.estimatedHouseholdLiquid != null ||
                  data.estimatedHouseholdSavings != null) && (
                  <>
                    <Row
                      label={t("money.estimatedCash")}
                      value={fmt(data.estimatedHouseholdLiquid ?? 0)}
                    />
                    <Row
                      label={t("money.estimatedSavings")}
                      value={fmt(data.estimatedHouseholdSavings ?? 0)}
                    />
                  </>
                )}
                <Row label="Lending reserves" value={fmt(data.bankReserves)} />
                <Row label="Credit outstanding" value={fmt(data.creditOutstanding)} />
                <Row
                  label="Sovereign bonds outstanding"
                  value={fmt(data.sovereignBondsOutstanding)}
                />
                {data.newHouseholdIncomeLifetime != null && (
                  <>
                    <Row
                      label="New household income, last turn"
                      value={fmt(data.newHouseholdIncomeTurn ?? 0)}
                    />
                    <Row
                      label="New household income, since the world began"
                      value={fmt(data.newHouseholdIncomeLifetime)}
                    />
                  </>
                )}
                {data.householdSpendingPowerLifetime != null && (
                  <>
                    <Row
                      label="Household spending power top-up, last turn"
                      value={fmt(data.householdSpendingPowerTurn ?? 0)}
                    />
                    <Row
                      label="Household spending power top-up, since the world began"
                      value={fmt(data.householdSpendingPowerLifetime)}
                    />
                  </>
                )}
              </div>

              <details className="mt-4 border-t border-card-border/70 pt-3 text-body-sm text-muted">
                <summary className="cursor-pointer font-medium text-foreground">
                  Accounting definitions &amp; transmission
                </summary>
                <div className="mt-2 space-y-2 leading-relaxed">
                  <p>{t("money.stockExplanation")}</p>
                  <p>
                    Lending reserves are what commercial banks hold to back their loans; the FX
                    tab&apos;s reserve balance is the central bank&apos;s own holding, a different
                    figure. Net explicit money creation is money this bank has created minus money
                    it has retired through its own operations: QE and QT, treasury advances,
                    liquidity injections, bond purchases and savings interest. It does not include
                    money the wider economy creates through lending, so it can be tiny beside the
                    monetary stock.
                  </p>
                  {data.newHouseholdIncomeLifetime != null && (
                    <p>
                      New household income is new money paid to households each turn while the
                      economy grows: twice the annual real growth rate as a share of their income,
                      at most 3%, and nothing while the economy shrinks.
                    </p>
                  )}
                  <p>{t("money.transmission")}</p>
                  {growth == null && (
                    <>
                      <p>{t("money.collecting")}</p>
                      <p>
                        {t(
                          data.accountingVersion === MONEY_ACCOUNTING_VERSION
                            ? "money.transition"
                            : "money.legacy"
                        )}
                      </p>
                    </>
                  )}
                </div>
              </details>
            </CentralBankSection>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return <CentralBankRow label={label} value={<span className="font-mono">{value}</span>} />;
}

function ShareRow({ label, value, share }: { label: string; value: string; share: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-card-border/50 py-1 text-body-sm last:border-b-0">
      <span className="min-w-0 truncate text-foreground">{label}</span>
      <span className="flex shrink-0 items-baseline gap-3 font-mono tabular-nums">
        <span className="w-12 text-right text-body-sm text-muted">{share}</span>
        <span className="font-semibold text-foreground">{value}</span>
      </span>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-body-sm text-muted">{label}</div>
      <div className="mt-0.5 truncate font-mono text-body-sm font-semibold tabular-nums text-foreground">
        {value}
      </div>
    </div>
  );
}

function QuoteStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-body-sm text-muted">{label}</div>
      <div className="font-mono text-body-sm font-semibold tabular-nums text-foreground">
        {value}
      </div>
    </div>
  );
}
