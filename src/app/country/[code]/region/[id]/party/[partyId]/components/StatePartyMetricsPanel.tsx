"use client";

import { Tooltip } from "@/components/ui";
import type { StatePartyData } from "./types";
import { getOrgLabel, getOrgBarColor, getOrgFlavorText } from "./helpers";

// ─── StatePartyMetricsPanel ───────────────────────────────────────────────────

interface StatePartyMetricsPanelProps {
  stateParty: StatePartyData;
}

interface OrgEffect {
  label: string;
  value: string;
  blurb: string;
  tooltip: string;
}

function getOrgEffects(organization: number): OrgEffect[] {
  const votePower = (0.5 + (organization / 100) * 0.5).toFixed(2);
  const primaryPts = Math.round((organization / 100) * 25);
  const nppQuality = organization >= 60 ? "High" : organization >= 30 ? "Mid" : "Low";
  const influence = organization >= 50 ? `+${Math.round(organization * 0.1)}%` : "Baseline";

  return [
    {
      label: "Vote power",
      value: `${votePower}×`,
      blurb: "General-election vote scalar, 0.50× to 1.00×",
      tooltip:
        "Scales your candidates' general-election vote weight in this state. Formula: 0.5 + (Org ÷ 100) × 0.5, so 0 Org is 0.50× and 100 Org is 1.00×.",
    },
    {
      label: "Pres. Primary",
      value: `${primaryPts} pts`,
      blurb: "Home-state primary scoring, 0 to 25 pts",
      tooltip:
        "Adds up to 25 points to presidential primary scoring when this is the candidate's home state. Formula: (Org ÷ 100) × 25.",
    },
    {
      label: "NPP quality",
      value: nppQuality,
      blurb: "Recruitment capacity from Org",
      tooltip:
        "Higher Org unlocks more NPP recruitment slots in this state (2 at low Org, up to 5 at 50%+). Mid starts around 30% Org; High reflects a strong local machine.",
    },
    {
      label: "Influence",
      value: influence,
      blurb: "State influence action edge",
      tooltip:
        "Org nudges success on state-party influence actions targeting NPPs. Below 50% Org there is no bonus (Baseline); above 50% you gain a small positive edge.",
    },
  ];
}

export function StatePartyMetricsPanel({ stateParty }: StatePartyMetricsPanelProps) {
  const orgLabel = getOrgLabel(stateParty.organization);
  const orgValue =
    typeof stateParty.organization === "number"
      ? stateParty.organization.toFixed(1)
      : stateParty.organization;
  const effects = getOrgEffects(stateParty.organization);

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card">
      <div aria-hidden className="h-1 w-full" style={{ backgroundColor: stateParty.partyColor }} />
      {/* Organization Header */}
      <div className="flex items-start justify-between gap-4 border-b border-card-border/60 px-6 pb-4 pt-5">
        <div>
          <div className="mb-1 flex items-center gap-2">
            <svg
              className={`h-4 w-4 ${orgLabel.color}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"
              />
            </svg>
            <h2 className="font-semibold">Party organization</h2>
            <Tooltip
              label="About party organization"
              content="Your party's share of all the organization built in this state. Each Build Organization click adds one unit. A party that stops building here slowly loses share."
            />
          </div>
          <p className="max-w-md text-body-sm leading-relaxed text-muted">
            {getOrgFlavorText(stateParty.organization, stateParty.partyName)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className={`font-mono text-display font-bold tabular-nums ${orgLabel.color}`}>
            {orgValue}%
          </div>
          <div className={`text-body-sm font-semibold ${orgLabel.color}`}>{orgLabel.label}</div>
        </div>
      </div>

      <div className="space-y-4 px-6 py-4">
        {/* Organization Bar */}
        <div>
          <div className="relative h-2.5 overflow-hidden rounded-full bg-card-muted">
            <div
              className={`h-full rounded-full transition-all duration-500 ${getOrgBarColor(stateParty.organization)}`}
              style={{ width: `${Math.min(100, Math.max(0, stateParty.organization))}%` }}
            />
          </div>
          <div className="mt-1.5 text-body-sm tabular-nums text-muted">
            {orgValue}% of statewide Org pool
          </div>
        </div>

        {/* What Org does: crisp 2x2 grid with tooltips */}
        <div>
          <div className="mb-2 text-body-sm font-medium text-muted">What Org does here</div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {effects.map((effect) => (
              <div
                key={effect.label}
                className="flex flex-col justify-between gap-1.5 rounded-lg border border-card-border/70 bg-card-elevated/40 px-3.5 py-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center text-body-sm font-medium text-muted">
                    {effect.label}
                    <Tooltip label={`About ${effect.label}`} content={effect.tooltip} />
                  </div>
                  <div className="shrink-0 font-mono text-body font-bold tabular-nums text-foreground">
                    {effect.value}
                  </div>
                </div>
                <div className="text-body-sm leading-snug text-muted/80">{effect.blurb}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
