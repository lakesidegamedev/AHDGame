"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCurrency } from "@/contexts/CurrencyContext";
import { ANCHOR_RULE_RATE_NOTE, anchorRuleText } from "@/lib/bonds/anchorRuleText";
import { bondIssueIncomePreview } from "@/lib/bonds/bondIssueIncomePreview";
import { floorToBondUnits } from "@/lib/bonds/rules/issuanceUnits";
import {
  BOND_DEFAULT_CREDIT_PENALTY_TURNS,
  BOND_UNIT_FACE_VALUE,
  MAX_BOND_ISSUANCE_REVENUE_FRACTION,
  MIN_BOND_ISSUANCE_PER_ISSUE,
} from "@/lib/constants/bonds";
import {
  bondIssueInputProblem,
  bondIssueLimitText,
  bondIssueMinimum,
  bondIssueSliderMax,
  bondIssueRefusalText,
} from "@/lib/bonds/rules/bondIssueInput";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BondData, BondInfo, CorporationDetail, Financials } from "./CorporationPageTypes";
import BondHistoryPanel from "./bonds/BondHistoryPanel";
import { BondMaturityTimeline } from "./finance/BondMaturityTimeline";
import {
  DenseSection,
  InlineStatus,
  KVList,
  KVRow,
  Segmented,
  SmallButton,
  TableScroll,
  Td,
  Th,
} from "./dense/DenseKit";
import { corpIncomeBasis } from "./financials/financialsModel";
import { PrimaryUnderwritingMandateControl } from "./PrimaryUnderwritingMandateControl";

interface BondsTabProps {
  bondInfo: BondInfo | null;
  bondLoading: boolean;
  corpId: string;
  corporation: CorporationDetail;
  onRefresh: () => void;
  financials: Financials | null;
}

type BondsSubTab = "overview" | "history";

const MATURITIES = [
  { turns: 96, label: "2 years" },
  { turns: 240, label: "5 years" },
  { turns: 336, label: "7 years" },
] as const;

function BondStatus({ bond }: { bond: BondData }) {
  if (bond.matured && bond.defaultCure && bond.defaultedAtTurn != null) {
    return (
      <span
        className="text-warning"
        title={`Defaulted on turn ${bond.defaultedAtTurn}, cured on turn ${bond.defaultCure.curedAtTurn} via ${bond.defaultCure.cureMethod.replace("_", " ")}`}
      >
        Default cured
      </span>
    );
  }
  if (bond.matured && bond.defaultCure?.cureMethod === "parent_payoff") {
    return (
      <span
        className="text-muted"
        title={`Settled by parent corporation on turn ${bond.defaultCure.curedAtTurn}`}
      >
        Parent paid off
      </span>
    );
  }
  if (bond.matured) return <span className="text-muted">Matured</span>;
  if (bond.defaulted) return <span className="font-medium text-error">Default</span>;
  return <span className="text-foreground">Active</span>;
}

