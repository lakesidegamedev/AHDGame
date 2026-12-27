"use client";

import { useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import { toastErrorText } from "@/lib/errors/catalog";
import type { CabinetOfficeData } from "../useCabinetOffice";
import { useTranslations } from "next-intl";

type ResetAction = NonNullable<CabinetOfficeData["resetCabinetActions"]>["actions"][number];

const SCOPE_LABELS: Record<ResetAction["scope"], string> = {
  Nat: "National",
  Vet: "Veterans",
  NI: "Northern Ireland",
  SCT: "Scotland",
  WAL: "Wales",
};

const COST_CLASS_LABELS: Record<ResetAction["costClass"], string> = {
  Staff: "Staff (no cash)",
  Ops: "Operating",
  Surge: "Surge",
};

function formatStrength(strength: number, costClass: ResetAction["costClass"]): string {
  const durationTurns = costClass === "Staff" ? 12 : 24;
  if (!Number.isFinite(strength)) return "—";
  return `+${strength.toFixed(2)} pts · ${durationTurns} turns`;
}

function formatOperatingCost(cost: number, currencySymbol: string): string {
  if (!Number.isFinite(cost)) return "—";
  if (cost <= 0) return "No cash cost";
  return `${currencySymbol}${Math.round(cost).toLocaleString()}`;
}

export function ResetCabinetActionPanel({
  model,
  canAct,
  countryCode,
  positionId,
  currencySymbol,
  onUpdate,
}: {
  model: NonNullable<CabinetOfficeData["resetCabinetActions"]>;
  canAct: boolean;
  countryCode: string;
  positionId: string;
  currencySymbol: string;
  onUpdate: () => void;
}) {
  const { showToast } = useToast();
  const translate = useTranslations("worldOrganizations.cabinetActions");
  const [submitting, setSubmitting] = useState<string | null>(null);
  const activeIds = new Set(model.active.map((entry) => entry.actionId));
  const issue = async (actionId: string) => {
    setSubmitting(actionId);
    try {
      const response = await fetch(
        `/api/country/${countryCode}/executive/cabinet/${positionId}/reset-action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ actionId }),
        }
      );
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        const reason = model.actions.find((action) => action.id === actionId)?.blockReason;
        const knownReasons = [
          "inactive_seat",
          "no_authority",
          "no_capacity",
          "no_charges",
          "insufficient_funds",
          "seat_busy",
          "cooldown",
        ] as const;
        const blocked = knownReasons.find((entry) => entry === payload.error) ?? reason;
        showToast(
          blocked
            ? translate(`blocked.${blocked}`)
            : toastErrorText(payload, "Cabinet action failed. Please try again."),
          "error"
        );
        return;
      }
      showToast("Cabinet action is now active", "success");
      onUpdate();
    } catch {
      showToast("Cabinet action failed. Please try again.", "error");
    } finally {
      setSubmitting(null);
    }
  };
  return (
    <section
      className="rounded-xl border border-card-border bg-card p-5"
      aria-label="Cabinet actions"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-heading font-semibold text-foreground">Cabinet actions</h2>
          <p className="mt-1 max-w-3xl text-body text-muted">
            Temporary administrative efforts. They use the member&apos;s shared charge pool and,
            where shown, flexible department cash. They do not replace legislation or create
            Treasury funds.
          </p>
        </div>
        <div className="text-right text-body">
          <p className="font-semibold text-foreground">{model.charges} of 4 charges</p>
          <p className="text-body-sm text-muted">
            {model.nextRechargeTurn === null
              ? "Charge pool full"
              : `Next charge on turn ${model.nextRechargeTurn}`}
          </p>
        </div>
      </div>
      {model.active.length > 0 && (
        <div className="mt-4 rounded-lg border border-success/30 bg-success/10 p-3 text-body">
          <p className="font-semibold text-foreground">Active in this office</p>
          {model.active.map((entry) => (
            <p key={`${entry.actionId}:${entry.startsTurn}`} className="mt-1 text-muted">
              {model.actions.find((action) => action.id === entry.actionId)?.title ??
                entry.actionId}
              {` through turn ${entry.expiresTurn - 1}`}
            </p>
          ))}
        </div>
      )}
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {model.actions.map((action) => {
          const active = activeIds.has(action.id);
          return (
            <article
              key={action.id}
              className="flex flex-col rounded-lg border border-card-border bg-background p-4"
              title={action.description}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-foreground">{action.title}</h3>
                <span className="shrink-0 rounded bg-muted/20 px-2 py-1 text-body-sm text-muted">
                  {COST_CLASS_LABELS[action.costClass] ?? action.costClass}
                </span>
              </div>
              <p className="mt-2 text-body text-muted">{action.brief}</p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-body-sm text-muted">
                <div>
                  <dt>Targets</dt>
                  <dd className="font-medium text-foreground">{action.targetNames.join(", ")}</dd>
                </div>
                <div>
                  <dt>Scope</dt>
                  <dd className="font-medium text-foreground">
                    {SCOPE_LABELS[action.scope] ?? action.scope}
                  </dd>
                </div>
                <div>
                  <dt>Temporary effect</dt>
                  <dd className="font-medium text-success">
                    {formatStrength(action.strength, action.costClass)}
                  </dd>
                </div>
                <div>
                  <dt>Operating cost</dt>
                  <dd className="font-medium text-foreground">
                    {formatOperatingCost(action.operatingCost, currencySymbol)}
                  </dd>
                </div>
              </dl>
              <div className="mt-auto pt-4">
                <button
                  type="button"
                  disabled={
                    !canAct ||
                    action.allowed === false ||
                    active ||
                    model.charges < 1 ||
                    submitting !== null
                  }
                  onClick={() => void issue(action.id)}
                  className="rounded-lg bg-primary px-3 py-2 text-body font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted"
                >
                  {active ? "Active" : submitting === action.id ? "Issuing..." : "Use action"}
                </button>
                {action.blockReason && (
                  <p className="mt-2 text-body-sm text-muted">
                    {translate(`blocked.${action.blockReason}`)}
                  </p>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
