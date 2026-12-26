"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  billStatusLabel,
  officeTypeLabel,
  swayDirectionLabel,
  swayModeDescription,
  swayModeLabel,
  swayStatusLabel,
} from "@/lib/pacs/labels";
import {
  formatPacMoney,
  projectPayoutSplit,
  projectScrutinyImpact,
  raceSpendSummary,
} from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";
import {
  PAC_BTN_PRIMARY,
  PAC_INPUT_CLASS,
  PAC_SELECT_CLASS,
  PacEntityLink,
  PacSectionHeader,
  PacSegmentedControl,
} from "./PacUi";
import type {
  PacAdCandidateOption,
  PacAdQuoteTarget,
  PacAdStateOption,
  PacBillOption,
  PacGroupDetail,
  PacSwayTarget,
} from "./types";

interface PacLeaderDeskTabProps {
  detail: PacGroupDetail;
  busy: boolean;
  bills: PacBillOption[];
  adCandidates: PacAdCandidateOption[];
  adStates: PacAdStateOption[];
  onSaveDisbursement: (pct: number) => Promise<void>;
  onPlaceSway: (payload: {
    billId: string;
    targetKind: "character" | "npp";
    targetId: string;
    direction: "for" | "against";
    mode: "conditional" | "upfront";
    amount: number;
  }) => Promise<void>;
  onPurchaseAds: (payload: {
    candidateId: string;
    stateId: string;
    dimension: string;
    bucket: string;
    count: number;
    direction: "support" | "oppose";
    citedBillId?: string;
  }) => Promise<void>;
}

