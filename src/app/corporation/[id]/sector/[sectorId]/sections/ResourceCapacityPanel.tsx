"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import {
  COMMODITY_LABELS,
  COMMODITY_UNITS,
  EXTRACTABLE_RESOURCES,
} from "@/lib/constants/commodities";
import type { ExtractableResource } from "@/lib/constants/commoditiesCore";
import { MONEY_PERIOD_SUFFIX, scaleMoney, type MoneyPeriod } from "@/lib/constants/moneyTimescale";
import { regionUrl } from "@/lib/urls";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useProspectingSurveys } from "@/hooks/useProspectingSurveys";
import { ProspectingSurveyList } from "@/components/extraction/ProspectingSurveyList";
import { InfoTooltip } from "@/components/InfoTooltip";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import PeriodToggle from "../components/PeriodToggle";
import type {
  ExtractionCapacityRow,
  ExtractionProspectingContext,
  ResourceOpportunity,
} from "../types";
import ProspectModal from "./ProspectModal";

interface ResourceCapacityPanelProps {
  stateResources: Partial<Record<ExtractableResource, number>>;
  /** Per-resource cap/desired/headroom rows from the API (extraction only). */
  capacityRows?: ExtractionCapacityRow[] | null;
  /** Signpost: other states with free capacity for this sector's binding resource(s). */
  opportunities?: ResourceOpportunity[] | null;
  /** Optional prospecting preview context for geology-scaled expected yields. */
  prospectingContext?: ExtractionProspectingContext | null;
  stateId: string;
  countryId: string;
  /** CEO-only Prospect action, gated on gameConfig.prospectingEnabled. */
  isCeo?: boolean;
  corpId?: string;
  rdScore?: number;
  liquidCurrencyCode?: string | null;
  currentTurn?: number;
  prospectingEnabled?: boolean;
  /** Company type allows surveys (extraction main or secondary type). */
  corpCanProspect?: boolean;
}

function formatDepositQty(value: number, compact = true): string {
  if (!Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 10) {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
  }
  return formatCount(Math.round(value), compact);
}

