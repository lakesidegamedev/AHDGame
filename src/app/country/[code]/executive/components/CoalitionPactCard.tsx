"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { SectionLabel } from "@/components/ui/SectionLabel";
import { apiErrorText } from "@/lib/errors/catalog";
import { partyUrl } from "@/lib/urls";
import type { CoalitionPact } from "@/lib/db/types/governmentFormation";
import { evaluateCabinetQuotaCompliance } from "@/lib/coalitions/rules/pact";

export interface CoalitionPactPartyLabel {
  partyId: string;
  name: string;
  abbreviation: string;
  color: string;
}

export interface CoalitionPactCardProps {
  countryCode: string;
  pact: CoalitionPact;
  currentCabinetSeatsByParty: Record<string, number>;
  partyLabels: Record<string, CoalitionPactPartyLabel>;
  canWithdraw?: boolean;
}

const STATUS_BADGE_MAP: Record<
  CoalitionPact["status"],
  { label: string; color: "success" | "warning" | "error" }
> = {
  pending_signatures: { label: "Pending Signatures", color: "warning" },
  active: { label: "Active", color: "success" },
  strained: { label: "Strained", color: "warning" },
  broken: { label: "Broken", color: "error" },
};

function formatDomainLabel(domain: string): string {
  if (!domain) return domain;
  return domain.charAt(0).toUpperCase() + domain.slice(1);
}

export function CoalitionPactCard({
  countryCode,
  pact,
  currentCabinetSeatsByParty,
  partyLabels,
  canWithdraw = false,
}: CoalitionPactCardProps) {
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const statusMeta = STATUS_BADGE_MAP[pact.status];
  const kindLabel =
    pact.kind === "confidence_and_supply" ? "Confidence & supply" : "Coalition pact";
  const quotaCompliance = evaluateCabinetQuotaCompliance(pact, currentCabinetSeatsByParty);
  const deficitByParty = new Map(quotaCompliance.deficits.map((d) => [d.partyId, d]));
  const recentBreaches = [...(pact.breaches ?? [])].reverse();

  async function handleWithdraw() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/government/coalition-pact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "withdraw" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to withdraw from coalition pact."));
        setConfirmWithdraw(false);
      } else {
        window.location.reload();
      }
    } catch {
      setError("Network error. Please try again.");
      setConfirmWithdraw(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-card-border bg-card p-6 shadow-card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <SectionLabel as="h3">Binding coalition pact</SectionLabel>
          <p className="text-body-sm text-muted">
            {kindLabel} · Signed turn {pact.signedAtTurn}
            {pact.status === "broken" && pact.brokenBy
              ? ` · Broken by ${pact.brokenBy === "pm" ? "Prime Minister" : "partner"}`
              : ""}
          </p>
        </div>
        <Badge color={statusMeta.color} variant="subtle">
          {statusMeta.label}
        </Badge>
      </div>

      {/* Partner cabinet seat quotas */}
      <div className="space-y-2">
        <p className="text-body-sm font-medium text-foreground">Cabinet seat commitments</p>
        <div className="divide-y divide-card-border rounded-lg border border-card-border">
          {pact.partnerPartyIds.map((partyId) => {
            const label = partyLabels[partyId];
            const promised = Math.max(
              0,
              Math.floor(pact.promisedCabinetSeatsByParty[partyId] ?? 0)
            );
            const current = Math.max(0, Math.floor(currentCabinetSeatsByParty[partyId] ?? 0));
            const deficit = deficitByParty.get(partyId);
            return (
              <div
                key={partyId}
                className={`flex items-center justify-between gap-3 px-3 py-2 ${
                  deficit ? "bg-warning/5" : ""
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: label?.color ?? "#64748b" }}
                  />
                  <Link
                    href={partyUrl(countryCode, partyId)}
                    className="truncate text-body-sm font-medium text-foreground transition-colors hover:text-primary hover:underline"
                  >
                    {label ? `${label.name} (${label.abbreviation})` : `Party #${partyId}`}
                  </Link>
                </div>
                <span
                  className={`shrink-0 font-mono text-body-sm tabular-nums ${
                    deficit ? "font-semibold text-warning" : "text-muted"
                  }`}
                >
                  {current} / {promised} seats
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Red-line policy domains */}
      {pact.redLineDomains.length > 0 && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-foreground">Red-line policy domains</p>
          <div className="flex flex-wrap gap-1.5">
            {pact.redLineDomains.map((domain) => (
              <Badge key={domain} color="default" variant="subtle">
                {formatDomainLabel(domain)}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {/* Breach log */}
      {recentBreaches.length > 0 && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-foreground">
            Breach log ({recentBreaches.length})
          </p>
          <ul className="space-y-1.5">
            {recentBreaches.map((breach) => (
              <li
                key={breach.id}
                className="rounded-lg border border-card-border bg-card-elevated/40 px-3 py-2 text-body-sm text-muted"
              >
                <span className="font-medium text-foreground">Turn {breach.turn}:</span>{" "}
                {breach.summary}
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p className="text-body-sm text-error">{error}</p>}

      {canWithdraw && pact.status !== "broken" && (
        <div className="flex items-center justify-end gap-2 pt-1">
          {confirmWithdraw ? (
            <>
              <span className="text-body-sm text-warning">Break this pact?</span>
              <button
                type="button"
                onClick={handleWithdraw}
                disabled={submitting}
                className="rounded-md border border-error/50 bg-error/15 px-3 py-1.5 text-body-sm font-semibold text-error transition-colors hover:bg-error/25 disabled:opacity-50"
              >
                {submitting ? "Withdrawing…" : "Confirm withdrawal"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmWithdraw(false)}
                disabled={submitting}
                className="rounded-md border border-card-border px-3 py-1.5 text-body-sm text-muted transition-colors hover:text-foreground"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmWithdraw(true)}
              className="rounded-md border border-warning/40 bg-warning/10 px-3 py-1.5 text-body-sm font-semibold text-warning transition-colors hover:bg-warning/20"
            >
              Withdraw from pact
            </button>
          )}
        </div>
      )}
    </div>
  );
}