export function PacLeaderDeskTab({
  detail,
  busy,
  bills,
  adCandidates,
  adStates,
  onSaveDisbursement,
  onPlaceSway,
  onPurchaseAds,
}: PacLeaderDeskTabProps) {
  const { group, rules } = detail;
  const countryId = group.countryId;

  // Member payout share (null draft tracks live server value until edited)
  const [disbursementDraft, setDisbursementDraft] = useState<number | null>(null);
  const effectiveDisbursement = disbursementDraft ?? group.disbursementPct;
  const payoutSplit = projectPayoutSplit(
    group.unallocatedReceipts,
    effectiveDisbursement,
    rules.maxDisbursementPct
  );

  // Sway a bill
  const [swayBillId, setSwayBillId] = useState("");
  const effectiveSwayBillId = useMemo(
    () =>
      bills.some((bill) => bill.billId === swayBillId) ? swayBillId : (bills[0]?.billId ?? ""),
    [bills, swayBillId]
  );
  const [swayTargetsState, setSwayTargetsState] = useState<{
    billId: string;
    targets: PacSwayTarget[];
    allVoted: boolean;
    error: string | null;
  }>({ billId: "", targets: [], allVoted: false, error: null });
  const [swayTargetKey, setSwayTargetKey] = useState("");
  const [swayDirection, setSwayDirection] = useState<"for" | "against">("for");
  const [swayMode, setSwayMode] = useState<"conditional" | "upfront">("conditional");
  const [swayAmount, setSwayAmount] = useState(() => String(rules.minSwayOffer));

  useEffect(() => {
    if (!effectiveSwayBillId) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(
          `/api/pacs/${group.id}/sway/options?billId=${effectiveSwayBillId}`,
          { cache: "no-store" }
        );
        const json = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          setSwayTargetsState({
            billId: effectiveSwayBillId,
            targets: [],
            allVoted: false,
            error: apiErrorText(json, "Could not load legislators for this bill."),
          });
          return;
        }
        const raw = (json.targets as PacSwayTarget[]) ?? [];
        const unvoted = raw.filter((target) => !target.hasVoted);
        setSwayTargetsState({
          billId: effectiveSwayBillId,
          targets: unvoted,
          allVoted: raw.length > 0 && unvoted.length === 0,
          error: null,
        });
      } catch {
        if (!cancelled) {
          setSwayTargetsState({
            billId: effectiveSwayBillId,
            targets: [],
            allVoted: false,
            error: "Could not load legislators for this bill.",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [group.id, effectiveSwayBillId, detail.swayOffers.length]);

  const loadingTargets = Boolean(
    effectiveSwayBillId && swayTargetsState.billId !== effectiveSwayBillId
  );
  const swayTargets =
    effectiveSwayBillId && swayTargetsState.billId === effectiveSwayBillId
      ? swayTargetsState.targets
      : [];
  const allLegislatorsVoted =
    Boolean(effectiveSwayBillId) &&
    swayTargetsState.billId === effectiveSwayBillId &&
    swayTargetsState.allVoted;
  const targetsError =
    effectiveSwayBillId && swayTargetsState.billId === effectiveSwayBillId
      ? swayTargetsState.error
      : null;
  const effectiveSwayTargetKey = swayTargets.some(
    (target) => `${target.kind}:${target.id}` === swayTargetKey
  )
    ? swayTargetKey
    : swayTargets[0]
      ? `${swayTargets[0].kind}:${swayTargets[0].id}`
      : "";

  const parsedSwayAmount = Math.round(Number(swayAmount) || 0);
  const swayScrutiny = projectScrutinyImpact(
    group.scrutiny,
    rules.scrutinyPerSwayOffer,
    rules.scrutinyThreshold,
    group.restricted
  );
  const swayDisabledReason = group.restricted
    ? `Blocked by scrutiny until T${group.restrictedUntilTurn}`
    : group.actionBudget < rules.swayActionCost
      ? `Needs ${rules.swayActionCost} AP`
      : parsedSwayAmount < rules.minSwayOffer || parsedSwayAmount > rules.maxSwayOffer
        ? `Offer must be ${formatPacMoney(rules.minSwayOffer, countryId)} to ${formatPacMoney(rules.maxSwayOffer, countryId)}`
        : parsedSwayAmount > group.treasury
          ? "Insufficient treasury funds"
          : !effectiveSwayBillId || !effectiveSwayTargetKey
            ? "Select an open bill and legislator"
            : null;

  // Disclosed campaign ads
  const [adCandidateId, setAdCandidateId] = useState("");
  const [adStateId, setAdStateId] = useState("");
  const [adDirection, setAdDirection] = useState<"support" | "oppose">("support");
  const [adCitedBillId, setAdCitedBillId] = useState("");
  const [adCountInput, setAdCountInput] = useState("1");
  const [adQuoteState, setAdQuoteState] = useState<{
    key: string;
    targets: PacAdQuoteTarget[];
    actionCost: number;
    error: string | null;
  }>({ key: "", targets: [], actionCost: 1, error: null });
  const [adTargetKey, setAdTargetKey] = useState("");
  const [quoteRefreshTick, setQuoteRefreshTick] = useState(0);

  const selectedCandidate = useMemo(
    () => adCandidates.find((row) => row.candidateId === adCandidateId) ?? adCandidates[0] ?? null,
    [adCandidates, adCandidateId]
  );

  const effectiveAdStateId = selectedCandidate
    ? selectedCandidate.isPresidential
      ? adStateId || selectedCandidate.stateId
      : selectedCandidate.stateId
    : "";

  const parsedAdCount = useMemo(() => {
    const num = Math.floor(Number(adCountInput));
    if (!Number.isFinite(num) || num < 1) return 1;
    return Math.min(50, num);
  }, [adCountInput]);

  const quoteKey =
    selectedCandidate && effectiveAdStateId
      ? `${selectedCandidate.candidateId}:${effectiveAdStateId}:${parsedAdCount}:${adDirection}:${quoteRefreshTick}`
      : "";

  useEffect(() => {
    if (!selectedCandidate || !effectiveAdStateId || !quoteKey) return;
    let cancelled = false;
    const params = new URLSearchParams({
      candidateId: selectedCandidate.candidateId,
      stateId: effectiveAdStateId,
      count: String(parsedAdCount),
      direction: adDirection,
    });
    void (async () => {
      try {
        const response = await fetch(`/api/pacs/${group.id}/ads/quote?${params}`, {
          cache: "no-store",
        });
        const json = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          setAdQuoteState({
            key: quoteKey,
            targets: [],
            actionCost: 1,
            error: apiErrorText(json, "Could not quote campaign ads."),
          });
          return;
        }
        const targets = (json.targets as PacAdQuoteTarget[]) ?? [];
        const actionCost =
          typeof json.actionCost === "number" && json.actionCost > 0 ? json.actionCost : 1;
        setAdQuoteState({ key: quoteKey, targets, actionCost, error: null });
      } catch {
        if (!cancelled) {
          setAdQuoteState({
            key: quoteKey,
            targets: [],
            actionCost: 1,
            error: "Could not quote campaign ads.",
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [group.id, selectedCandidate, effectiveAdStateId, parsedAdCount, adDirection, quoteKey]);

  const quotingAds = Boolean(quoteKey && adQuoteState.key !== quoteKey);
  const adQuoteTargets = quoteKey && adQuoteState.key === quoteKey ? adQuoteState.targets : [];
  const adActionCostPerAd = quoteKey && adQuoteState.key === quoteKey ? adQuoteState.actionCost : 1;
  const quoteError = quoteKey && adQuoteState.key === quoteKey ? adQuoteState.error : null;
  const effectiveAdTargetKey = adQuoteTargets.some(
    (target) => `${target.dimension}:${target.bucket}` === adTargetKey && target.available
  )
    ? adTargetKey
    : (() => {
        const first = adQuoteTargets.find((target) => target.available);
        return first ? `${first.dimension}:${first.bucket}` : "";
      })();

  const selectedAdTarget =
    adQuoteTargets.find(
      (target) => `${target.dimension}:${target.bucket}` === effectiveAdTargetKey
    ) ?? null;

  const raceSpend = useMemo(() => {
    const spent = selectedCandidate
      ? (group.raceSpend[selectedCandidate.electionId] ?? selectedCandidate.spentInRace ?? 0)
      : 0;
    return raceSpendSummary(rules.perRaceSpendCap, spent);
  }, [group.raceSpend, rules.perRaceSpendCap, selectedCandidate]);

  const adTotalCost = selectedAdTarget ? Math.round(selectedAdTarget.cost * parsedAdCount) : 0;
  const adTotalAp = adActionCostPerAd * parsedAdCount;
  const adScrutiny = projectScrutinyImpact(
    group.scrutiny,
    rules.scrutinyPerAdAction * parsedAdCount,
    rules.scrutinyThreshold,
    group.restricted
  );

  const adDisabledReason = group.restricted
    ? `Blocked by scrutiny until T${group.restrictedUntilTurn}`
    : !selectedCandidate || !selectedAdTarget || !selectedAdTarget.available
      ? quotingAds
        ? "Updating ad prices..."
        : "Select an available audience"
      : adTotalCost > raceSpend.remaining
        ? "Exceeds per-race cap"
        : adTotalCost > group.treasury
          ? "Insufficient treasury funds"
          : group.actionBudget < adTotalAp
            ? `Needs ${adTotalAp} AP`
            : null;

  const apRatio = Math.min(
    100,
    Math.round((group.actionBudget / Math.max(rules.actionBudgetCap, 1)) * 100)
  );
  const scrutinyRatio = Math.min(
    100,
    Math.round((group.scrutiny / Math.max(rules.scrutinyThreshold, 1)) * 100)
  );
  const scrutinyToneClass =
    group.restricted || scrutinyRatio >= 85
      ? "bg-error"
      : scrutinyRatio >= 60
        ? "bg-warning"
        : "bg-info";
  const donorSharePct =
    payoutSplit.totalPool > 0
      ? Math.round((payoutSplit.toPlayerDonors / payoutSplit.totalPool) * 100)
      : Math.round(effectiveDisbursement * 100);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 rounded-xl border border-card-border bg-card p-4 shadow-card sm:grid-cols-2 sm:p-5">
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-body-sm">
            <span className="font-medium text-foreground">Action points</span>
            <span className="font-mono font-semibold tabular-nums text-foreground">
              {group.actionBudget} / {rules.actionBudgetCap}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-card-border/70">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${apRatio}%` }}
            />
          </div>
          <div className="text-body-sm text-muted">
            Regenerates +{rules.actionBudgetRegenPerTurn} AP per turn
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-body-sm">
            <span className="font-medium text-foreground">Public scrutiny</span>
            <span
              className={`font-mono font-semibold tabular-nums ${
                group.restricted || scrutinyRatio >= 85 ? "text-error" : "text-foreground"
              }`}
            >
              {group.scrutiny} / {rules.scrutinyThreshold}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-card-border/70">
            <div
              className={`h-full rounded-full transition-all ${scrutinyToneClass}`}
              style={{ width: `${scrutinyRatio}%` }}
            />
          </div>
          <div className="text-body-sm text-muted">
            Cools down -{rules.scrutinyDecayPerTurn}/turn. Reaching {rules.scrutinyThreshold} locks
            ads and lobbying for {rules.scrutinyRestrictionTurns} turns.
          </div>
        </div>
      </div>

      <section className="space-y-3 rounded-xl border border-card-border bg-card p-5 shadow-card">
        <PacSectionHeader
          title="Member payout share"
          meta={`Pending pool: ${formatPacMoney(payoutSplit.totalPool, countryId)}`}
          help={`Each turn, this share of new receipts is paid pro rata to player donors (up to ${formatPercent(rules.maxDisbursementPct * 100, 0)}). Companies never receive payouts.`}
        />
        <div className="grid items-center gap-4 md:grid-cols-[minmax(0,1fr)_auto]">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <input
                id="pac-disbursement-slider"
                type="range"
                min={0}
                max={Math.round(rules.maxDisbursementPct * 100)}
                value={Math.round(effectiveDisbursement * 100)}
                disabled={busy}
                onChange={(event) => setDisbursementDraft(Number(event.target.value) / 100)}
                className="flex-1 accent-primary"
                aria-label="Member payout share percent"
              />
              <span className="w-12 text-right font-mono text-body font-semibold tabular-nums text-foreground">
                {formatPercent(effectiveDisbursement * 100, 0)}
              </span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-card-border/70">
              <div
                className="h-full bg-success transition-all"
                style={{ width: `${donorSharePct}%` }}
              />
              <div
                className="h-full bg-primary/40 transition-all"
                style={{ width: `${Math.max(0, 100 - donorSharePct)}%` }}
              />
            </div>
            <p className="text-body-sm tabular-nums text-muted">
              Next turn estimate:{" "}
              <span className="font-mono font-medium text-foreground">
                {formatPacMoney(payoutSplit.toPlayerDonors, countryId)}
              </span>{" "}
              to player donors ·{" "}
              <span className="font-mono font-medium text-foreground">
                {formatPacMoney(payoutSplit.keptInTreasury, countryId)}
              </span>{" "}
              kept in treasury
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void onSaveDisbursement(effectiveDisbursement).then(() => setDisbursementDraft(null))
            }
            className={PAC_BTN_PRIMARY}
          >
            Save payout share
          </button>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="min-w-0 space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-card">
          <PacSectionHeader
            title="Sway a bill"
            meta={`${rules.swayActionCost} AP · +${rules.scrutinyPerSwayOffer} scrutiny`}
            help={`Offer a legislator campaign funds to vote for or against an active bill. Up to ${rules.maxSwayOffersPerBill} active offers per bill. NPP legislators decide automatically; player legislators respond on the bill page.`}
          />

          <div className="space-y-3 text-body-sm">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="sway-bill" className="text-muted">
                  Active bill
                </label>
                {effectiveSwayBillId && (
                  <Link
                    href={`/congress/bills/${effectiveSwayBillId}`}
                    className="font-medium text-primary hover:underline"
                  >
                    Open bill
                  </Link>
                )}
              </div>
              <select
                id="sway-bill"
                value={effectiveSwayBillId}
                disabled={busy || bills.length === 0}
                onChange={(event) => setSwayBillId(event.target.value)}
                className={`${PAC_SELECT_CLASS} mt-1`}
              >
                {bills.length === 0 ? (
                  <option value="">No open bills available for lobbying</option>
                ) : (
                  bills.map((bill) => (
                    <option key={bill.billId} value={bill.billId}>
                      {bill.title} · {billStatusLabel(bill.status)}
                      {bill.votingEndsOnTurn != null ? ` (ends T${bill.votingEndsOnTurn})` : ""}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="sway-target" className="block text-muted">
                Legislator
              </label>
              <select
                id="sway-target"
                value={effectiveSwayTargetKey}
                disabled={busy || loadingTargets || swayTargets.length === 0}
                onChange={(event) => setSwayTargetKey(event.target.value)}
                className={`${PAC_SELECT_CLASS} mt-1`}
              >
                {swayTargets.length === 0 && (
                  <option value="">
                    {loadingTargets
                      ? "Loading legislators..."
                      : allLegislatorsVoted
                        ? "All eligible legislators have already voted"
                        : effectiveSwayBillId
                          ? "No eligible legislators on this ballot"
                          : "Select an open bill first"}
                  </option>
                )}
                {swayTargets.map((target) => (
                  <option key={`${target.kind}:${target.id}`} value={`${target.kind}:${target.id}`}>
                    {target.name}
                    {target.party ? ` (${target.party})` : ""} ·{" "}
                    {officeTypeLabel(target.officeType)}
                    {target.kind === "character" ? " · Player" : ""}
                  </option>
                ))}
              </select>
              {targetsError && (
                <p role="alert" className="mt-1 text-body-sm text-error">
                  {targetsError}
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-muted">Pledged vote</div>
                <PacSegmentedControl
                  ariaLabel="Pledged vote direction"
                  value={swayDirection}
                  disabled={busy}
                  onChange={setSwayDirection}
                  options={[
                    { value: "for", label: swayDirectionLabel("for") },
                    { value: "against", label: swayDirectionLabel("against") },
                  ]}
                />
              </div>
              <div>
                <div className="mb-1 text-muted">Payment terms</div>
                <PacSegmentedControl
                  ariaLabel="Payment terms"
                  value={swayMode}
                  disabled={busy}
                  onChange={setSwayMode}
                  options={[
                    { value: "conditional", label: swayModeLabel("conditional") },
                    { value: "upfront", label: swayModeLabel("upfront") },
                  ]}
                />
              </div>
            </div>

            <p className="text-body-sm text-muted">{swayModeDescription(swayMode)}</p>

            <label htmlFor="sway-amount" className="block text-muted">
              Offer amount ({formatPacMoney(rules.minSwayOffer, countryId)} to{" "}
              {formatPacMoney(rules.maxSwayOffer, countryId)})
              <input
                id="sway-amount"
                type="number"
                inputMode="numeric"
                min={rules.minSwayOffer}
                max={rules.maxSwayOffer}
                value={swayAmount}
                disabled={busy}
                onChange={(event) => setSwayAmount(event.target.value)}
                className={`${PAC_INPUT_CLASS} mt-1 font-mono tabular-nums`}
              />
            </label>

            {adDirection === "oppose" && (
              <label htmlFor="ad-cited-bill-id" className="block text-muted">
                Cited passed bill ID (optional · +20% if candidate voted Yea/Nay)
                <input
                  id="ad-cited-bill-id"
                  type="text"
                  value={adCitedBillId}
                  disabled={busy}
                  placeholder="24-char bill ID"
                  onChange={(event) => setAdCitedBillId(event.target.value)}
                  className={`${PAC_INPUT_CLASS} mt-1 font-mono`}
                />
              </label>
            )}

            <div className="space-y-1 rounded-lg border border-card-border bg-background px-3 py-2 font-mono tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-muted">Cost</span>
                <span className="text-foreground">
                  {formatPacMoney(parsedSwayAmount, countryId)} + {rules.swayActionCost} AP
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted">Scrutiny impact</span>
                <span
                  className={
                    swayScrutiny.triggersRestriction || group.restricted
                      ? "font-semibold text-error"
                      : "text-foreground"
                  }
                >
                  {group.scrutiny} → {swayScrutiny.nextScrutiny} / {rules.scrutinyThreshold}
                  {swayScrutiny.triggersRestriction ? " (triggers lockout)" : ""}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={busy || swayDisabledReason !== null}
              onClick={() => {
                const [targetKind, targetId] = effectiveSwayTargetKey.split(":");
                if ((targetKind !== "character" && targetKind !== "npp") || !targetId) return;
                void onPlaceSway({
                  billId: effectiveSwayBillId,
                  targetKind,
                  targetId,
                  direction: swayDirection,
                  mode: swayMode,
                  amount: parsedSwayAmount,
                });
              }}
              className={`${PAC_BTN_PRIMARY} w-full`}
            >
              {swayDisabledReason ?? "Place disclosed sway offer"}
            </button>
          </div>
        </section>

        <section className="min-w-0 space-y-4 rounded-xl border border-card-border bg-card p-5 shadow-card">
          <PacSectionHeader
            title="Disclosed campaign ads"
            meta={`+${rules.scrutinyPerAdAction} scrutiny/ad`}
            help="Ads disclose this group as sponsor and follow standard targeting prices, decay, and the per-race cap."
          />

          <div className="space-y-3 text-body-sm">
            <div>
              <label htmlFor="ad-candidate" className="block text-muted">
                Candidate &amp; race
              </label>
              <select
                id="ad-candidate"
                value={selectedCandidate?.candidateId ?? ""}
                disabled={busy || adCandidates.length === 0}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setAdCandidateId(nextId);
                  const nextCand = adCandidates.find((row) => row.candidateId === nextId);
                  if (nextCand) setAdStateId(nextCand.stateId);
                }}
                className={`${PAC_SELECT_CLASS} mt-1`}
              >
                {adCandidates.length === 0 ? (
                  <option value="">No active races accepting targeted ads</option>
                ) : (
                  adCandidates.map((candidate) => (
                    <option key={candidate.candidateId} value={candidate.candidateId}>
                      {candidate.candidateName} · {candidate.electionName}
                      {candidate.isNPP ? "" : " · Player"}
                    </option>
                  ))
                )}
              </select>
            </div>

            {selectedCandidate?.isPresidential && adStates.length > 0 && (
              <div>
                <label htmlFor="ad-state" className="block text-muted">
                  Target state / region
                </label>
                <select
                  id="ad-state"
                  value={effectiveAdStateId}
                  disabled={busy}
                  onChange={(event) => setAdStateId(event.target.value)}
                  className={`${PAC_SELECT_CLASS} mt-1`}
                >
                  {adStates.map((region) => (
                    <option key={region.id} value={region.id}>
                      {region.name} ({region.id})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <div className="mb-1 text-muted">Ad goal</div>
                <PacSegmentedControl
                  ariaLabel="Campaign ad goal"
                  value={adDirection}
                  disabled={busy}
                  onChange={setAdDirection}
                  options={[
                    { value: "support", label: "Support" },
                    { value: "oppose", label: "Oppose" },
                  ]}
                />
              </div>
              <label htmlFor="ad-count" className="block text-muted">
                Ad count{selectedAdTarget ? ` (max ${selectedAdTarget.maxCount})` : ""}
                <input
                  id="ad-count"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={selectedAdTarget?.maxCount ?? 50}
                  value={adCountInput}
                  disabled={busy}
                  onChange={(event) => setAdCountInput(event.target.value)}
                  className={`${PAC_INPUT_CLASS} mt-1 font-mono tabular-nums`}
                />
              </label>
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor="ad-target" className="text-muted">
                  Target audience
                </label>
                {quotingAds && <span className="text-body-sm text-muted">Updating prices...</span>}
              </div>
              <select
                id="ad-target"
                value={effectiveAdTargetKey}
                disabled={busy || quotingAds || adQuoteTargets.length === 0}
                onChange={(event) => setAdTargetKey(event.target.value)}
                className={`${PAC_SELECT_CLASS} mt-1`}
              >
                {adQuoteTargets.length === 0 && (
                  <option value="">
                    {quotingAds
                      ? "Loading audience prices..."
                      : selectedCandidate
                        ? "No targetable audiences available"
                        : "Select a candidate first"}
                  </option>
                )}
                {adQuoteTargets.map((target) => (
                  <option
                    key={`${target.dimension}:${target.bucket}`}
                    value={`${target.dimension}:${target.bucket}`}
                    disabled={!target.available}
                  >
                    {target.dimLabel}: {target.label} ·{" "}
                    {formatPacMoney(Math.round(target.cost), countryId)} each (max {target.maxCount}
                    )
                  </option>
                ))}
              </select>
              {quoteError && (
                <p role="alert" className="mt-1 text-body-sm text-error">
                  {quoteError}
                </p>
              )}
            </div>

            {adDirection === "oppose" && (
              <label htmlFor="ad-cited-bill-id" className="block text-muted">
                Cited passed bill ID (optional · +20% if candidate voted Yea/Nay)
                <input
                  id="ad-cited-bill-id"
                  type="text"
                  value={adCitedBillId}
                  disabled={busy}
                  placeholder="24-char bill ID"
                  onChange={(event) => setAdCitedBillId(event.target.value)}
                  className={`${PAC_INPUT_CLASS} mt-1 font-mono`}
                />
              </label>
            )}

            <div className="space-y-1 rounded-lg border border-card-border bg-background px-3 py-2 font-mono tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-muted">Total ad cost</span>
                <span
                  className={
                    adTotalCost > raceSpend.remaining || adTotalCost > group.treasury
                      ? "font-semibold text-error"
                      : "text-foreground"
                  }
                >
                  {formatPacMoney(adTotalCost, countryId)} + {adTotalAp} AP
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted">Remaining race cap</span>
                <span className="text-muted">
                  {formatPacMoney(raceSpend.remaining, countryId)} of{" "}
                  {formatPacMoney(raceSpend.cap, countryId)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted">Scrutiny impact</span>
                <span
                  className={
                    adScrutiny.triggersRestriction || group.restricted
                      ? "font-semibold text-error"
                      : "text-foreground"
                  }
                >
                  {group.scrutiny} → {adScrutiny.nextScrutiny} / {rules.scrutinyThreshold}
                  {adScrutiny.triggersRestriction ? " (triggers lockout)" : ""}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={busy || adDisabledReason !== null}
              onClick={() => {
                if (!selectedCandidate || !selectedAdTarget) return;
                const trimmedCited = adCitedBillId.trim();
                void onPurchaseAds({
                  candidateId: selectedCandidate.candidateId,
                  stateId: effectiveAdStateId,
                  dimension: selectedAdTarget.dimension,
                  bucket: selectedAdTarget.bucket,
                  count: parsedAdCount,
                  direction: adDirection,
                  ...(adDirection === "oppose" && trimmedCited
                    ? { citedBillId: trimmedCited }
                    : {}),
                }).then(() => setQuoteRefreshTick((tick) => tick + 1));
              }}
              className={`${PAC_BTN_PRIMARY} w-full`}
            >
              {adDisabledReason ??
                `Buy ${parsedAdCount} disclosed ad${parsedAdCount === 1 ? "" : "s"} (${formatPacMoney(adTotalCost, countryId)})`}
            </button>
          </div>
        </section>
      </div>

      {detail.swayOffers.length > 0 && (
        <section className="min-w-0 space-y-3 rounded-xl border border-card-border bg-card p-5 shadow-card">
          <PacSectionHeader
            title="Active & recent lobby offers"
            meta={`${detail.swayOffers.length} offer${detail.swayOffers.length === 1 ? "" : "s"}`}
            help="Pending player legislator offers appear here before treasury is debited, alongside active escrow and settled outcomes."
          />
          <div className="divide-y divide-card-border md:hidden">
            {detail.swayOffers.map((offer) => (
              <div
                key={offer.offerId}
                className="space-y-1.5 py-3 first:pt-0 last:pb-0 text-body-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link
                      href={`/congress/bills/${offer.billId}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {offer.billTitle}
                    </Link>
                    <div className="mt-0.5 text-muted">
                      <PacEntityLink
                        kind={offer.targetKind}
                        id={offer.targetId}
                        name={offer.targetName}
                      />{" "}
                      ({swayDirectionLabel(offer.direction).toLowerCase()})
                    </div>
                  </div>
                  <span className="shrink-0 font-mono font-semibold tabular-nums text-foreground">
                    {formatPacMoney(offer.amount, countryId)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-muted">
                  <span>{swayModeLabel(offer.mode)}</span>
                  <span>
                    <span
                      className={
                        offer.status === "broken"
                          ? "font-medium text-error"
                          : offer.status === "completed"
                            ? "font-medium text-success"
                            : "text-muted"
                      }
                    >
                      {swayStatusLabel(offer.status)}
                    </span>{" "}
                    (Turn {offer.resolvedTurn ?? offer.createdTurn})
                  </span>
                </div>
              </div>
            ))}
          </div>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-muted">
                  <th className="py-1.5 pr-3 text-left font-medium">Bill</th>
                  <th className="px-3 py-1.5 text-left font-medium">Legislator</th>
                  <th className="px-3 py-1.5 text-left font-medium">Terms</th>
                  <th className="px-3 py-1.5 text-left font-medium">Status</th>
                  <th className="py-1.5 pl-3 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {detail.swayOffers.map((offer) => (
                  <tr
                    key={offer.offerId}
                    className="border-b border-card-border/40 last:border-b-0"
                  >
                    <td className="py-2 pr-3">
                      <Link
                        href={`/congress/bills/${offer.billId}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {offer.billTitle}
                      </Link>
                    </td>
                    <td className="px-3 py-2">
                      <PacEntityLink
                        kind={offer.targetKind}
                        id={offer.targetId}
                        name={offer.targetName}
                      />
                    </td>
                    <td className="px-3 py-2 text-muted">
                      {swayDirectionLabel(offer.direction)} · {swayModeLabel(offer.mode)}
                    </td>
                    <td className="px-3 py-2 text-muted">
                      <span
                        className={
                          offer.status === "broken"
                            ? "font-medium text-error"
                            : offer.status === "completed"
                              ? "font-medium text-success"
                              : "text-muted"
                        }
                      >
                        {swayStatusLabel(offer.status)}
                      </span>{" "}
                      <span className="font-mono tabular-nums">
                        (Turn {offer.resolvedTurn ?? offer.createdTurn})
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-2 pl-3 text-right font-mono font-medium tabular-nums text-foreground">
                      {formatPacMoney(offer.amount, countryId)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