export default function ResourceCapacityPanel({
  stateResources,
  capacityRows,
  opportunities,
  prospectingContext,
  stateId,
  countryId,
  isCeo = false,
  corpId,
  rdScore = 0,
  liquidCurrencyCode,
  currentTurn = 0,
  prospectingEnabled = false,
  corpCanProspect = false,
}: ResourceCapacityPanelProps) {
  const tProspecting = useTranslations("corporations.prospecting");
  const [period, setPeriod] = useState<MoneyPeriod>("turn");
  const [showOtherStates, setShowOtherStates] = useState(false);
  const [prospectResource, setProspectResource] = useState<ExtractableResource | null>(null);

  const rowByResource = new Map((capacityRows ?? []).map((r) => [r.resource, r]));
  const oppByResource = new Map(
    (opportunities ?? []).filter((o) => o.states.length > 0).map((o) => [o.resource, o])
  );
  const presentResources = EXTRACTABLE_RESOURCES.filter(
    (resource) => (stateResources[resource] ?? 0) > 0
  );
  const absentOpportunities = EXTRACTABLE_RESOURCES.filter(
    (resource) => (stateResources[resource] ?? 0) <= 0
  )
    .map((resource) => oppByResource.get(resource))
    .filter((opp): opp is ResourceOpportunity => Boolean(opp));

  const resourcesTabHref = `${regionUrl(countryId as CountryId, stateId)}?tab=resources`;
  const canProspect = isCeo && prospectingEnabled && corpCanProspect && !!corpId;
  const suffix = MONEY_PERIOD_SUFFIX[period];

  const {
    surveys = [],
    mySurveys = [],
    currentTurn: surveyCurrentTurn = null,
    loading: surveysLoading,
    refresh,
  } = useProspectingSurveys({
    stateId,
    countryId,
    includeMine: true,
    enabled: prospectingEnabled,
  });

  const effectiveTurn = surveyCurrentTurn ?? currentTurn;
  const activeResourcesInState = new Set(
    surveys.filter((s) => s.status === "active").map((s) => s.resource)
  );
  const stateSurveyIds = new Set(surveys.map((s) => s._id));
  const mySurveyIds = new Set(mySurveys.map((s) => s._id));
  const myOtherStateSurveys = mySurveys.filter((s) => !stateSurveyIds.has(s._id));

  return (
    <section className="rounded-xl border border-card-border bg-card p-6 shadow-card">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 className="text-heading font-bold text-foreground">Resource availability</h2>
            <InfoTooltip
              width={280}
              trigger={
                <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                  ?
                </span>
              }
            >
              <p className="text-body-sm text-muted">
                Extractable deposits present in this state. Output above a deposit&apos;s capacity
                is capped, and shortages push prices higher. Resources with no deposits here are
                hidden.
              </p>
            </InfoTooltip>
          </div>
          <p className="mt-0.5 text-body-sm text-muted">
            {presentResources.length === 0
              ? "No extractable deposits in this state."
              : `${presentResources.length} ${presentResources.length === 1 ? "deposit" : "deposits"} in this state`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {presentResources.length > 0 && <PeriodToggle period={period} onChange={setPeriod} />}
          <Link
            href={resourcesTabHref}
            className="shrink-0 text-body-sm font-medium text-primary hover:underline"
          >
            Contracts &amp; capacity →
          </Link>
        </div>
      </div>

      {presentResources.length === 0 ? (
        <div className="rounded-lg border border-card-border bg-background/50 p-4 text-body-sm text-muted">
          No extractable deposits are available in this state. Build in another state with deposits
          or switch this sector&apos;s industry.
        </div>
      ) : (
        <div className="space-y-3">
          {presentResources.map((resource) => {
            const capacityDaily = stateResources[resource] ?? 0;
            const row = rowByResource.get(resource);
            const opp = oppByResource.get(resource);
            const unit = COMMODITY_UNITS[resource] ?? "";
            const label = COMMODITY_LABELS[resource] ?? resource;
            const unitSuffix = unit ? `${unit}${suffix}` : suffix;

            const capVal = scaleMoney(row?.capacity ?? capacityDaily, period);
            const desiredVal = row ? scaleMoney(row.desired, period) : null;
            const headroomVal = row ? scaleMoney(row.headroom, period) : null;
            const usedPct =
              row && (row.capacity > 0 ? row.capacity : capacityDaily) > 0
                ? Math.max(
                    0,
                    (row.desired / (row.capacity > 0 ? row.capacity : capacityDaily)) * 100
                  )
                : null;
            const isCapped = row ? row.headroom < 0 || (usedPct ?? 0) >= 100 : false;
            const isTight = !isCapped && (usedPct ?? 0) >= 85;
            const barWidth = usedPct == null ? 0 : Math.min(100, Math.max(0, usedPct));

            return (
              <div
                key={resource}
                className="space-y-3 rounded-lg border border-card-border bg-background/50 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body font-semibold text-foreground">{label}</span>
                    {isCapped ? (
                      <span className="rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-error">
                        Capped
                      </span>
                    ) : isTight ? (
                      <span className="rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-warning">
                        Tight
                      </span>
                    ) : (
                      <span className="rounded-md border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-muted">
                        Available
                      </span>
                    )}
                    {usedPct != null && (
                      <span className="text-body-sm tabular-nums text-muted">
                        {formatPercent(usedPct, 0)} used
                      </span>
                    )}
                    {activeResourcesInState.has(resource) && (
                      <span className="rounded-md border border-primary/30 bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-primary">
                        {tProspecting("surveyActiveBadge")}
                      </span>
                    )}
                  </div>

                  {canProspect && (
                    <button
                      type="button"
                      onClick={() => setProspectResource(resource)}
                      className="rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-body-sm font-medium text-primary transition-colors hover:bg-primary/15"
                    >
                      Prospect
                    </button>
                  )}
                </div>

                {usedPct != null && (
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-card-muted"
                    aria-hidden="true"
                  >
                    <div
                      className={`h-full rounded-full transition-all ${
                        isCapped ? "bg-error/75" : isTight ? "bg-warning/75" : "bg-success/75"
                      }`}
                      style={{ width: `${barWidth}%` }}
                    />
                  </div>
                )}

                <div
                  className={`grid gap-3 text-body-sm tabular-nums ${
                    row ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1"
                  }`}
                >
                  <div>
                    <span className="block text-body-sm text-muted">
                      Capacity ({suffix.slice(1)})
                    </span>
                    <span
                      className="font-semibold text-foreground"
                      title={`${formatDepositQty(capVal, false)} ${unitSuffix}`}
                    >
                      {formatDepositQty(capVal, true)} {unitSuffix}
                    </span>
                  </div>

                  {desiredVal != null && (
                    <div>
                      <span className="block text-body-sm text-muted">
                        State demand ({suffix.slice(1)})
                      </span>
                      <span
                        className="font-semibold text-foreground"
                        title={`${formatDepositQty(desiredVal, false)} ${unitSuffix}`}
                      >
                        {formatDepositQty(desiredVal, true)} {unitSuffix}
                      </span>
                    </div>
                  )}

                  {headroomVal != null && (
                    <div>
                      <span className="block text-body-sm text-muted">
                        {headroomVal < 0
                          ? `Over cap (${suffix.slice(1)})`
                          : `Free headroom (${suffix.slice(1)})`}
                      </span>
                      <span
                        className={`font-semibold ${
                          headroomVal < 0 ? "text-error" : isTight ? "text-warning" : "text-success"
                        }`}
                        title={`${formatDepositQty(headroomVal, false)} ${unitSuffix}`}
                      >
                        {formatDepositQty(Math.abs(headroomVal), true)} {unitSuffix}
                      </span>
                    </div>
                  )}
                </div>

                {opp && opp.states.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-card-border/60 pt-2.5 text-body-sm">
                    <span className="text-muted">Room elsewhere:</span>
                    {opp.states.map((s) => {
                      const freeScaled = scaleMoney(s.headroom, period);
                      return (
                        <Link
                          key={s.stateId}
                          href={`${regionUrl(s.countryId as CountryId, s.stateId)}?tab=resources`}
                          title={`${formatDepositQty(freeScaled, false)} ${unitSuffix} free`}
                          className="inline-flex items-center gap-1 rounded-md border border-card-border bg-card px-2 py-0.5 font-medium text-primary tabular-nums transition-colors hover:border-primary/40 hover:bg-card-elevated"
                        >
                          <span>
                            {displayCanadianRegionCode(s.stateId)} ({s.countryId})
                          </span>
                          <span className="text-muted">
                            +{formatDepositQty(freeScaled, true)} {unit}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {absentOpportunities.length > 0 && (
        <div className="mt-4 border-t border-card-border/60 pt-3">
          <button
            type="button"
            onClick={() => setShowOtherStates((v) => !v)}
            aria-expanded={showOtherStates}
            className="text-body-sm font-medium text-muted transition-colors hover:text-foreground"
          >
            {showOtherStates ? "▾" : "▸"} Other resources not found in this state (
            {absentOpportunities.length})
          </button>

          {showOtherStates && (
            <div className="mt-2.5 space-y-2">
              {absentOpportunities.map((opp) => {
                const resource = opp.resource as ExtractableResource;
                const unit = COMMODITY_UNITS[resource] ?? "";
                const label = COMMODITY_LABELS[resource] ?? opp.resource;
                const unitSuffix = unit ? `${unit}${suffix}` : suffix;
                return (
                  <div
                    key={opp.resource}
                    className="flex flex-wrap items-center gap-1.5 text-body-sm"
                  >
                    <span className="min-w-28 font-medium text-foreground">{label}:</span>
                    {opp.states.map((s) => {
                      const freeScaled = scaleMoney(s.headroom, period);
                      return (
                        <Link
                          key={s.stateId}
                          href={`${regionUrl(s.countryId as CountryId, s.stateId)}?tab=resources`}
                          title={`${formatDepositQty(freeScaled, false)} ${unitSuffix} free`}
                          className="inline-flex items-center gap-1 rounded-md border border-card-border bg-background/60 px-2 py-0.5 font-medium text-primary tabular-nums transition-colors hover:border-primary/40 hover:bg-card-elevated"
                        >
                          <span>
                            {displayCanadianRegionCode(s.stateId)} ({s.countryId})
                          </span>
                          <span className="text-muted">
                            +{formatDepositQty(freeScaled, true)} {unit}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {prospectingEnabled && (
        <div className="mt-5 space-y-5 border-t border-card-border pt-4">
          <div>
            <p className="mb-2 text-body-sm font-medium text-muted">
              {tProspecting("sectionInState")}
            </p>
            <ProspectingSurveyList
              surveys={surveys}
              currentTurn={effectiveTurn}
              loading={surveysLoading}
              highlightCorporationId={corpId}
              mySurveyIds={mySurveyIds}
              emptyMessage={
                myOtherStateSurveys.length > 0 ? tProspecting("emptyInState") : undefined
              }
            />
          </div>

          {myOtherStateSurveys.length > 0 && (
            <div className="border-t border-card-border/60 pt-4">
              <p className="mb-2 text-body-sm font-medium text-muted">
                {tProspecting("sectionOtherStates")}
              </p>
              <ProspectingSurveyList
                surveys={myOtherStateSurveys}
                currentTurn={effectiveTurn}
                showState
                highlightCorporationId={corpId}
                mySurveyIds={mySurveyIds}
              />
            </div>
          )}
        </div>
      )}

      {canProspect && prospectResource && corpId && (
        <ProspectModal
          corpId={corpId}
          stateId={stateId}
          resource={prospectResource}
          capacity={stateResources[prospectResource] ?? 0}
          prospectingContext={prospectingContext}
          rdScore={rdScore}
          liquidCurrencyCode={liquidCurrencyCode}
          onClose={() => setProspectResource(null)}
          onLaunched={() => {
            setProspectResource(null);
            refresh();
          }}
        />
      )}
    </section>
  );
}
