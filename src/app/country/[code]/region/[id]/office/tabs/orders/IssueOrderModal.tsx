"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useEffect, useState } from "react";
import type { LegislationTypeOption } from "@/lib/legislature/dto/stateLegislature";
import { PolicyEffectIndicators } from "@/components/legislation/PolicyEffectIndicators";
import { LawProvisionComparison } from "@/components/bills/LawProvisionComparison";
import {
  EXEC_ORDER_AP_COST_PER_STEP,
  EXEC_ORDER_DURATION_TURNS,
  EXEC_ORDER_MAX_STEPS,
} from "@/lib/constants/governorOffice";
import { ladderBounds } from "@/lib/legislature/policyLadder";
import { BILL_CATEGORIES, STATE_BILL_CATEGORIES } from "@shared/constants/legislation";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getExecutiveOrderName } from "@/lib/constants/countryClientConfig";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { useCountryCurrencyPrefix } from "@/hooks/useCountryCurrency";
import { formatCurrencyCompactChip } from "@/lib/utils/formattersCore";
import {
  classifyPolicyShiftLean,
  classifyTaxOrderLean,
  computeTaxOrderTargetRate,
  formatOrderTaxRate,
  resolveOrderDescription,
  type OrderIdeologicalLean,
} from "@/lib/governorOffice/orders/rules/orderPreview";

