import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/mongodb";
import { formatCount } from "@/lib/ui/numbers";
import { loadMacroNationPage } from "@/lib/world/macro/loadMacroNationPage";

export const dynamic = "force-dynamic";

function formatLabel(value: string): string {
  return value
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function formatGdpMillions(millions: number): string {
  if (millions >= 1_000_000) {
    return `${(millions / 1_000_000).toFixed(2)}T`;
  }
  if (millions >= 1_000) {
    return `${(millions / 1_000).toFixed(1)}B`;
  }
  return `${formatCount(millions)}M`;
}

export default async function MacroNationPage({
  params,
}: {
  params: Promise<{ entityId: string }>;
}) {
  const { entityId } = await params;
  const db = await getDb();
  const data = await loadMacroNationPage(db, entityId);
  if (!data) notFound();

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-card-border bg-card p-5 shadow-card">
        <div className="flex items-center gap-4">
          {data.flagUrl && (
            <img
              src={data.flagUrl}
              alt={`${data.displayName} flag`}
              className="h-14 w-20 shrink-0 rounded-md border border-card-border object-cover shadow-sm"
            />
          )}
          <div>
            <Link href="/world" className="text-body-sm text-primary hover:underline">
              Back to World Map
            </Link>
            <div className="mt-1 flex flex-wrap items-center gap-2.5">
              <h1 className="text-heading font-bold">{data.displayName}</h1>
              {data.isAtWar && (
                <span className="rounded-full border border-danger/50 bg-danger/15 px-2.5 py-0.5 text-caption font-semibold uppercase tracking-wide text-danger">
                  At War
                </span>
              )}
            </div>
            <p className="text-body-sm text-muted capitalize">
              {data.regionLabel} |{" "}
              {data.economicSystem === "planned" ? "Planned Economy" : "Market Economy"} |{" "}
              {data.entityId}
            </p>
          </div>
        </div>
        {data.registeredCountryPath && (
          <Link
            href={data.registeredCountryPath}
            className="rounded-lg border border-card-border bg-background px-4 py-2 text-body-sm font-medium hover:border-primary"
          >
            View national overview
          </Link>
        )}
      </div>

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-caption uppercase tracking-wide text-muted">Capital</div>
          <div className="mt-1 text-body font-semibold text-foreground">
            {data.capital ?? "Unlisted"}
          </div>
        </div>
        <div className="rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-caption uppercase tracking-wide text-muted">Currency</div>
          <div className="mt-1 text-body font-semibold text-foreground">
            {data.currencyCode
              ? `${data.currencyCode} (${data.currencyName ?? data.currencyCode})`
              : "Standard"}
          </div>
        </div>
        <div className="rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-caption uppercase tracking-wide text-muted">Government</div>
          <div className="mt-1 text-body font-semibold text-foreground">
            {data.governmentLabel ?? "Sovereign State"}
          </div>
        </div>
        <div className="rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-caption uppercase tracking-wide text-muted">United Nations</div>
          <div className="mt-1 text-body font-semibold text-foreground">{data.unStatus}</div>
        </div>
      </section>

      {data.activeConflicts.length > 0 && (
        <section className="rounded-xl border border-danger/40 bg-danger/10 p-4 space-y-2">
          <h2 className="text-body-lg font-semibold text-danger">Active Conflicts</h2>
          <ul className="space-y-1.5 text-body-sm">
            {data.activeConflicts.map((conflict) => (
              <li key={conflict.id} className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  href={`/world/conflicts/${conflict.conflictId}`}
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {conflict.name}
                </Link>
                <span className="capitalize text-muted">{formatLabel(conflict.status)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-body-sm text-amber-200">
        Background nation profile: economy, resources, alliances, trade, and diplomacy are tracked
        live here. Full domestic political simulation is planned under the 1.25 expansion.
      </div>

      <section className="rounded-xl border border-card-border bg-card p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-body-lg font-semibold">Economy</h2>
          <p className="text-body-sm text-muted">
            Macro tick: {data.lastMacroTickTurn ?? "Not yet processed"} | Contribution turn:{" "}
            {data.contributionComputedOnTurn}
          </p>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">Population</dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {formatCount(data.population)}
            </dd>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">
              GDP Estimate ({data.gdpSource === "budget" ? "Budget" : "Aggregate"})
            </dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {formatGdpMillions(data.estimatedAnnualGdpAnchorMillions)}
            </dd>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">Trend Growth</dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {data.trendGrowthPercent !== null ? `${data.trendGrowthPercent}%` : "Flat"}
            </dd>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">Stability</dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {data.stabilityPercent}%
            </dd>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">Trade Exposure</dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {data.tradeExposurePercent}%
            </dd>
          </div>
          <div className="rounded-lg border border-card-border bg-background/50 p-3">
            <dt className="text-body-sm text-muted">Fiscal Capacity</dt>
            <dd className="mt-1 text-body-lg font-semibold tabular-nums">
              {data.fiscalCapacityPercent}%
            </dd>
          </div>
          {data.creditRating && (
            <div className="rounded-lg border border-card-border bg-background/50 p-3">
              <dt className="text-body-sm text-muted">Credit Rating</dt>
              <dd className="mt-1 text-body-lg font-semibold">{data.creditRating}</dd>
            </div>
          )}
          {data.debtToGdpPercent !== null && (
            <div className="rounded-lg border border-card-border bg-background/50 p-3">
              <dt className="text-body-sm text-muted">Debt / GDP</dt>
              <dd className="mt-1 text-body-lg font-semibold tabular-nums">
                {data.debtToGdpPercent}%
              </dd>
            </div>
          )}
        </dl>
        {data.provenance === "sourced-scale" && (
          <p className="mt-3 text-body-sm text-muted">
            The opening population and economy come from public data. The other values are
            estimates.
          </p>
        )}
        {data.provenance === "estimated-background" && (
          <p className="mt-3 text-body-sm text-muted">
            Values are coarse simulation estimates for world trade and diplomacy.
          </p>
        )}
      </section>

      <section className="rounded-xl border border-card-border bg-card p-5">
        <h2 className="text-body-lg font-semibold">Policy Outlook &amp; Recent Decisions</h2>
        {data.policyOutlook ? (
          <div className="mt-3 rounded-lg border border-card-border bg-background/50 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-foreground">{data.policyOutlook.headline}</p>
              <span className="text-body-sm text-muted">Turn {data.policyOutlook.updatedTurn}</span>
            </div>
            <p className="text-body-sm text-muted">{data.policyOutlook.rationale}</p>
            <div className="flex flex-wrap gap-3 text-body-sm">
              <span className="rounded border border-card-border px-2 py-0.5">
                Trade: {formatLabel(data.policyOutlook.tradeStance)}
              </span>
              <span className="rounded border border-card-border px-2 py-0.5">
                Fiscal: {formatLabel(data.policyOutlook.fiscalStance)}
              </span>
              <span className="rounded border border-card-border px-2 py-0.5 tabular-nums">
                Alignment tilt: {data.policyOutlook.alignmentTilt}
              </span>
            </div>
          </div>
        ) : (
          <p className="mt-2 text-body-sm text-muted">
            No AI policy outlook has been recorded for this nation yet.
          </p>
        )}

        {data.briefs.length > 0 ? (
          <ul className="mt-4 space-y-3">
            {data.briefs.map((brief) => (
              <li
                key={brief._id}
                className="rounded-lg border border-card-border bg-background/40 p-3 space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{brief.headline}</span>
                  <span className="text-body-sm text-muted">
                    {formatLabel(brief.kind)} | Turn {brief.turn}
                  </span>
                </div>
                <p className="text-body-sm text-muted">{brief.body}</p>
                {brief.actions.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {brief.actions.map((action) => (
                      <Link
                        key={`${brief._id}-${action.href}`}
                        href={action.href}
                        className="text-body-sm text-primary hover:underline"
                      >
                        {action.label}
                      </Link>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-body-sm text-muted">No recent country briefs posted.</p>
        )}
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border border-card-border bg-card p-5">
          <h2 className="text-body-lg font-semibold">Sector Mix</h2>
          {data.sectors.length > 0 ? (
            <ul className="mt-3 space-y-2.5">
              {data.sectors.map((sector) => (
                <li key={sector.sectorType} className="space-y-1">
                  <div className="flex items-center justify-between text-body-sm">
                    <span className="font-medium">{formatLabel(sector.sectorType)}</span>
                    <span className="tabular-nums text-muted">{sector.sharePercent}%</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-card-border">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.min(100, Math.max(1, sector.sharePercent))}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-body-sm text-muted">No aggregate sector data available.</p>
          )}
        </section>

        <section className="rounded-xl border border-card-border bg-card p-5">
          <h2 className="text-body-lg font-semibold">Resource Endowments</h2>
          {data.resources.length > 0 ? (
            <dl className="mt-3 space-y-2">
              {data.resources.map((resource) => (
                <div
                  key={resource.resource}
                  className="flex items-center justify-between border-b border-card-border/50 pb-1.5 text-body-sm last:border-b-0"
                >
                  <dt className="font-medium">{formatLabel(resource.resource)}</dt>
                  <dd className="tabular-nums text-muted">{formatCount(resource.value)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-2 text-body-sm text-muted">No major resource deposits recorded.</p>
          )}
        </section>
      </div>

      <section className="rounded-xl border border-card-border bg-card p-5">
        <h2 className="text-body-lg font-semibold">Alliances &amp; UN Status</h2>
        <p className="mt-2 text-body-sm">
          <span className="text-muted">United Nations: </span>
          <span className="font-medium text-foreground">{data.unStatus}</span>
        </p>
        {data.alliances.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {data.alliances.map((alliance) => (
              <span
                key={alliance.id}
                className="rounded-full border border-card-border bg-background/60 px-3 py-1 text-body-sm"
              >
                {alliance.name}
              </span>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-body-sm text-muted">No recorded organization memberships.</p>
        )}
        {data.relationships.length > 0 && (
          <div className="mt-4">
            <p className="text-body-sm font-medium text-muted">Key Diplomatic Ties</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {data.relationships.map((rel) => (
                <Link
                  key={`${rel.targetId}-${rel.treatyState ?? "none"}`}
                  href={`/world/nation/${encodeURIComponent(rel.targetId)}`}
                  className="rounded border border-card-border px-2.5 py-1 text-body-sm hover:border-primary"
                >
                  {rel.targetId} (alignment {rel.alignment}
                  {rel.treatyState && rel.treatyState !== "none" ? `, ${rel.treatyState}` : ""})
                </Link>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
