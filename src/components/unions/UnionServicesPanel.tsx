"use client";

import { useEffect, useState } from "react";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatLocalAmountFull } from "@/lib/utils/formattersCore";
import {
  approvalTargetBreakdown,
  duesIncomePerTurn,
  servicesCostPerTurn,
  trendApproval,
} from "@/lib/unions/unionDues";
import {
  UNION_SERVICES,
  normalizeServiceIds,
  type UnionServiceId,
} from "@/lib/unions/unionServices";
import { apiErrorText } from "@/lib/errors/catalog";

interface UnionServicesPanelProps {
  unionId: string;
  /** Country the union operates in; used to label money figures with the local currency. */
  countryId: string;
  members: number;
  /** Member-weighted average annual wage across this union's sectors. 0 = not known yet. */
  annualWage: number;
  treasury: number;
  duesPerWorkerAnnual: number;
  activeServices: readonly UnionServiceId[];
  paidServices?: readonly UnionServiceId[];
  /** Current stored approval, used to show the next-turn movement. */
  approval: number;
  /** Political spending also affects the same approval target. */
  politicalContributionPct?: number;
  /** Share of last turn's pension benefits that went unpaid, 0-1. */
  pensionCutFraction?: number;
  /** Only the union head may toggle services; everyone else sees the read-only list. */
  isHead: boolean;
  suspended: boolean;
  onSaved: () => void;
}

function sortedIds(ids: readonly UnionServiceId[]): string {
  return [...ids].sort().join(",");
}

/**
 * The four service tiers from `UNION_SERVICES`, toggled on and paid for out of
 * the treasury every turn. Warns plainly when the slate the head is about to
 * save costs more per turn than dues bring in, because an unfunded slate
 * lapses and stops paying approval rather than erroring loudly.
 */
