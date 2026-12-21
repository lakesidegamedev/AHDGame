"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatMoney } from "@/lib/ui/numbers";
import { toneBg, toneBorder, toneText, type Tone } from "@/lib/ui/tone";

type ActionType =
  | "request_endorsement"
  | "private_meeting"
  | "boost_favorability"
  | "reduce_favorability"
  | "boost_influence"
  | "reduce_influence";

interface ActionEntry {
  type: ActionType;
  label: string;
  description: string;
  actionCost: number;
  fundCost: number;
  minRelationship: number | null;
  effectBlurb: string;
  enabled: boolean;
  meetsActions: boolean;
  meetsFunds: boolean;
  meetsRelationship: boolean;
  availabilityNote: string | null;
}

interface CandidacyOption {
  id: string;
  label: string;
  electionLabel: string;
  endorsementLikelihood: "likely_accept" | "likely_decline";
  canRequest: boolean;
}

interface PanelState {
  balance: { current: number; funds: number };
  homeCurrency: string;
  currencySymbol: string;
  relationship: { score: number };
  isRetired: boolean;
  actions: ActionEntry[];
  pickerOptions: {
    candidacies: CandidacyOption[];
  };
}

function relationshipBadge(score: number): { label: string; tone: Tone } {
  if (score > 60) return { label: "Ally", tone: "gain" };
  if (score > 20) return { label: "Friendly", tone: "gain" };
  if (score > -20) return { label: "Cordial", tone: "neutral" };
  if (score > -50) return { label: "Cool", tone: "warning" };
  return { label: "Hostile", tone: "loss" };
}

function endorsementLikelihoodChip(likelihood: CandidacyOption["endorsementLikelihood"]): {
  label: string;
  tone: Tone;
} {
  if (likelihood === "likely_accept") {
    return { label: "Likely to accept", tone: "gain" };
  }
  return { label: "Likely to decline", tone: "warning" };
}

