"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ActiveModifier } from "@/lib/approval/activeModifier";
import { regionUrl, regionApiSubUrl, approvalUrl } from "@/lib/urls";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryCode } from "@/lib/country/countryCodes";
import { ModifierList } from "@/components/approval/ModifierChip";
import { computeRegionalConditionMargin } from "@/lib/states/conditions/marginEffects";
import { reconcileRegionApproval } from "@/lib/country/rules/approvalBreakdown";
import { NetEffectTotals } from "@/components/approval/NetEffectTotals";
import { approvalText } from "@/lib/ui/tone";
import { formatPercent, formatScore } from "@/lib/ui/numbers";

interface StateApprovalData {
  stateId: string;
  stateName: string;
  governmentApproval: number;
  governmentApprovalBase: number;
  governmentApprovalModifiers: ActiveModifier[];
}

function approvalColor(v: number) {
  return approvalText(v);
}

export function RegionApprovalClient({
  countryId,
  stateId,
}: {
  countryId: CountryId;
  stateId: string;
}) {
  const t = useTranslations("layout.approval");
  const countryShortLabel = getCountryCode(countryId);

  const [data, setData] = useState<StateApprovalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const url = regionApiSubUrl(countryId, stateId, "metrics");

    fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("Not found"))))
      .then((d) => {
        setData({
          stateId: d.stateId ?? stateId,
          stateName: d.stateName ?? d.regionName ?? stateId,
          governmentApproval: d.governmentApproval ?? 50,
          governmentApprovalBase: d.governmentApprovalBase ?? d.governmentApproval ?? 50,
          governmentApprovalModifiers: d.governmentApprovalModifiers ?? [],
        });
      })
      .catch(() => setError("Failed to load data"))
      .finally(() => setLoading(false));
  }, [countryId, stateId]);

  const modifiers = data?.governmentApprovalModifiers ?? [];
  const netApproval = data
    ? Math.round((data.governmentApproval - data.governmentApprovalBase) * 10) / 10
    : 0;
  const netMargin = computeRegionalConditionMargin(modifiers);
  const reconciliation = data
    ? reconcileRegionApproval(data.governmentApprovalBase, modifiers)
    : null;

  const backHref = regionUrl(countryId, stateId);
  const nationalHref = approvalUrl(countryId);

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <div className="flex items-center gap-2 mb-4 text-body-sm text-muted">
          <Link href={nationalHref} className="hover:text-foreground transition-colors">
            {countryShortLabel} Approval &amp; active effects
          </Link>
          <span>/</span>
          <span>{displayCanadianRegionCode(data?.stateName ?? stateId)}</span>
        </div>

        <h1 className="text-heading font-bold mb-1">
          {displayCanadianRegionCode(data?.stateName ?? stateId)} - Approval &amp; active effects
        </h1>
        <p className="text-body text-muted mb-8">{t("regionalIntro")}</p>

        {loading && (
          <div className="rounded-xl border border-card-border bg-card p-12 text-center">
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-error/30 bg-error/5 p-8 text-center">
            <p className="text-error">{error}</p>
          </div>
        )}

        {!loading && !error && data && (
          <div className="space-y-6">
            <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
              <div className="flex flex-wrap items-end gap-8">
                <div>
                  <p className="text-body-sm font-medium text-muted mb-1">Base score</p>
                  <p className="text-display font-bold tabular-nums text-foreground">
                    {formatPercent(data.governmentApprovalBase, 1)}
                  </p>
                  <p className="text-body-sm text-muted mt-1">{t("beforeEffects")}</p>
                </div>
                <div className="text-heading text-muted font-light">&rarr;</div>
                <div>
                  <p className="text-body-sm font-medium text-muted mb-1">Net approval</p>
                  <p
                    className={`text-display font-bold tabular-nums ${netApproval >= 0 ? "text-success" : "text-warning"}`}
                  >
                    {netApproval >= 0 ? "+" : ""}
                    {netApproval}
                  </p>
                  <p className="text-body-sm text-muted mt-1">
                    {t("activeAfterLimits", { count: modifiers.length })}
                  </p>
                </div>
                <div className="text-heading text-muted font-light">=</div>
                <div>
                  <p className="text-body-sm font-medium text-muted mb-1">{t("target")}</p>
                  <p
                    className={`text-display font-bold tabular-nums ${approvalColor(data.governmentApproval)}`}
                  >
                    {formatPercent(data.governmentApproval, 1)}
                  </p>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-card-border bg-card p-6 shadow-panel">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <h2 className="text-body font-semibold text-muted">Active effects</h2>
                {modifiers.length > 0 && (
                  <NetEffectTotals
                    approvalLabel="Net approval"
                    netApproval={netApproval}
                    netMargin={netMargin}
                  />
                )}
              </div>
              <ModifierList modifiers={modifiers} emptyText="No active effects." />
              {reconciliation && modifiers.length > 0 && (
                <dl className="mt-4 space-y-1 border-t border-card-border/40 pt-3 text-body">
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Base score</dt>
                    <dd className="tabular-nums">{formatScore(reconciliation.base, 1)}</dd>
                  </div>
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted">Conditions and decisions listed above</dt>
                    <dd className="tabular-nums">
                      {reconciliation.effects > 0 ? "+" : ""}
                      {formatScore(reconciliation.effects, 1)}
                    </dd>
                  </div>
                  {reconciliation.adjustments !== 0 && (
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted">
                        Cap, gradual movement toward target, and floor or ceiling
                      </dt>
                      <dd className="tabular-nums">
                        {reconciliation.adjustments > 0 ? "+" : ""}
                        {formatScore(reconciliation.adjustments, 1)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-4 border-t border-card-border/40 pt-1 font-medium">
                    <dt>Approval</dt>
                    <dd className="tabular-nums">{formatPercent(reconciliation.total, 1)}</dd>
                  </div>
                </dl>
              )}
            </div>
          </div>
        )}

        <div className="mt-8 flex items-center gap-3 pt-4 border-t border-card-border/40">
          <Link
            href={backHref}
            className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
          >
            &larr; {data?.stateName ?? "Back"}
          </Link>
          <Link
            href={nationalHref}
            className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
          >
            {countryShortLabel} Approval rankings
          </Link>
        </div>
      </main>
    </div>
  );
}