export function UnionServicesPanel({
  unionId,
  countryId,
  members,
  annualWage,
  treasury,
  duesPerWorkerAnnual,
  activeServices,
  paidServices = [],
  approval,
  politicalContributionPct = 0,
  pensionCutFraction,
  isHead,
  suspended,
  onSaved,
}: UnionServicesPanelProps) {
  const [draft, setDraft] = useState<UnionServiceId[]>(() => normalizeServiceIds(activeServices));
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setDraft(normalizeServiceIds(activeServices));
  }, [activeServices]);

  function toggle(id: UnionServiceId) {
    setDraft((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  const committed = normalizeServiceIds(activeServices);
  const activeSet = new Set(isHead ? draft : committed);
  const draftCostPerTurn = servicesCostPerTurn(members, annualWage, draft);
  const duesIncome = duesIncomePerTurn(members, duesPerWorkerAnnual);
  const worldFlags = useWorldFlags();
  /** Money reads as money: currency symbol and grouping, not a bare number. */
  const cash = (value: number) =>
    formatLocalAmountFull(value, getSeedCurrencyCode(countryId as CountryId, worldFlags.preset));
  // Matches the engine's lapse check: a slate only lapses when the treasury
  // plus a turn's dues income cannot cover a turn's cost.
  const unfunded = draftCostPerTurn > treasury + duesIncome;
  const dirty = sortedIds(draft) !== sortedIds(committed);
  const approvalBreakdown = approvalTargetBreakdown({
    duesPerWorkerAnnual,
    annualWage,
    activeServices: draft,
    servicesLapsed: unfunded,
    politicalContributionPct,
    pensionCutFraction,
  });
  const serviceBonus = approvalBreakdown.servicesBonus;
  const draftApprovalTarget = approvalBreakdown.target;
  const nextApproval = trendApproval(approval, draftApprovalTarget);
  const nextApprovalDelta = nextApproval - approval;

  async function handleSave() {
    setSaving(true);
    setResult(null);
    try {
      const res = await fetch(`/api/unions/${unionId}/services`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeServices: draft }),
      });
      const data = await res.json();
      setResult({
        ok: res.ok,
        text: res.ok ? "Services updated." : apiErrorText(data, "Failed to update services."),
      });
      if (res.ok) onSaved();
    } catch {
      setResult({ ok: false, text: "Network error. Services were not changed." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-body-lg font-semibold text-foreground">Services</h3>
        <span className="text-body-sm text-muted tabular-nums">
          {activeSet.size} of {UNION_SERVICES.length} selected
        </span>
      </div>
      <p className="text-body text-muted">
        The selected programmes are purchased at the next union settlement for the following turn.
        An unpaid slate earns no benefits. Changes do not cancel services already paid for.
      </p>

      <p className="text-body text-muted">
        Paid services this turn:{" "}
        {suspended || paidServices.length === 0
          ? "None"
          : UNION_SERVICES.filter((service) => paidServices.includes(service.id))
              .map((service) => service.name)
              .join(", ")}
        .
      </p>

      <ul className="divide-y divide-card-border rounded-lg border border-card-border">
        {UNION_SERVICES.map((service) => {
          const on = activeSet.has(service.id);
          const costPerTurn = servicesCostPerTurn(members, annualWage, [service.id]);
          return (
            <li key={service.id} className="flex items-start justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-body font-medium text-foreground">{service.name}</p>
                <p className="text-body-sm text-muted">{service.description}</p>
                <p className="mt-1 text-body-sm text-muted">
                  Costs {cash(costPerTurn)}/turn · +{service.approvalBonus} approval while funded
                </p>
              </div>
              {isHead ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={`${service.name}${on ? ", on" : ", off"}`}
                  disabled={saving || suspended}
                  onClick={() => toggle(service.id)}
                  className={`shrink-0 rounded-full px-3 py-1 text-body-sm font-semibold transition-colors disabled:opacity-50 ${
                    on
                      ? "bg-primary text-primary-foreground"
                      : "border border-card-border text-muted hover:bg-card-elevated"
                  }`}
                >
                  {on ? "On" : "Off"}
                </button>
              ) : (
                <span
                  className={`shrink-0 rounded-full px-3 py-1 text-body-sm font-semibold ${
                    on ? "bg-primary/15 text-primary" : "text-muted"
                  }`}
                >
                  {on ? "Selected" : "Off"}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap gap-4 text-body">
        <div>
          <span className="text-muted">Combined cost per turn:</span>{" "}
          <span className="font-semibold tabular-nums">{cash(draftCostPerTurn)}</span>
        </div>
        <div>
          <span className="text-muted">Dues income per turn:</span>{" "}
          <span className="font-semibold tabular-nums">{cash(duesIncome)}</span>
        </div>
        <div>
          <span className="text-muted">Treasury:</span>{" "}
          <span className="font-semibold tabular-nums">{cash(treasury)}</span>
        </div>
      </div>

      <div className="rounded-lg border border-card-border bg-card-muted/30 p-3 text-body">
        <p className="font-medium text-foreground">
          Approval is {approval.toFixed(1)}. This slate targets {draftApprovalTarget.toFixed(1)}{" "}
          once its paid turn begins.
        </p>
        <p className="mt-1 text-body-sm text-muted">
          Next funded turn: {nextApproval.toFixed(1)} ({nextApprovalDelta >= 0 ? "+" : ""}
          {nextApprovalDelta.toFixed(1)}). Target math: {approvalBreakdown.base} base +
          {serviceBonus} services −{approvalBreakdown.duesPenalty.toFixed(1)} dues −
          {approvalBreakdown.politicalPenalty.toFixed(1)} political spending
          {approvalBreakdown.pensionPenalty > 0
            ? ` −${approvalBreakdown.pensionPenalty.toFixed(1)} unpaid pensions`
            : ""}{" "}
          = {draftApprovalTarget.toFixed(1)}.
        </p>
      </div>

      {unfunded && (
        <p className="text-body-sm font-medium text-warning">
          This slate costs more per turn than the treasury and dues income can cover. Unfunded
          services lapse and stop paying approval.
        </p>
      )}

      {isHead && (
        <button
          type="button"
          disabled={saving || suspended || !dirty}
          onClick={handleSave}
          className="w-fit rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-95 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
        >
          {saving ? "Saving…" : "Save services"}
        </button>
      )}

      {result && (
        <p
          role={result.ok ? "status" : "alert"}
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-body font-medium ${
            result.ok
              ? "border-success/30 bg-success/10 text-success"
              : "border-error/30 bg-error/10 text-error"
          }`}
        >
          <span aria-hidden>{result.ok ? "✓" : "⚠"}</span>
          <span>{result.text}</span>
        </p>
      )}
    </div>
  );
}
