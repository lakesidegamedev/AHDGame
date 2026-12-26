"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useToast } from "@/contexts/ToastContext";
import {
  COMMODITY_LABELS,
  COMMODITY_UNITS,
  type ExtractableResource,
} from "@/lib/constants/commodities";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  PROSPECT_DURATION_TURNS,
  PROSPECT_BASE_COST_ANCHOR,
  PROSPECT_MAX_GAIN_FRACTION,
  prospectCorpSuccessChance,
  prospectCorpRdMult,
  PROSPECT_YIELD_MIN,
  PROSPECT_YIELD_MAX,
} from "@/lib/constants/prospecting";
import { computeProspectYieldRange } from "@/lib/extraction/rules/extractionRebalance";
import type { ExtractionProspectingContext } from "../types";

interface ProspectModalProps {
  corpId: string;
  stateId: string;
  resource: ExtractableResource;
  capacity: number;
  prospectingContext?: ExtractionProspectingContext | null;
  rdScore: number;
  liquidCurrencyCode?: string | null;
  onClose: () => void;
  onLaunched: () => void;
}

/**
 * Launch a corporation-funded geological survey for one (state, resource).
 * POST /api/prospecting/corporation {corporationId, stateId, resource}.
 * Success odds and yield range are derived from the corp's current rdScore —
 * see prospectCorpSuccessChance / prospectCorpRdMult.
 */
export default function ProspectModal({
  corpId,
  stateId,
  resource,
  capacity,
  prospectingContext,
  rdScore,
  liquidCurrencyCode,
  onClose,
  onLaunched,
}: ProspectModalProps) {
  const { formatAmount } = useCurrency();
  const { showToast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const successChance = prospectCorpSuccessChance(rdScore);
  const rdMult = prospectCorpRdMult(rdScore);
  const geologyPreview =
    prospectingContext && prospectingContext.rebalanceShare > 0
      ? computeProspectYieldRange({
          storedCapacity: prospectingContext.storedStateResources[resource] ?? capacity,
          seededCapacity:
            prospectingContext.seededStateResources[resource] ??
            prospectingContext.storedStateResources[resource] ??
            capacity,
          resource,
          rdMult,
          eraYield: 1,
          rebalanceShare: prospectingContext.rebalanceShare,
          econScale: prospectingContext.econScale,
          marketHeatMultiplier: prospectingContext.marketHeatByResource?.[resource],
        })
      : null;
  const yieldMinUnits = geologyPreview
    ? geologyPreview.minEffectiveGain
    : Math.round(capacity * PROSPECT_YIELD_MIN * rdMult);
  const yieldMaxUnits = geologyPreview
    ? geologyPreview.maxEffectiveGain
    : Math.min(
        Math.round(capacity * PROSPECT_YIELD_MAX * rdMult),
        Math.round(capacity * PROSPECT_MAX_GAIN_FRACTION)
      );
  const unit = COMMODITY_UNITS[resource] ?? "";

  const startingCostAnchor = PROSPECT_BASE_COST_ANCHOR;
  const currencyCode = (liquidCurrencyCode as CurrencyCode | null | undefined) ?? undefined;
  const startingCostDisplay = currencyCode
    ? formatAmount(startingCostAnchor, currencyCode)
    : formatAmount(startingCostAnchor);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/prospecting/corporation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corporationId: corpId, stateId, resource }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(json, "Failed to launch the survey."));
        setSubmitting(false);
        return;
      }
      showToast(
        `Survey launched for ${COMMODITY_LABELS[resource] ?? resource}. Results in ${PROSPECT_DURATION_TURNS} turns.`,
        "success"
      );
      onLaunched();
    } catch {
      setError("Network error.");
      setSubmitting(false);
    }
  }

  return (
    <Modal open title={`Prospect for ${COMMODITY_LABELS[resource] ?? resource}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-body text-muted">
          Send a survey crew to search for new{" "}
          {(COMMODITY_LABELS[resource] ?? resource).toLowerCase()} deposits in this state. Takes{" "}
          {PROSPECT_DURATION_TURNS} turns to complete.
        </p>

        <div className="grid grid-cols-2 gap-3 text-body">
          <div className="rounded-lg border border-card-border bg-card-elevated/40 p-3">
            <div className="text-body-sm font-medium text-muted">Success odds</div>
            <div className="mt-1 text-heading font-semibold tabular-nums text-foreground">
              {Math.round(successChance * 100)}%
            </div>
            <p className="mt-0.5 text-body-sm text-muted">Higher with more R&amp;D score.</p>
          </div>
          <div className="rounded-lg border border-card-border bg-card-elevated/40 p-3">
            <div className="text-body-sm font-medium text-muted">Expected yield</div>
            <div className="mt-1 text-heading font-semibold tabular-nums text-foreground">
              {yieldMinUnits.toLocaleString("en-US")}-{yieldMaxUnits.toLocaleString("en-US")}
            </div>
            <p className="mt-0.5 text-body-sm text-muted">
              {unit}/day added to state daily capacity on success.
              {geologyPreview && geologyPreview.geologicalPotential > 0
                ? ` Proven: ${Math.min(100, geologyPreview.provenRatio * 100).toFixed(1)}% of basin potential.`
                : ""}
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-card-border bg-card-elevated/40 p-3 text-body">
          <div className="flex items-center justify-between">
            <span className="text-muted">Starting cost</span>
            <span className="font-medium tabular-nums text-foreground">{startingCostDisplay}</span>
          </div>
          <p className="mt-1 text-body-sm text-muted">
            Cost escalates the more this state has already been successfully surveyed for this
            resource (up to 4x). The exact cost is charged on launch.
          </p>
        </div>

        <InlineError error={error} className="text-body text-error" />

        <div className="flex gap-3 pt-1">
          <Button type="submit" disabled={submitting} className="flex-1">
            {submitting ? "Launching..." : "Launch survey"}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
