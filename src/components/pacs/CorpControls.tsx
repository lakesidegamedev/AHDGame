"use client";

import { useState } from "react";
import Link from "next/link";
import { Button, Input, Label } from "@/components/ui";
import { apiErrorText } from "@/lib/errors/catalog";
import { corpTargetModeLabel } from "@/lib/pacs/labels";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import { PAC_FIELD_CLASS } from "./pacFormStyles";

export interface CorporationRow {
  corporationId: string;
  name: string;
  liquidCapital: number;
  countryId: string;
  targetForGroup: { mode: "fixed" | "percent"; amount: number; percent: number } | null;
  contributed: number;
  share: number;
}

interface CorpControlsProps {
  groupId: string;
  corp: CorporationRow;
  rules: { minContribution: number; maxContribution: number };
  onDone: () => Promise<void>;
}

export function CorpControls({ groupId, corp, rules, onDone }: CorpControlsProps) {
  const [amount, setAmount] = useState(String(Math.max(rules.minContribution, 100)));
  const [mode, setMode] = useState<"fixed" | "percent">(corp.targetForGroup?.mode ?? "fixed");
  const [targetValue, setTargetValue] = useState(
    corp.targetForGroup
      ? String(
          corp.targetForGroup.mode === "percent"
            ? Math.round(corp.targetForGroup.percent * 10000) / 100
            : corp.targetForGroup.amount
        )
      : "1"
  );
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function contribute() {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contributor: "corporation",
          corporationId: corp.corporationId,
          amount: Number(amount),
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not contribute."));
        return;
      }
      setStatus("One-time gift recorded.");
      await onDone();
    } catch {
      setStatus("Network error. The gift was not recorded.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTarget() {
    setBusy(true);
    setStatus(null);
    try {
      const body =
        mode === "fixed"
          ? {
              corporationId: corp.corporationId,
              mode,
              amount: Number(targetValue),
            }
          : {
              corporationId: corp.corporationId,
              mode,
              percent: Number(targetValue) / 100,
            };
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not set the recurring target."));
        return;
      }
      setStatus("Recurring target saved. This company will give to the group every turn.");
      await onDone();
    } catch {
      setStatus("Network error. The recurring target was not saved.");
    } finally {
      setBusy(false);
    }
  }

  async function clearTarget() {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corporationId: corp.corporationId }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not clear the recurring target."));
        return;
      }
      setStatus("Recurring target cleared.");
      await onDone();
    } catch {
      setStatus("Network error. The recurring target was not cleared.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-card-border bg-background/40 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="text-body font-semibold text-foreground">
          <Link
            href={`/corporation/${corp.corporationId}`}
            className="text-primary-ink hover:underline"
          >
            {corp.name}
          </Link>
        </h4>
        <p className="text-body-sm text-muted tabular-nums">
          Available {formatCount(corp.liquidCapital)} · Given {formatCount(corp.contributed)} (
          {formatPercent(corp.share * 100, 1)} voting power)
        </p>
      </div>

      {corp.targetForGroup && (
        <p className="mt-2 text-body-sm text-muted">
          Current recurring target:{" "}
          <span className="font-medium text-foreground">
            {corp.targetForGroup.mode === "percent"
              ? `${Math.round(corp.targetForGroup.percent * 10000) / 100}% of company cash each turn`
              : `${formatCount(corp.targetForGroup.amount)} each turn`}
          </span>
        </p>
      )}

      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <h5 className="text-body-sm font-semibold text-foreground">One-time gift</h5>
          <p className="text-body-sm text-muted">
            Sent immediately. Allowed range: {formatCount(rules.minContribution)} to{" "}
            {formatCount(rules.maxContribution)}.
          </p>
          <div>
            <Label htmlFor={`corp-gift-${corp.corporationId}`}>Gift amount</Label>
            <Input
              id={`corp-gift-${corp.corporationId}`}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="numeric"
              placeholder="Amount"
              className="text-body-lg sm:text-body"
            />
          </div>
          <Button
            type="button"
            size="lg"
            disabled={busy}
            onClick={() => void contribute()}
            variant="secondary"
          >
            Give one-time gift
          </Button>
        </div>

        <div className="space-y-2 border-t border-card-border pt-4 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <h5 className="text-body-sm font-semibold text-foreground">Recurring target</h5>
          <p className="text-body-sm text-muted">
            Sends money to this group every turn until you change or clear it.
          </p>
          <div>
            <Label htmlFor={`corp-target-mode-${corp.corporationId}`}>How much each turn</Label>
            <select
              id={`corp-target-mode-${corp.corporationId}`}
              value={mode}
              onChange={(event) => setMode(event.target.value as "fixed" | "percent")}
              className={PAC_FIELD_CLASS}
            >
              <option value="fixed">{corpTargetModeLabel("fixed")}</option>
              <option value="percent">{corpTargetModeLabel("percent")}</option>
            </select>
          </div>
          <div>
            <Label htmlFor={`corp-target-value-${corp.corporationId}`}>
              {mode === "percent" ? "Share of company cash (%)" : "Amount each turn"}
            </Label>
            <Input
              id={`corp-target-value-${corp.corporationId}`}
              value={targetValue}
              onChange={(event) => setTargetValue(event.target.value)}
              inputMode="decimal"
              className="text-body-lg sm:text-body"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="lg"
              disabled={busy}
              onClick={() => void saveTarget()}
              variant="secondary"
            >
              Save recurring target
            </Button>
            {corp.targetForGroup && (
              <Button
                type="button"
                size="lg"
                disabled={busy}
                onClick={() => void clearTarget()}
                variant="ghost"
              >
                Clear target
              </Button>
            )}
          </div>
        </div>
      </div>
      {status && (
        <p role="status" className="mt-3 text-body-sm text-muted">
          {status}
        </p>
      )}
    </div>
  );
}