export default function BondsTab({
  bondInfo,
  bondLoading,
  corpId,
  corporation,
  onRefresh,
  financials,
}: BondsTabProps) {
  const { formatAmount, formatFull, toInternalFrom, formatAmountIn, displayCurrencyPreference } =
    useCurrency();
  // Corp-issued bonds + per-corp financials are in the corp's liquidCurrencyCode
  // post-v0.2.6. Normalize to ₳ + pass code so wallet-pref display governs.
  const liquidCode = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const fmtMoney = (val: number) => {
    const anchor = liquidCode ? toInternalFrom(val, liquidCode) : val;
    return formatAmount(anchor, liquidCode);
  };
  // Formatted in the BOND's currency, not the corp's. A relocation
  // re-denominates the corporation and leaves its outstanding bonds where they
  // were, so `fmtMoney` (which assumes the corp's code) labelled a pre-move
  // bond with a currency it is not in. `value` stays in anchor units so bonds
  // compare on the maturity timeline.
  const bondFace = (bond: BondData) =>
    bond.totalIssuedAnchor !== undefined
      ? {
          value: bond.totalIssuedAnchor,
          display: formatAmount(
            bond.totalIssuedAnchor,
            bond.currencyCode as CurrencyCode | undefined
          ),
        }
      : {
          value: liquidCode ? toInternalFrom(bond.totalIssued, liquidCode) : bond.totalIssued,
          display: fmtMoney(bond.totalIssued),
        };
  const router = useRouter();
  const [activeSubTab, setActiveSubTab] = useState<BondsSubTab>("overview");
  const [bondIssueFaceValue, setBondIssueFaceValue] = useState(0);
  const [bondIssueMaturity, setBondIssueMaturity] = useState(96);
  const [bondActionError, setBondActionError] = useState("");
  const [bondActionSuccess, setBondActionSuccess] = useState("");
  const [bondActionLoading, setBondActionLoading] = useState(false);
  // A request larger than the pool's upfront slice is confirmed twice: the
  // first click shows exactly what funds now and what waits.
  const [confirmOverCapacity, setConfirmOverCapacity] = useState(false);

  async function issueBond() {
    setBondActionError("");
    setBondActionSuccess("");
    setBondActionLoading(true);
    try {
      const res = await fetch(`/api/corporations/${corpId}/bonds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          faceValue: bondIssueFaceValue,
          maturityTurns: bondIssueMaturity,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setBondActionSuccess(
          `${
            typeof data.unitsUnsold === "number" && data.unitsUnsold > 0
              ? `Bond issued: ${formatAmount(data.faceValue, liquidCode)} at ${data.couponRate}% coupon. The market took ${Math.round((data.fillRatio ?? 0) * 100)}% up front; ${data.unitsUnsold.toLocaleString("en-US")} units are still placing and will fund as they sell.`
              : `Bond issued: ${formatAmount(data.faceValue, liquidCode)} at ${data.couponRate}% coupon`
          }${typeof data.underwritingFeeLocal === "number" ? ` Gross funded ${fmtMoney(data.grossPlacedLocal)}, fee ${fmtMoney(data.underwritingFeeLocal)}, net proceeds ${fmtMoney(data.issuerNetLocal)}.` : ""}`
        );
        setBondIssueFaceValue(0);
        setConfirmOverCapacity(false);
        onRefresh();
      } else {
        setBondActionError(bondIssueRefusalText(data, "Failed to issue bond"));
      }
    } catch {
      setBondActionError("Network error");
    } finally {
      setBondActionLoading(false);
    }
  }

  const viewToggle = (
    <Segmented
      ariaLabel="Bonds view"
      options={[
        { value: "overview", label: "Bonds" },
        { value: "history", label: "Bond history" },
      ]}
      value={activeSubTab}
      onChange={setActiveSubTab}
    />
  );

  if (activeSubTab === "history") {
    return (
      <div className="space-y-4">
        {viewToggle}
        {/* Single mount-gate on `bondInfo`: defers the panel's first fetch
            until parent corp data is ready (avoids the null→data transition
            that would cause a duplicate fetch). The panel's own internal
            skeleton handles the bond-history fetch loading state, so there
            is no double flash from a separate BondsTab skeleton. */}
        {bondInfo ? (
          <BondHistoryPanel corpId={corpId} refreshKey={bondInfo} />
        ) : !bondLoading ? (
          <p className="py-2 text-body-sm text-muted">Bond data not available.</p>
        ) : null}
      </div>
    );
  }

  if (bondLoading) {
    return (
      <div className="space-y-4">
        {viewToggle}
        <div className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }

  if (!bondInfo) {
    return (
      <div className="space-y-4">
        {viewToggle}
        <p className="py-2 text-body-sm text-muted">Bond data not available.</p>
      </div>
    );
  }

  // Closed paper (matured, refinanced or otherwise retired) stays in the API
  // payload for credit and notice consumers, but "Outstanding bonds" must list
  // only what is still live. Closed issues remain reachable from Bond history.
  const outstandingBonds = bondInfo.bonds.filter((bond) => !bond.matured);
  const closedBondCount = bondInfo.bonds.length - outstandingBonds.length;

  const ceoShares = corporation.ceoCharacterId
    ? (corporation.shareholders.find((sh) => sh.characterId === corporation.ceoCharacterId)
        ?.shares ?? 0)
    : 0;
  const ceoStake =
    !corporation.isPrivate && corporation.totalShares > 0 ? ceoShares / corporation.totalShares : 0;
  const ratingTitle =
    ceoStake > 0.65
      ? `CEO holds ${(ceoStake * 100).toFixed(1)}% of the shares. Holding more than 65% costs the company one credit rating grade.`
      : undefined;

  const couponFor = (turns: number): number | null => {
    const rate =
      bondInfo.creditRating.couponRatesByDuration?.[turns as 96 | 240 | 336] ??
      bondInfo.creditRating.effectiveCouponRate;
    return typeof rate === "number" && Number.isFinite(rate) ? rate : null;
  };

  return (
    <div className="space-y-6">
      {viewToggle}
      {corporation.primaryUnderwritingEnabled === true && bondInfo.isCeo && (
        <PrimaryUnderwritingMandateControl corpId={corpId} />
      )}

      {bondInfo.imfFacility && (
        <DenseSection title="IMF restructuring facility" meta="replaces the retired bonds">
          <p className="py-1 text-body-sm text-muted">
            This corporation&apos;s previous corporate bonds were retired and consolidated into this
            IMF facility as part of the bailout, so the debt is tracked here instead of as tradable
            bonds. New corporate bonds cannot be issued until the IMF program ends.
          </p>
          <KVList className="grid gap-x-8 sm:grid-cols-2">
            <KVRow
              label="Facility principal"
              value={fmtMoney(bondInfo.imfFacility.principalOutstanding)}
            />
            <KVRow
              label="Annual rate"
              value={`${bondInfo.imfFacility.annualRatePercent.toFixed(2)}%`}
            />
            <KVRow
              label="Turns until paid off"
              value={bondInfo.imfFacility.amortizationTurnsRemaining}
            />
            <KVRow
              label="Income capture (max payment share)"
              value={`${bondInfo.imfFacility.incomeCapturePercent}%`}
            />
          </KVList>
        </DenseSection>
      )}

      {/* Issue bonds (CEO only; hidden during IMF, which matches the POST guard) */}
      {bondInfo.isCeo &&
        !bondInfo.imfFacility &&
        (() => {
          // Slider operates in ₳ anchor units, so no conversion is needed.
          const parsedFaceValue = bondIssueFaceValue;
          // Minimum is clamped server-side to the corp's own ceiling, so a
          // small corp can issue below ₳100,000 (ticket #1083).
          const couponRate = couponFor(bondIssueMaturity);
          if (couponRate == null) return null;
          // Headroom and the issuance ceiling both come from the server, the only
          // place all three rules live (per-issuance cap, 2x going-concern equity,
          // 1x exit equity). Re-deriving one here lets the quoted ceiling drift
          // from the enforced one. Fallbacks cover an older deploy's response.
          const unitFace = bondInfo.bondUnitFaceAnchor ?? 1_000;
          const toBondUnits = (v: number) => Math.max(0, floorToBondUnits(v, unitFace));
          const maxIssuableDebt =
            bondInfo.debtHeadroom !== undefined
              ? toBondUnits(bondInfo.debtHeadroom)
              : bondInfo.creditDiagnostics
                ? toBondUnits(bondInfo.creditDiagnostics.totalEquity * 2 - bondInfo.totalDebt)
                : null;
          // Per-issuance cap: the larger of 25% of annual revenue and the flat floor.
          const perIssuanceCap = bondInfo.maxPerIssuance ?? MIN_BOND_ISSUANCE_PER_ISSUE;

          // NOT floored to bond units: the server guarantees
          // `minIssuance <= maxAllowedIssuance`, and flooring the ceiling
          // alone can push it under the minimum for a corp whose headroom
          // sits between the dust floor and the flat minimum, leaving it
          // with no legal issuance at all. The slider still steps in
          // whole bond units (1,000 face in the bond's own currency); only its
          // endpoint is exact.
          const effectiveCap =
            bondInfo.maxAllowedIssuance !== undefined
              ? Math.max(0, bondInfo.maxAllowedIssuance)
              : maxIssuableDebt !== null
                ? Math.min(perIssuanceCap, maxIssuableDebt)
                : perIssuanceCap;
          const limitedByExitEquity = bondInfo.issuanceLimitedBy === "exitEquity";
          // Server clamps the minimum to the corp's own ceiling, so a small corp
          // can issue below ₳100,000 rather than being locked out. `bondsAvailable`
          // is false below the dust floor.
          const effectiveMin = bondIssueMinimum(bondInfo.minIssuance);
          const sliderMax = bondIssueSliderMax(effectiveCap, effectiveMin);
          const bondsUnavailable = bondInfo.bondsAvailable === false;
          const cooldown = bondInfo.cooldownTurnsRemaining;
          // Cash the pool will actually hand over at issuance, in ₳. Null when
          // the world has no pool for this currency (the whole issue funds).
          const fundableNow = bondInfo.primaryMarket?.hasPool
            ? bondInfo.primaryMarket.fundableNowAnchor
            : null;
          const poolCashNow =
            bondInfo.primaryMarket?.hasPool &&
            typeof bondInfo.primaryMarket.poolCashAnchor === "number"
              ? bondInfo.primaryMarket.poolCashAnchor
              : null;
          const singleIssueSharePct = Math.round(
            (bondInfo.primaryMarket?.singleIssueShare ?? 0.2) * 100
          );
          const placementShare = bondInfo.primaryMarket?.unsoldPlacementSharePerTurn ?? 0;
          const placementSharePct = Math.round(placementShare * 100);
          // What lands at issuance and what is left to place, in ₳.
          const upfrontFunded =
            fundableNow === null ? parsedFaceValue : Math.min(parsedFaceValue, fundableNow);
          const upfrontShortfall =
            fundableNow !== null && parsedFaceValue > fundableNow
              ? parsedFaceValue - fundableNow
              : 0;
          const placementPerTurn = placementShare > 0 ? parsedFaceValue * placementShare : 0;
          const turnsToPlace =
            upfrontShortfall > 0 && placementPerTurn > 0
              ? Math.ceil(upfrontShortfall / placementPerTurn)
              : null;
          // parsedFaceValue is ₳; formatAmountIn takes anchor and formats in a specific currency.
          const inLiquid = (anchor: number) =>
            liquidCode ? formatAmountIn(anchor, liquidCode) : formatFull(anchor);
          const nativeDisplay = inLiquid(parsedFaceValue);
          const userPrefDisplay = formatAmount(parsedFaceValue);
          const showParens =
            !!liquidCode &&
            displayCurrencyPreference !== "local" &&
            nativeDisplay !== userPrefDisplay;
          // Every figure on the card shares one form: the bond currency, then the
          // viewer's display currency when it differs.
          const both = (anchor: number) => {
            const native = inLiquid(anchor);
            const pref = formatAmount(anchor);
            return showParens && native !== pref ? `${native} (${pref})` : native;
          };
          const sliderDisabled = effectiveCap === 0 || bondsUnavailable || cooldown > 0;
          const inputProblem = bondIssueInputProblem({
            faceValue: parsedFaceValue,
            minimum: effectiveMin,
            maximum: sliderMax,
          });
          const isValidInput = inputProblem === null;

          const preview = isValidInput
            ? (() => {
                const retainedLocal = financials ? corpIncomeBasis(financials).retained : 0;
                const retainedAnchor = financials
                  ? liquidCode
                    ? toInternalFrom(retainedLocal, liquidCode)
                    : retainedLocal
                  : 0;
                return bondIssueIncomePreview({
                  retainedDaily: retainedAnchor,
                  couponRatePercent: couponRate,
                  faceValue: parsedFaceValue,
                });
              })()
            : null;

          return (
            <DenseSection
              title="Issue bonds"
              meta={cooldown > 0 ? `cooldown, ${cooldown} turns left` : "CEO"}
            >
              <div className="grid gap-x-8 gap-y-4 pt-1 md:grid-cols-[minmax(0,1fr)_320px]">
                <div className="min-w-0 space-y-3">
                  <p className="text-body-sm text-muted">
                    The bond market pool buys part of the issue with its own cash at issuance, and
                    you are credited for exactly those units. The rest stays unsold and places as
                    the pool has cash; unsold units carry no coupon and are not debt until they
                    sell. Coupons and the maturity repayment are charged on the units that placed.
                    The slider ceiling is a borrowing limit, not cash the pool is holding.
                  </p>
                  {/* The default trigger is the one thing the issue flow never
                      said out loud. `bondTurn` folds the maturity debit into
                      the same negative-liquid-capital test as the coupon, so a
                      repayment a CEO has not saved for is itself the default. */}
                  <p className="text-body-sm text-foreground">
                    <span className="font-semibold text-warning">
                      Keep liquid capital positive.
                    </span>{" "}
                    If a coupon or a maturity repayment drives liquid capital below zero and this
                    corporation cannot cover its debt from what it could realize by selling up, the
                    bond defaults. Holders are marked down to $0.10 on the dollar, and the credit
                    score is pinned to CCC for {BOND_DEFAULT_CREDIT_PENALTY_TURNS} turns.
                  </p>
                  {cooldown > 0 && (
                    <p className="text-body-sm text-warning">
                      Cooldown: {cooldown} turns remaining before the next issue.
                    </p>
                  )}

                  <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
                    <label className="flex min-w-0 flex-1 basis-64 flex-col gap-1 text-body-sm text-muted">
                      <span className="flex items-baseline justify-between gap-2">
                        <span>Face value</span>
                        <span className="font-mono text-body-sm font-medium tabular-nums text-foreground">
                          {nativeDisplay}
                          {showParens && (
                            <span className="ml-1 font-normal text-muted">({userPrefDisplay})</span>
                          )}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={sliderMax}
                        step={unitFace}
                        value={bondIssueFaceValue}
                        onChange={(e) => {
                          setBondIssueFaceValue(Number(e.target.value));
                          setBondActionError("");
                          setConfirmOverCapacity(false);
                        }}
                        aria-valuetext={nativeDisplay}
                        disabled={sliderDisabled}
                        className="w-full accent-primary disabled:opacity-40"
                      />
                      <span className="flex justify-between font-mono text-body-sm tabular-nums">
                        <span>0</span>
                        <span>{inLiquid(sliderMax)}</span>
                      </span>
                      {fundableNow !== null &&
                        fundableNow > 0 &&
                        sliderMax > 0 &&
                        fundableNow < sliderMax && (
                          <span
                            aria-hidden="true"
                            title={`The pool funds up to ${inLiquid(fundableNow)} at issuance`}
                            className="relative block h-4"
                          >
                            <span
                              className="absolute -top-1 -translate-x-1/2 text-body-sm text-warning"
                              style={{
                                left: `${Math.min(100, (fundableNow / sliderMax) * 100)}%`,
                              }}
                            >
                              ▴
                            </span>
                          </span>
                        )}
                    </label>
                    <label className="flex flex-col gap-1 text-body-sm text-muted">
                      Maturity
                      <select
                        value={bondIssueMaturity}
                        onChange={(e) => {
                          setBondIssueMaturity(Number(e.target.value));
                          setConfirmOverCapacity(false);
                        }}
                        className="h-7 rounded-md border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
                      >
                        {MATURITIES.map((m) => {
                          const coupon = couponFor(m.turns);
                          return (
                            <option key={m.turns} value={m.turns}>
                              {m.label}
                              {coupon == null ? "" : `, ${coupon.toFixed(2)}%`}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    <SmallButton
                      tone="primary"
                      onClick={() => {
                        if (upfrontShortfall > 0 && !confirmOverCapacity) {
                          setConfirmOverCapacity(true);
                          return;
                        }
                        void issueBond();
                      }}
                      disabled={
                        bondActionLoading || cooldown > 0 || !isValidInput || confirmOverCapacity
                      }
                    >
                      {bondActionLoading ? "Issuing..." : "Issue bonds"}
                    </SmallButton>
                  </div>

                  {confirmOverCapacity && upfrontShortfall > 0 && fundableNow !== null && (
                    <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-body-sm">
                      <p className="text-foreground">
                        <span className="font-semibold text-warning">
                          This issue is larger than the market will fund now.
                        </span>{" "}
                        You would receive{" "}
                        <span className="font-mono tabular-nums">{both(upfrontFunded)}</span> at
                        issuance, and{" "}
                        <span className="font-mono tabular-nums">{both(upfrontShortfall)}</span>{" "}
                        would stay unsold and place over later turns
                        {turnsToPlace !== null
                          ? `, about ${turnsToPlace} turns if the pool stays liquid`
                          : ""}
                        . The cooldown starts now either way.
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <SmallButton
                          tone="primary"
                          onClick={() => void issueBond()}
                          disabled={bondActionLoading}
                        >
                          {bondActionLoading
                            ? "Issuing..."
                            : `Issue anyway, ${inLiquid(upfrontFunded)} now`}
                        </SmallButton>
                        <SmallButton
                          onClick={() => setConfirmOverCapacity(false)}
                          disabled={bondActionLoading}
                        >
                          Cancel
                        </SmallButton>
                      </div>
                    </div>
                  )}

                  {bondsUnavailable ? (
                    <p className="text-body-sm text-error">
                      {limitedByExitEquity
                        ? "No borrowing capacity yet. Build plants this corporation could sell."
                        : "Too small to issue bonds yet. Build more equity headroom."}
                    </p>
                  ) : parsedFaceValue < effectiveMin ? (
                    <p className="text-body-sm text-muted">
                      Minimum{" "}
                      <span className="font-mono tabular-nums">
                        {anchorRuleText(effectiveMin, both(effectiveMin))}
                      </span>
                      , in whole units, each with a face value of{" "}
                      <span className="font-mono tabular-nums">
                        {fmtMoney(BOND_UNIT_FACE_VALUE)}
                      </span>
                      . The converted amount moves with the exchange rate.
                    </p>
                  ) : null}

                  {fundableNow !== null && !bondsUnavailable && parsedFaceValue > 0 && (
                    <div
                      className={`rounded-lg border p-3 text-body-sm ${
                        upfrontShortfall > 0
                          ? "border-warning/40 bg-warning/10"
                          : "border-card-border/80 bg-muted-bg/25"
                      }`}
                    >
                      <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                        <span className="text-muted">Funded at issuance</span>
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {both(upfrontFunded)}
                        </span>
                        {upfrontShortfall > 0 && (
                          <>
                            <span className="text-muted">Places over later turns</span>
                            <span className="font-mono font-semibold tabular-nums text-warning">
                              {both(upfrontShortfall)}
                            </span>
                          </>
                        )}
                      </p>
                      {upfrontShortfall > 0 && (
                        <p className="mt-1 text-foreground">
                          At your credit rating the pool funds at most{" "}
                          <span className="font-mono tabular-nums">{inLiquid(fundableNow)}</span> of
                          one issue up front. The unsold part sells at up to {placementSharePct}% of
                          the face value,{" "}
                          <span className="font-mono tabular-nums">
                            {inLiquid(placementPerTurn)}
                          </span>{" "}
                          a turn
                          {turnsToPlace !== null ? `, about ${turnsToPlace} turns` : ""} while the
                          pool has cash. Unsold units pay no coupon and are not debt until they
                          sell.
                        </p>
                      )}
                    </div>
                  )}

                  {fundableNow !== null && !bondsUnavailable && (
                    <p className="text-body-sm text-muted">
                      {poolCashNow !== null ? (
                        <>
                          The bond market pool, shared by every issuer, holds about{" "}
                          <span className="font-mono tabular-nums">{inLiquid(poolCashNow)}</span> in
                          total cash. At your credit rating, up to{" "}
                          <span className="font-mono tabular-nums">{inLiquid(fundableNow)}</span>{" "}
                          can fund this issue up front (single corporate issues are capped at{" "}
                          {singleIssueSharePct}% of pool liquidity cash). That is a market limit,
                          not your borrowing limit.
                        </>
                      ) : (
                        <>
                          The bond market pool, shared by every issuer, can fund up to{" "}
                          <span className="font-mono tabular-nums">{inLiquid(fundableNow)}</span> of
                          this issue up front. That is a market limit, not your borrowing limit.
                        </>
                      )}
                    </p>
                  )}

                  <InlineStatus message={bondActionError} tone="error" />
                  <InlineStatus message={bondActionSuccess} tone="success" />
                </div>

                <div className="min-w-0 space-y-4">
                  {(() => {
                    // Display whole-unit ceilings consistently when flooring stays above
                    // the legal minimum so "You can issue now" and "Debt room left"
                    // never disagree by a few hundred dollars.
                    const displayCap =
                      toBondUnits(effectiveCap) >= effectiveMin
                        ? toBondUnits(effectiveCap)
                        : effectiveCap;
                    const displayDebtRoom =
                      maxIssuableDebt !== null
                        ? maxIssuableDebt
                        : bondInfo.debtHeadroom !== undefined
                          ? toBondUnits(bondInfo.debtHeadroom)
                          : null;
                    const eq = bondInfo.exitEquityBreakdown;
                    const db = bondInfo.debtBreakdown;
                    const assetParts: string[] = [];
                    if (eq) {
                      if (eq.cashNetOfArrears !== 0) {
                        assetParts.push(`Cash ${formatAmount(eq.cashNetOfArrears)}`);
                      }
                      if (eq.sectorAssets > 0) {
                        assetParts.push(`Sectors ${formatAmount(eq.sectorAssets)}`);
                      }
                      if (eq.heldBonds > 0) {
                        assetParts.push(`Held bonds ${formatAmount(eq.heldBonds)}`);
                      }
                    }
                    const debtParts: string[] = [];
                    if (db) {
                      if (db.bonds > 0) debtParts.push(`Bonds ${formatAmount(db.bonds)}`);
                      if (db.loans > 0) debtParts.push(`Bank loans ${formatAmount(db.loans)}`);
                      if (db.arrears > 0) debtParts.push(`Payables ${formatAmount(db.arrears)}`);
                      if (db.imf > 0) debtParts.push(`IMF ${formatAmount(db.imf)}`);
                    }
                    const minFloorRuleText = anchorRuleText(
                      MIN_BOND_ISSUANCE_PER_ISSUE,
                      formatAmount(MIN_BOND_ISSUANCE_PER_ISSUE)
                    );
                    const revenuePct = Math.round(MAX_BOND_ISSUANCE_REVENUE_FRACTION * 100);
                    return (
                      <>
                        <KVList>
                          <KVRow
                            label="Rating"
                            value={bondInfo.creditRating.rating}
                            title={ratingTitle}
                            hint={ratingTitle ? "CEO stake penalty" : undefined}
                          />
                          <KVRow
                            label={`Coupon, ${MATURITIES.find((m) => m.turns === bondIssueMaturity)?.label ?? `${bondIssueMaturity} turns`}`}
                            value={`${couponRate.toFixed(2)}%`}
                          />
                          <KVRow
                            label="You can issue now"
                            value={
                              <span className="font-semibold text-foreground">
                                {formatFull(displayCap)}
                              </span>
                            }
                            title={`The most one bond issue can be today, and the slider's maximum. Set by ${bondIssueLimitText(bondInfo.issuanceLimitedBy)}.`}
                            hint={`Limited by ${bondIssueLimitText(bondInfo.issuanceLimitedBy)}`}
                          />
                        </KVList>

                        <div className="rounded-lg border border-card-border/80 bg-muted-bg/25 p-3 space-y-2">
                          <p className="text-body-sm font-medium uppercase tracking-wider text-muted">
                            Borrowing capacity breakdown
                          </p>
                          <KVList>
                            {bondInfo.exitEquity !== undefined && (
                              <KVRow
                                label="Asset liquidation cap"
                                value={formatFull(bondInfo.exitEquity)}
                                hint={
                                  assetParts.length > 0
                                    ? assetParts.join(" · ")
                                    : "Cash + sector assets + held bonds"
                                }
                                title="Maximum total debt backed by what creditors could recover from this corporation's assets today."
                              />
                            )}
                            {bondInfo.totalDebt > 0 && (
                              <KVRow
                                label="Less: total existing debt"
                                value={
                                  <span className="text-error">
                                    −{formatFull(bondInfo.totalDebt)}
                                  </span>
                                }
                                hint={debtParts.length > 0 ? debtParts.join(" · ") : undefined}
                              />
                            )}
                            {displayDebtRoom !== null && (
                              <KVRow
                                label="Debt room left"
                                title="Total borrowing headroom remaining before hitting your asset liquidation or 2× equity limit."
                                value={
                                  displayDebtRoom === 0 ? (
                                    <span className="text-error">At debt limit</span>
                                  ) : (
                                    <span className="font-semibold text-foreground">
                                      {formatFull(displayDebtRoom)}
                                    </span>
                                  )
                                }
                              />
                            )}
                            <KVRow
                              label="Per-issue cap"
                              value={formatFull(perIssuanceCap)}
                              hint={`${revenuePct}% of annual revenue (min ${formatAmount(MIN_BOND_ISSUANCE_PER_ISSUE)})`}
                              title={`${revenuePct}% of annual revenue, but never less than ${minFloorRuleText}. ${ANCHOR_RULE_RATE_NOTE} Debt room left sets a lower limit whenever it is smaller.`}
                            />
                          </KVList>
                          {limitedByExitEquity && bondInfo.exitEquity !== undefined && (
                            <p className="pt-1 text-body-sm text-muted">
                              Total debt (bonds + bank loans) cannot exceed your asset liquidation
                              cap ({formatFull(bondInfo.exitEquity)}). Building capacity, holding
                              cash, paying down bank loans, or buying bonds all expand room.
                            </p>
                          )}
                        </div>
                      </>
                    );
                  })()}

                  {/* Live impact preview (realized retained vs new coupon,
                      ticket #1109). The principal line is the number the
                      coupon row does not contain: face value is repaid whole
                      on a single turn, so showing only interest priced the
                      cheap half of the debt and hid the expensive half. */}
                  {preview && (
                    <div>
                      <h3 className="border-b border-card-border pb-1 text-body-lg font-medium text-muted">
                        If issued
                      </h3>
                      <KVList>
                        <KVRow
                          label="Coupon cost per day (24 turns)"
                          value={
                            <span className="text-error">
                              ({formatAmount(Math.round(preview.dailyCost))})
                            </span>
                          }
                          hint={`${formatAmount(Math.round(preview.annualCost))}/yr`}
                        />
                        {financials && (
                          <>
                            <KVRow
                              label="Income per turn, before"
                              value={
                                <span
                                  className={
                                    preview.incomeBeforePerTurn >= 0 ? "text-success" : "text-error"
                                  }
                                >
                                  {formatAmount(Math.round(preview.incomeBeforePerTurn))}
                                </span>
                              }
                            />
                            <KVRow
                              label="Income per turn, after"
                              value={
                                <span
                                  className={
                                    preview.staysProfitable ? "text-success" : "text-error"
                                  }
                                >
                                  {formatAmount(Math.round(preview.incomeAfterPerTurn))}
                                </span>
                              }
                            />
                          </>
                        )}
                        <KVRow
                          label="Principal due at maturity"
                          value={
                            <span className="text-error">({formatAmount(parsedFaceValue)})</span>
                          }
                          hint="one payment"
                        />
                        <KVRow
                          label="Repaid on"
                          value={`Turn ${(bondInfo.currentTurn + bondIssueMaturity).toLocaleString("en-US")}`}
                          hint={`in ${bondIssueMaturity} turns`}
                        />
                      </KVList>
                    </div>
                  )}
                </div>
              </div>
            </DenseSection>
          );
        })()}

      <DenseSection
        title="Outstanding bonds"
        meta={
          outstandingBonds.length > 0
            ? `${outstandingBonds.length} ${outstandingBonds.length === 1 ? "issue" : "issues"}`
            : undefined
        }
      >
        <p className="py-1 text-body-sm text-muted">
          Tradable corporate bonds issued by this corporation. Each unit has a face value of{" "}
          {fmtMoney(BOND_UNIT_FACE_VALUE)}, and the face value below is repaid in full on the
          maturity turn, out of liquid capital, in one payment.
          {bondInfo.imfFacility && " IMF facility debt is shown above, not in this table."}
        </p>
        {outstandingBonds.length === 0 ? (
          bondInfo.imfFacility ? (
            <p className="py-2 text-body-sm text-muted">
              No tradable bonds on issue. Outstanding debt from the old bond issues is now the IMF
              facility. New tradable bonds may appear here if the company issues them later; the
              facility is separate from this table.
            </p>
          ) : closedBondCount > 0 ? (
            <p className="py-2 text-body-sm text-muted">
              {`No outstanding bonds. ${closedBondCount} matured ${
                closedBondCount === 1 ? "issue is" : "issues are"
              } settled and listed under Bond history.`}
            </p>
          ) : (
            <p className="py-2 text-body-sm text-muted">No bonds issued yet.</p>
          )
        ) : (
          <>
            <BondMaturityTimeline
              bonds={outstandingBonds}
              currentTurn={bondInfo.currentTurn}
              toDisplay={bondFace}
            />
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Coupon</Th>
                    <Th align="right">Face value</Th>
                    <Th align="right" title="Market price as a share of face value">
                      Price
                    </Th>
                    <Th align="right">Maturity</Th>
                    <Th align="right" title="Units available to buy">
                      Float
                    </Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {outstandingBonds.map((bond) => {
                    const href = `/bond/${bond._id}`;
                    return (
                      <tr
                        key={bond._id}
                        className="cursor-pointer hover:bg-card-elevated/50"
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest("a")) return;
                          router.push(href);
                        }}
                      >
                        <Td className="font-mono">
                          <Link href={href} className="text-foreground hover:underline">
                            {bond.couponRate.toFixed(2)}%
                          </Link>
                        </Td>
                        <Td align="right">{bondFace(bond).display}</Td>
                        <Td
                          align="right"
                          className={
                            bond.marketPrice > 1
                              ? "text-success"
                              : bond.marketPrice < 0.95
                                ? "text-error"
                                : "text-foreground"
                          }
                        >
                          {(bond.marketPrice * 100).toFixed(2)}%
                        </Td>
                        <Td align="right">
                          {bond.matured
                            ? "Matured"
                            : bond.defaulted
                              ? "Default"
                              : `${bond.turnsRemaining} turns`}
                        </Td>
                        <Td align="right">{bond.publicFloat.toLocaleString("en-US")}</Td>
                        <Td>
                          <BondStatus bond={bond} />
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          </>
        )}
      </DenseSection>
    </div>
  );
}
