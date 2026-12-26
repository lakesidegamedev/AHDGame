"use client";

/**
 * Public-facing regime-stability panel for one-party-state countries.
 *
 * Only renders content when the country is currently OPS (the API
 * short-circuits to `{ active: false }` otherwise). Shows the
 * popular-legitimacy band label — never the raw number — plus the
 * current escalation stage, an under-strain warning at Stage 3+, and
 * the last three stage transitions for context.
 *
 * Info-asymmetry rule: no raw scalars cross this surface. The
 * ruling-party-leader's Regime Health tab (Task 7.2) is the only
 * place the diagnostic value is visible.
 */
import { useEffect, useState } from "react";

interface Transition {
  turn: number;
  from: string;
  to: string;
  at: string;
}

interface RegimePublic {
  active: true;
  band: "strong" | "discontent" | "crisis" | "collapsing";
  stage: "stable" | "discontent" | "crisis" | "internalChallenge" | "collapse";
  underStrain: boolean;
  recentTransitions: Transition[];
}

type ApiResponse = RegimePublic | { active: false };

interface Props {
  countryCode: string;
}

const BAND_STYLE: Record<RegimePublic["band"], { label: string; className: string }> = {
  strong: { label: "Strong public support", className: "border-success/40 bg-success/5" },
  discontent: {
    label: "Public discontent visible",
    className: "border-warning/40 bg-warning/5",
  },
  crisis: { label: "Crisis-level legitimacy", className: "border-error/40 bg-error/5" },
  collapsing: {
    label: "Regime legitimacy collapsing",
    className: "border-error/60 bg-error/10",
  },
};

const STAGE_LABEL: Record<RegimePublic["stage"], string> = {
  stable: "Stable",
  discontent: "Public discontent",
  crisis: "Mass unrest",
  internalChallenge: "Internal party challenge",
  collapse: "Regime in collapse",
};

/**
 * Severity coloring for the stage chip. Mirrors the leader-only tab's
 * STAGE_VISUALS palette so both surfaces speak the same color
 * language. The chip stays severity-coded even when the popular band
 * disagrees (e.g. admin force-stage to Crisis with healthy scalars).
 */
const STAGE_CHIP_STYLE: Record<RegimePublic["stage"], string> = {
  stable: "border-card-border bg-card/60 text-foreground",
  discontent: "border-warning/50 bg-warning/15 text-warning",
  crisis: "border-warning/70 bg-warning/20 text-warning font-medium",
  internalChallenge: "border-error/60 bg-error/15 text-error",
  collapse: "border-error/70 bg-error/20 text-error font-semibold",
};

/**
 * In-character flavor text shown under the stage chip. Deliberately
 * timeless — no specific years, no "this week", no "current rate" —
 * so the text reads correctly regardless of game start date or how
 * many turns have elapsed.
 */
const STAGE_BLURB: Record<RegimePublic["stage"], string | null> = {
  stable: null,
  discontent:
    "Whispers grow louder in workers' canteens and university lecture halls. The official press dismisses them; private conversations do not.",
  crisis:
    "Protests spill from the streets into the squares. Editorials abroad sharpen their tone; allies at home grow quieter, calculating.",
  internalChallenge:
    "A faction within the ruling party has broken openly with the leadership. Cadres count loyalties; the state's grip on its own house is no longer assured.",
  collapse:
    "The regime's authority has fractured. Provincial offices act on their own initiative; the question is no longer whether change comes, but on whose terms.",
};

export function RegimeStabilityPanel({ countryCode }: Props) {
  const [data, setData] = useState<ApiResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/country/${countryCode}/regime/public`);
        if (!res.ok) return;
        const body = (await res.json()) as ApiResponse;
        if (!cancelled) setData(body);
      } catch {
        /* swallow; the panel just doesn't render */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [countryCode]);

  if (!data || data.active === false) return null;

  const bandStyle = BAND_STYLE[data.band];

  return (
    <div
      data-testid="regime-stability-panel"
      className={`rounded-lg border ${bandStyle.className} p-4`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">Regime stability</h3>
          <p className="mt-0.5 text-body-sm text-muted" data-testid="regime-band-label">
            {bandStyle.label}
          </p>
        </div>
        {data.stage !== "stable" && (
          <span
            className={`rounded-full border px-2 py-0.5 text-body-sm ${STAGE_CHIP_STYLE[data.stage]}`}
            data-testid="regime-stage-label"
          >
            {STAGE_LABEL[data.stage]}
          </span>
        )}
      </div>

      {STAGE_BLURB[data.stage] && (
        <p className="mt-3 text-body-sm italic text-foreground/75" data-testid="regime-stage-blurb">
          {STAGE_BLURB[data.stage]}
        </p>
      )}

      {data.underStrain && (
        <p className="mt-3 text-body-sm font-medium text-error" data-testid="regime-under-strain">
          Regime under strain
        </p>
      )}

      {data.recentTransitions.length > 0 && (
        <ul
          className="mt-3 space-y-1 text-body-sm text-muted"
          data-testid="regime-recent-transitions"
        >
          {data.recentTransitions.map((t) => (
            <li key={`${t.turn}-${t.from}-${t.to}`}>
              {STAGE_LABEL[t.from as RegimePublic["stage"]] ?? t.from} →{" "}
              <span className="text-foreground">
                {STAGE_LABEL[t.to as RegimePublic["stage"]] ?? t.to}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