interface Props {
  open: boolean;
  countryId: string;
  /**
   * The "stateId" the order targets. For Governor's Office: the state code
   * (e.g. "AZ"). For White House (federal): "federal" or the country's national
   * pseudo-state id.
   */
  stateId: string;
  /**
   * Scope of the order. "state" = governor-issued (default), "national" =
   * president-issued. Controls the API path used to issue + the legislation-types
   * filter that drives the policy dropdown.
   */
  scope?: "state" | "national";
  /**
   * When true the modal renders in admin-override mode: AP cost waived, red
   * theme, title flagged, and the POST body carries `adminOverride: true`.
   * Caller is responsible for only enabling this when the viewer is admin.
   */
  adminOverride?: boolean;
  existingOrderTypeIds: Set<string>;
  gubernatorialActions: number;
  onClose: () => void;
  onSuccess: () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Signed shift value — negative loosens, positive tightens. ±1 or ±2. */
type Shift = -2 | -1 | 1 | 2;

const SHIFT_BUTTONS: { shift: Shift; arrows: string; label: string; taxLabel: string }[] = [
  { shift: -2, arrows: "▼▼", label: "Loosen 2 steps", taxLabel: "Cut 2 steps" },
  { shift: -1, arrows: "▼", label: "Loosen 1 step", taxLabel: "Cut 1 step" },
  { shift: 1, arrows: "▲", label: "Tighten 1 step", taxLabel: "Raise 1 step" },
  { shift: 2, arrows: "▲▲", label: "Tighten 2 steps", taxLabel: "Raise 2 steps" },
];

function leanBadgeClass(lean: OrderIdeologicalLean["lean"]): string {
  if (lean === "left") return "border-info/40 bg-info/15 text-info";
  if (lean === "right") return "border-error/40 bg-error/15 text-error";
  return "border-card-border bg-card-elevated text-muted";
}

const ECON_LABELS = [
  "Far Left",
  "Strong Left",
  "Left",
  "Lean Left",
  "Center-Left",
  "Centrist",
  "Center-Right",
  "Lean Right",
  "Right",
  "Strong Right",
  "Far Right",
] as const;

const SOCIAL_LABELS = [
  "Far Liberal",
  "Strong Liberal",
  "Liberal",
  "Lean Liberal",
  "Center-Liberal",
  "Moderate",
  "Center-Trad",
  "Lean Trad",
  "Traditional",
  "Strong Trad",
  "Far Traditional",
] as const;

function positionBucket(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return clamp(rounded, -5, 5);
}

function OrderAxisBadges({
  economic,
  social,
}: {
  economic?: number | null;
  social?: number | null;
}) {
  if (economic == null && social == null) return null;
  const econBucket = economic != null ? positionBucket(economic) : 0;
  const socialBucket = social != null ? positionBucket(social) : 0;
  const econClass =
    econBucket < 0
      ? leanBadgeClass("left")
      : econBucket > 0
        ? leanBadgeClass("right")
        : leanBadgeClass("centrist");
  const socialClass =
    socialBucket < 0
      ? "border-success/40 bg-success/15 text-success"
      : socialBucket > 0
        ? "border-warning/40 bg-warning/15 text-warning"
        : "border-card-border bg-card-elevated text-muted";
  const badgeBase =
    "inline-flex min-h-[1.5rem] items-center justify-center rounded border px-1.5 py-0.5 text-center text-body-sm font-semibold leading-tight";
  return (
    <div className="flex flex-col items-start gap-1.5">
      {economic != null && (
        <div className="grid grid-cols-[4.75rem_minmax(4.5rem,max-content)] items-center gap-x-2">
          <span className="text-body-sm font-medium text-muted">Economic</span>
          <span className={`${badgeBase} ${econClass}`}>{ECON_LABELS[econBucket + 5]}</span>
        </div>
      )}
      {social != null && (
        <div className="grid grid-cols-[4.75rem_minmax(4.5rem,max-content)] items-center gap-x-2">
          <span className="text-body-sm font-medium text-muted">Social</span>
          <span className={`${badgeBase} ${socialClass}`}>{SOCIAL_LABELS[socialBucket + 5]}</span>
        </div>
      )}
    </div>
  );
}

function isOrderEligibleType(t: LegislationTypeOption, scope: "state" | "national"): boolean {
  if ((t.policyOptions?.length ?? 0) > 0) return true;
  if (t.taxSlider && t.taxSliderEstimate) {
    const expectedScope = scope === "national" ? "federal" : "state";
    return t.taxSlider.scope === expectedScope;
  }
  return false;
}

export function IssueOrderModal({
  open,
  countryId,
  stateId,
  scope = "state",
  adminOverride = false,
  existingOrderTypeIds,
  gubernatorialActions,
  onClose,
  onSuccess,
}: Props) {
  const currencyPrefix = useCountryCurrencyPrefix();
  // "custom" is a bill-only flavor category; it has no meaning as an order category.
  const categoryList = (scope === "national" ? BILL_CATEGORIES : STATE_BILL_CATEGORIES).filter(
    (c) => c !== "custom"
  );
  // The order label follows the country's government type at BOTH scopes:
  // presidential systems issue "Executive Orders" (governor + president alike),
  // parliamentary systems issue "Orders in Council" (FM / Minister-President /
  // regional governor + national PM alike). A UK FM doesn't sign Executive
  // Orders any more than the UK PM does.
  const orderName = getExecutiveOrderName(countryId.toUpperCase() as CountryId);
  const [category, setCategory] = useState<string>(categoryList[0]);
  const [legId, setLegId] = useState<string>("");
  const [shift, setShift] = useState<Shift>(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typesForCategory, setTypesForCategory] = useState<LegislationTypeOption[]>([]);
  const [currentPolicies, setCurrentPolicies] = useState<Record<string, number>>({});

  // Fetch legislation types for the selected category. Mirrors the cascade
  // ProposeStateBillModal / QueueBillModal use. regionId prices new-gen
  // fiscal estimates at the Land/region GDP for state-scoped orders.
  useEffect(() => {
    if (!open) return;
    const regionParam = scope === "state" ? `&regionId=${encodeURIComponent(stateId)}` : "";
    fetch(
      `/api/game/legislation-types?category=${encodeURIComponent(category)}&scope=${scope}&country=${countryId.toLowerCase()}${regionParam}&nocache=1`,
      { cache: "no-store" }
    )
      .then((r) => (r.ok ? r.json() : []))
      .then((list: LegislationTypeOption[]) => {
        // Orders support policy-option ladders and bounded tax-slider laws at
        // the matching scope; tariff/subsidy categories remain bill-only.
        setTypesForCategory(list.filter((t) => isOrderEligibleType(t, scope)));
      })
      .catch(() => setTypesForCategory([]));
  }, [open, countryId, scope, category, stateId]);

  // Reset selection when the user switches categories.
  function pickCategory(newCategory: string) {
    setCategory(newCategory);
    setLegId("");
  }

  useEffect(() => {
    if (!open) return;
    fetch(`/api/game/current-policies?stateId=${encodeURIComponent(stateId)}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : {}))
      .then((data: Record<string, number>) => setCurrentPolicies(data || {}))
      .catch(() => setCurrentPolicies({}));
  }, [open, stateId]);

  const selectedType: LegislationTypeOption | undefined = legId
    ? typesForCategory.find((t) => t._id === legId)
    : undefined;
  const isTaxSliderOrder = Boolean(selectedType?.taxSlider && selectedType?.taxSliderEstimate);
  const policyOptions = selectedType?.policyOptions ?? [];
  // Ladder bounds follow the selected type's own option count — the same helper
  // the order route uses, so a button is never offered for a step the route
  // will refuse.
  const { maxIndex, centerIndex } = ladderBounds(policyOptions.length);
  // Clamped the same way the route clamps it, so a stored index that already
  // sits off the end of the ladder (written by the pre-fix 0-6 clamp) resolves
  // to the same starting point on both sides. Without this the modal would
  // offer a destination the route then computes differently.
  const currentIndex = clamp(
    legId ? (currentPolicies[legId] ?? centerIndex) : centerIndex,
    0,
    maxIndex
  );
  const proposedIndex = clamp(currentIndex + shift, 0, maxIndex);
  const actualSteps = Math.abs(proposedIndex - currentIndex);
  const currentOption = policyOptions[currentIndex];
  const proposedOption = policyOptions[proposedIndex];

  const taxShiftResult =
    isTaxSliderOrder && selectedType?.taxSlider && selectedType.taxSliderEstimate
      ? computeTaxOrderTargetRate(
          selectedType.taxSlider,
          selectedType.taxSliderEstimate.currentRate,
          shift > 0 ? 1 : -1,
          Math.abs(shift) as 1 | 2
        )
      : null;

  const wouldClamp = isTaxSliderOrder
    ? Boolean(taxShiftResult?.clamped)
    : proposedIndex !== currentIndex + shift;
  const wouldNoOp = isTaxSliderOrder
    ? Boolean(taxShiftResult?.noOp)
    : proposedIndex === currentIndex;

  const upperCountryId = countryId.toUpperCase() as CountryId;
  const { policyDescription, optionDescription } = resolveOrderDescription(
    selectedType,
    isTaxSliderOrder ? undefined : proposedOption
  );
  const ideologicalLean: OrderIdeologicalLean | null =
    !legId || wouldNoOp || wouldClamp
      ? null
      : isTaxSliderOrder && selectedType?.taxSlider && taxShiftResult
        ? classifyTaxOrderLean(
            selectedType.taxSlider,
            taxShiftResult.beforeRate,
            taxShiftResult.afterRate
          )
        : classifyPolicyShiftLean(currentOption, proposedOption);

  const taxRevenueDelta =
    isTaxSliderOrder && selectedType?.taxSliderEstimate && taxShiftResult
      ? selectedType.taxSliderEstimate.revenueDeltaPerPoint *
        (taxShiftResult.afterRate - taxShiftResult.beforeRate)
      : null;

  const apCost = adminOverride ? 0 : Math.abs(shift) * EXEC_ORDER_AP_COST_PER_STEP;
  const canAffordAp = adminOverride || gubernatorialActions >= apCost;
  const canSubmit = Boolean(legId) && !wouldNoOp && !wouldClamp && canAffordAp && !submitting;

  if (!open) return null;

  function pickType(newId: string) {
    setLegId(newId);
    // Snap shift to a viable side if the picked type sits at a boundary.
    if (!newId) return;
    const newType = typesForCategory.find((t) => t._id === newId);
    if (newType?.taxSlider && newType.taxSliderEstimate) {
      const up = computeTaxOrderTargetRate(
        newType.taxSlider,
        newType.taxSliderEstimate.currentRate,
        1,
        1
      );
      if (up.noOp) setShift(-1);
      else setShift(1);
      return;
    }
    const bounds = ladderBounds(newType?.policyOptions?.length);
    const curIdx = currentPolicies[newId] ?? bounds.centerIndex;
    if (curIdx <= 0) setShift(1);
    else if (curIdx >= bounds.maxIndex) setShift(-1);
  }

  /** Returns true if a given shift would clamp at the policy boundary for the
   *  current type/index, so the modal can disable those buttons up front. */
  function shiftWouldClamp(s: Shift): boolean {
    if (!legId) return false;
    if (isTaxSliderOrder && selectedType?.taxSlider && selectedType.taxSliderEstimate) {
      const res = computeTaxOrderTargetRate(
        selectedType.taxSlider,
        selectedType.taxSliderEstimate.currentRate,
        s > 0 ? 1 : -1,
        Math.abs(s) as 1 | 2
      );
      return res.noOp || res.clamped;
    }
    const target = currentIndex + s;
    return target < 0 || target > maxIndex;
  }

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const direction: 1 | -1 = shift > 0 ? 1 : -1;
    const steps = Math.abs(shift) as 1 | 2;
    const endpoint =
      scope === "national"
        ? `/api/country/${countryId.toLowerCase()}/executive/orders`
        : `/api/country/${countryId.toLowerCase()}/region/${stateId.toLowerCase()}/office/orders`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        legislationTypeId: legId,
        effectDirection: direction,
        steps,
        ...(adminOverride ? { adminOverride: true } : {}),
      }),
    });
    if (res.ok) {
      onSuccess();
    } else {
      const data = await res.json().catch(() => ({}));
      setError(apiErrorText(data, "Failed to issue order."));
      setSubmitting(false);
    }
  }

  return (
    // Extra bottom padding on mobile keeps the whole dialog above the sticky
    // turn-status bar, which otherwise covers the Cancel/Issue row and leaves
    // the order unsubmittable on a phone.
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 pb-28 sm:pb-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="issue-order-title"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-card-border bg-card p-6 shadow-modal max-h-[85dvh] overflow-y-auto">
        <h2 id="issue-order-title" className="text-heading font-semibold mb-3">
          {adminOverride ? `Issue ${orderName} (Admin)` : `Issue ${orderName}`}
        </h2>
        <p className="text-body-sm text-muted mb-4">
          {`An ${orderName} nudges a ${scope === "national" ? "national" : "state"} policy or tax rate by up to ${EXEC_ORDER_MAX_STEPS} steps for ${EXEC_ORDER_DURATION_TURNS} turns (~${EXEC_ORDER_DURATION_TURNS} hours), or until rescinded or superseded by legislation.`}
          {adminOverride
            ? " Admin override bypasses AP cost."
            : ` Costs ${EXEC_ORDER_AP_COST_PER_STEP} office AP per step.`}
        </p>

        <label className="block text-body-sm text-muted mb-1">Category</label>
        <select
          value={category}
          onChange={(e) => pickCategory(e.target.value)}
          className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-3 capitalize"
          disabled={submitting}
          aria-label="Category"
        >
          {categoryList.map((c) => (
            <option key={c} value={c} className="capitalize">
              {c}
            </option>
          ))}
        </select>

        <label className="block text-body-sm text-muted mb-1">Policy</label>
        <select
          value={legId}
          onChange={(e) => pickType(e.target.value)}
          className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-3"
          disabled={submitting || typesForCategory.length === 0}
          aria-label="Policy"
        >
          <option value="">
            {typesForCategory.length === 0
              ? "No policy types available for this category"
              : "Select a policy…"}
          </option>
          {typesForCategory.map((t) => (
            <option key={t._id} value={t._id} disabled={existingOrderTypeIds.has(t._id)}>
              {t.name}
              {existingOrderTypeIds.has(t._id) ? " (already active)" : ""}
            </option>
          ))}
        </select>

        {legId && (
          <>
            {policyDescription && (
              <p
                data-testid="order-policy-description"
                className="mb-3 rounded-lg border border-card-border/70 bg-background/40 px-3 py-2 text-body-sm text-muted"
              >
                {policyDescription}
              </p>
            )}

            <label className="block text-body-sm text-muted mb-1">Shift</label>
            <div className="grid grid-cols-2 gap-2 mb-3 sm:grid-cols-4">
              {SHIFT_BUTTONS.map((b) => {
                const clamped = shiftWouldClamp(b.shift);
                const cost = Math.abs(b.shift);
                let destLabel: string | null = null;
                let buttonLean: OrderIdeologicalLean | null = null;
                if (isTaxSliderOrder && selectedType?.taxSlider && selectedType.taxSliderEstimate) {
                  const preview = computeTaxOrderTargetRate(
                    selectedType.taxSlider,
                    selectedType.taxSliderEstimate.currentRate,
                    b.shift > 0 ? 1 : -1,
                    cost as 1 | 2
                  );
                  if (!preview.noOp && !preview.clamped) {
                    destLabel = formatOrderTaxRate(preview.afterRate);
                    buttonLean = classifyTaxOrderLean(
                      selectedType.taxSlider,
                      preview.beforeRate,
                      preview.afterRate
                    );
                  }
                } else {
                  const destIdx = clamp(currentIndex + b.shift, 0, maxIndex);
                  destLabel = policyOptions[destIdx]?.name ?? null;
                  if (!clamped && destIdx !== currentIndex) {
                    buttonLean = classifyPolicyShiftLean(currentOption, policyOptions[destIdx]);
                  }
                }
                return (
                  <button
                    key={b.shift}
                    type="button"
                    onClick={() => setShift(b.shift)}
                    disabled={submitting || clamped}
                    className={`rounded-lg border px-3 py-2 text-body-sm text-left transition-colors disabled:opacity-50 ${
                      shift === b.shift
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-card-border text-muted"
                    }`}
                    title={clamped ? "Would clamp at policy boundary" : ""}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-body">
                        {b.arrows} {cost} AP
                      </span>
                      {buttonLean && (
                        <span
                          className={`rounded border px-1.5 py-0.5 text-body-sm font-semibold ${leanBadgeClass(buttonLean.lean)}`}
                        >
                          {buttonLean.shortLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-body-sm mt-0.5">
                      {destLabel ? (
                        <>
                          Toward <span className="font-medium">{destLabel}</span>
                        </>
                      ) : isTaxSliderOrder ? (
                        b.taxLabel
                      ) : (
                        b.label
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {isTaxSliderOrder && taxShiftResult ? (
              <div className="mb-3 rounded-lg border border-card-border bg-background/40 p-3 text-body-sm space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-1">
                    <div>
                      <span className="text-muted">Current rate: </span>
                      <span className="font-medium font-mono tabular-nums">
                        {formatOrderTaxRate(taxShiftResult.beforeRate)}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted">After order: </span>
                      {wouldNoOp ? (
                        <span className="text-error">Would no-op — already at rate boundary</span>
                      ) : wouldClamp ? (
                        <span className="text-error">
                          Would clamp at rate boundary — pick 1 step instead
                        </span>
                      ) : (
                        <span className="font-medium font-mono tabular-nums text-primary">
                          {formatOrderTaxRate(taxShiftResult.afterRate)}
                        </span>
                      )}
                    </div>
                  </div>
                  {ideologicalLean && (
                    <span
                      data-testid="order-ideological-lean"
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-body-sm font-semibold ${leanBadgeClass(ideologicalLean.lean)}`}
                    >
                      {ideologicalLean.label}
                    </span>
                  )}
                </div>
                {!wouldNoOp && !wouldClamp && taxRevenueDelta != null && taxRevenueDelta !== 0 && (
                  <div className="text-body-sm text-muted">
                    Est. annual revenue impact:{" "}
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        taxRevenueDelta > 0 ? "text-success" : "text-warning"
                      }`}
                    >
                      {taxRevenueDelta > 0 ? "+" : "−"}
                      {formatCurrencyCompactChip(
                        Math.abs(taxRevenueDelta),
                        currencyPrefix(upperCountryId)
                      )}
                      /yr
                    </span>
                  </div>
                )}
                {!wouldNoOp &&
                  !wouldClamp &&
                  selectedType?.taxSlider &&
                  selectedType.taxSliderEstimate && (
                    <div className="pt-2 border-t border-card-border/50">
                      <OrderAxisBadges economic={ideologicalLean?.economic ?? null} />
                    </div>
                  )}
              </div>
            ) : policyOptions.length > 0 ? (
              <div className="mb-3 rounded-lg border border-card-border bg-background/40 p-3 text-body-sm space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-1">
                    <div>
                      <span className="text-muted">Current law: </span>
                      <span className="font-medium">
                        {currentOption?.name ?? `index ${currentIndex}`}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted">After order: </span>
                      {wouldNoOp ? (
                        <span className="text-error">Would no-op — already at this level</span>
                      ) : wouldClamp ? (
                        <span className="text-error">
                          Would clamp at boundary — pick {actualSteps} step
                          {actualSteps === 1 ? "" : "s"} instead
                        </span>
                      ) : (
                        <span className="font-medium text-primary">
                          {proposedOption?.name ?? `index ${proposedIndex}`}
                        </span>
                      )}
                    </div>
                  </div>
                  {ideologicalLean && (
                    <span
                      data-testid="order-ideological-lean"
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-body-sm font-semibold ${leanBadgeClass(ideologicalLean.lean)}`}
                    >
                      {ideologicalLean.label}
                    </span>
                  )}
                </div>
                {ideologicalLean &&
                  (ideologicalLean.economic != null || ideologicalLean.social != null) && (
                    <div className="pt-2 border-t border-card-border/50">
                      <OrderAxisBadges
                        economic={ideologicalLean.economic}
                        social={ideologicalLean.social}
                      />
                    </div>
                  )}
                {optionDescription && !wouldNoOp && !wouldClamp && (
                  <p
                    data-testid="order-option-description"
                    className="pt-2 border-t border-card-border/50 text-muted/80 italic"
                  >
                    {optionDescription}
                  </p>
                )}
              </div>
            ) : null}

            {!isTaxSliderOrder && !wouldNoOp && !wouldClamp && proposedOption && (
              <div className="mb-3 space-y-2">
                {selectedType && (
                  <LawProvisionComparison
                    countryId={countryId}
                    lt={selectedType}
                    currentIndex={currentIndex}
                    proposedIndex={proposedIndex}
                  />
                )}
                <PolicyEffectIndicators
                  effectTargetsWeighted={selectedType?.effectTargetsWeighted}
                  effectDirection={shift > 0 ? 1 : -1}
                  bucketApprovals={proposedOption.bucketApprovals}
                  policyDomain={selectedType?.policyDomain}
                  currentPolicyIndex={currentIndex}
                  proposedPolicyIndex={proposedIndex}
                  billCountry={upperCountryId}
                  policyOptions={selectedType?.policyOptions}
                />
              </div>
            )}
          </>
        )}

        <div className="rounded-lg border border-card-border bg-card/50 px-3 py-2 text-body-sm text-muted mb-3">
          {adminOverride ? (
            <span>
              Cost waived (admin override) · Duration: {EXEC_ORDER_DURATION_TURNS} turns (~
              {EXEC_ORDER_DURATION_TURNS} hours)
            </span>
          ) : (
            <>
              <span>
                Cost: {apCost} office AP · Duration: {EXEC_ORDER_DURATION_TURNS} turns (~
                {EXEC_ORDER_DURATION_TURNS} hours)
              </span>
              <span className="block mt-0.5">Balance: {gubernatorialActions} office AP</span>
              {!canAffordAp && (
                <span className="block mt-1 text-error">
                  Not enough office AP ({gubernatorialActions}/{apCost}).
                </span>
              )}
            </>
          )}
        </div>

        <InlineError error={error} className="mb-3 text-body text-error" />
        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg px-3 py-1.5 text-body text-muted hover:bg-background/60"
          >
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className={`rounded-lg px-3 py-1.5 text-body font-medium text-white disabled:opacity-50 ${
              adminOverride ? "bg-error hover:bg-error/80" : "bg-primary hover:bg-primary/80"
            }`}
          >
            {submitting ? "Issuing…" : adminOverride ? "Issue (admin)" : `Issue (${apCost} AP)`}
          </button>
        </div>
      </div>
    </div>
  );
}