export function NppCapitalPanel({
  nppId,
  nppName,
  embedded = false,
}: {
  nppId: string;
  nppName: string;
  embedded?: boolean;
}) {
  const router = useRouter();
  const [state, setState] = useState<PanelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null);
  const [pickerOpen, setPickerOpen] = useState<ActionType | null>(null);
  const [selectedCandidacyId, setSelectedCandidacyId] = useState<string>("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/npps/${nppId}/direct-action`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as PanelState;
        setState(data);
      }
    } finally {
      setLoading(false);
    }
  }, [nppId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/npps/${nppId}/direct-action`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<PanelState>) : null))
      .then((data) => {
        if (!cancelled && data) setState(data);
      })
      .catch((_err: unknown) => {
        // Loading ends in finally; user sees empty fallback if fetch fails.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [nppId]);

  function openPicker(action: ActionEntry) {
    if (!state || !action.enabled) return;
    setMessage(null);
    if (action.type === "request_endorsement") {
      if (state.pickerOptions.candidacies.length === 0) {
        setMessage({
          tone: "loss",
          text: "You have no active candidacies eligible for this politician's endorsement.",
        });
        return;
      }
      setSelectedCandidacyId(state.pickerOptions.candidacies[0].id);
      setPickerOpen("request_endorsement");
      return;
    }
    void commit(action.type);
  }

  function closePicker() {
    setPickerOpen(null);
  }

  async function commit(actionType: ActionType, extra: Record<string, string> = {}) {
    if (!state) return;
    setSubmitting(actionType);
    setMessage(null);
    try {
      const res = await fetch(`/api/npps/${nppId}/direct-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: actionType, ...extra }),
      });
      const data = (await res.json()) as
        | {
            success: true;
            effect: string;
            relationship: { before: number; after: number; delta: number };
            actions: { current: number; spent: number };
            funds: { current: number; spent: number };
            currencySymbol: string;
            homeCurrency: string;
          }
        | { error: string };
      if (!res.ok || "error" in data) {
        setMessage({
          tone: "loss",
          text: apiErrorText(data, "Action rejected."),
        });
      } else {
        const relDelta =
          data.relationship.delta >= 0
            ? `+${formatCount(data.relationship.delta)}`
            : formatCount(data.relationship.delta);
        const spentText =
          data.funds.spent > 0
            ? `, ${formatMoney(data.funds.spent, { symbol: data.currencySymbol })}`
            : "";
        setMessage({
          tone: "gain",
          text: `${data.effect} (${formatCount(data.actions.spent)} actions${spentText} · relationship ${relDelta})`,
        });
        setPickerOpen(null);
        router.refresh();
        await refresh();
      }
    } finally {
      setSubmitting(null);
    }
  }

  function confirmEndorsement() {
    if (!selectedCandidacyId || !selectedCandidacy?.canRequest) return;
    void commit("request_endorsement", { candidacyId: selectedCandidacyId });
  }

  const wrapperClass = embedded
    ? "space-y-4"
    : "space-y-4 rounded-xl border border-card-border bg-card p-5";

  if (loading || !state) {
    return (
      <div className={wrapperClass}>
        <p className="text-body-sm text-muted">Loading interaction options…</p>
      </div>
    );
  }

  const badge = relationshipBadge(state.relationship.score);
  const selectedCandidacy =
    pickerOpen === "request_endorsement"
      ? (state.pickerOptions.candidacies.find((c) => c.id === selectedCandidacyId) ?? null)
      : null;
  const selectedCandidacyChip = selectedCandidacy
    ? endorsementLikelihoodChip(selectedCandidacy.endorsementLikelihood)
    : null;

  const relScoreFormatted =
    state.relationship.score > 0
      ? `+${formatCount(state.relationship.score)}`
      : formatCount(state.relationship.score);

  return (
    <div className={wrapperClass}>
      {!embedded && (
        <h2 className="text-body-lg font-semibold text-foreground">Interact with {nppName}</h2>
      )}

      {/* Relationship and player resource summary */}
      <div className="space-y-1.5 border-y border-card-border/60 py-2.5 text-body-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">Relationship</span>
          <span className="flex items-center gap-2">
            <span className="font-semibold tabular-nums text-foreground">{relScoreFormatted}</span>
            <span
              className={`rounded-full border px-2 py-0.5 text-body-sm font-medium ${toneBorder(badge.tone)} ${toneBg(badge.tone)} ${toneText(badge.tone)}`}
            >
              {badge.label}
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted">Your resources</span>
          <span className="tabular-nums text-foreground">
            {formatCount(state.balance.current)} actions ·{" "}
            {formatMoney(state.balance.funds, { symbol: state.currencySymbol })}
          </span>
        </div>
      </div>

      <div className="space-y-2">
        {state.actions.map((action) => {
          const disabled = !action.enabled || submitting === action.type || state.isRetired;
          const reasons: string[] = [];
          if (!action.meetsActions) {
            reasons.push(
              `Requires ${formatCount(action.actionCost)} actions (you have ${formatCount(state.balance.current)})`
            );
          }
          if (!action.meetsFunds) {
            reasons.push(
              `Requires ${formatMoney(action.fundCost, { symbol: state.currencySymbol })}`
            );
          }
          if (!action.meetsRelationship && action.minRelationship != null) {
            reasons.push(
              `Requires relationship of at least ${formatCount(action.minRelationship)} (currently ${formatCount(state.relationship.score)})`
            );
          }
          if (state.isRetired) reasons.push("Politician is retired");

          const costParts = [
            `${formatCount(action.actionCost)} ${action.actionCost === 1 ? "action" : "actions"}`,
            ...(action.fundCost > 0
              ? [formatMoney(action.fundCost, { symbol: state.currencySymbol })]
              : []),
          ];

          return (
            <button
              key={action.type}
              type="button"
              disabled={disabled}
              onClick={() => openPicker(action)}
              className={`w-full rounded-lg border bg-background/60 p-3 text-left transition-colors hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-50 ${
                pickerOpen === action.type ? "border-primary" : "border-card-border"
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-body-sm font-semibold text-foreground">{action.label}</span>
                <span className="shrink-0 text-body-sm font-medium tabular-nums text-muted">
                  {costParts.join(" + ")}
                </span>
              </div>
              <p className="mt-1 text-body-sm leading-snug text-muted">{action.description}</p>
              <p className="mt-1 text-body-sm text-foreground/90">{action.effectBlurb}</p>
              {action.availabilityNote && (
                <p className="mt-1 text-body-sm text-muted">{action.availabilityNote}</p>
              )}
              {reasons.length > 0 && (
                <p className={`mt-1 text-body-sm ${toneText("warning")}`}>{reasons.join(" · ")}</p>
              )}
            </button>
          );
        })}
      </div>

      {pickerOpen === "request_endorsement" && (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-body-sm font-semibold text-foreground">
              Choose a campaign to endorse
            </h3>
            <button
              type="button"
              onClick={closePicker}
              className="text-body-sm text-muted hover:text-foreground"
            >
              Cancel
            </button>
          </div>
          <select
            value={selectedCandidacyId}
            onChange={(e) => setSelectedCandidacyId(e.target.value)}
            className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-body-sm text-foreground"
          >
            {state.pickerOptions.candidacies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} - {c.electionLabel}
              </option>
            ))}
          </select>
          {selectedCandidacy && selectedCandidacyChip && (
            <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
              <span
                className={`rounded-full border px-2 py-0.5 font-semibold ${toneBorder(selectedCandidacyChip.tone)} ${toneBg(selectedCandidacyChip.tone)} ${toneText(selectedCandidacyChip.tone)}`}
              >
                {selectedCandidacyChip.label}
              </span>
              <span>Applies only to this active race.</span>
            </div>
          )}
          <button
            type="button"
            disabled={
              submitting === "request_endorsement" ||
              !selectedCandidacyId ||
              !selectedCandidacy?.canRequest
            }
            onClick={confirmEndorsement}
            className="w-full rounded-md bg-primary px-3 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting === "request_endorsement" ? "Requesting…" : "Request endorsement"}
          </button>
        </div>
      )}

      {message && (
        <div
          className={`rounded-md border px-3 py-2 text-body-sm ${toneBorder(message.tone)} ${toneBg(message.tone)} ${toneText(message.tone)}`}
        >
          {message.text}
        </div>
      )}
    </div>
  );
}
