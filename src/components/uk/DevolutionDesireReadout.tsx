"use client";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { useTranslations } from "next-intl";
import {
  getSovereigntyGovernmentNames,
  sovereigntyRegion,
  usesSovereigntyWording,
} from "@/lib/referendum/rules/sovereigntyRegions";
import type { DevolutionPolicy } from "@/lib/db/types/governorOfficeState";
import type { IndependenceDesireDriftPerRegion } from "@/lib/governorOffice/devolution/rules";
import { WhyThisMoved, type DeltaReason } from "@/components/ui/WhyThisMoved";
import {
  forecastIndependenceDesire,
  MEAN_REVERSION_TARGET,
} from "@/lib/governorOffice/devolution/rules";
export type DesireReadoutData = Pick<
  IndependenceDesireDriftPerRegion,
  "stateId" | "previous" | "trend" | "policy" | "westminsterPolicy" | "drivers" | "delta" | "inputs"
>;
function formatDesireDrift(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(3)}`;
}
const SOVEREIGNTY_STANCE_KEYS = {
  anti: "federalist",
  pro: "autonomist",
  independence: "sovereignty",
} as const satisfies Record<DevolutionPolicy, string>;
export function stanceMessageKey(stateId: string, policy: DevolutionPolicy) {
  if (usesSovereigntyWording(stateId)) return SOVEREIGNTY_STANCE_KEYS[policy];
  return policy === "independence" && stateId === "NIR" ? "reunification" : policy;
}
/** Message keys that name the two governments, by region. */
function readoutKeys(stateId: string) {
  if (usesSovereigntyWording(stateId))
    return {
      desire: "sovereigntyDesire",
      nationalStance: "sovereigntyNationalStance",
      regionalStance: "sovereigntyRegionalStance",
      regionalPolicy: "sovereigntyRegionalPolicy",
      nationalPolicy: "sovereigntyNationalPolicy",
      nationalApproval: "sovereigntyNationalApproval",
      policyHelp: "sovereigntyPolicyHelp",
    } as const;
  return {
    desire: stateId === "NIR" ? "reunificationDesire" : "independenceDesire",
    nationalStance: "westminsterStance",
    regionalStance: "fmStance",
    regionalPolicy: "regionalPolicy",
    nationalPolicy: "nationalPolicy",
    nationalApproval: "nationalApproval",
    policyHelp: "policyHelp",
  } as const;
}
/** Shared by the UK Executive and each regional head of government's office. */
export function DevolutionDesireReadout({ data }: { data: DesireReadoutData }) {
  const t = useTranslations("nav.devolution");
  const forecast = forecastIndependenceDesire({
    previous: data.previous,
    policy: data.policy,
    westminsterPolicy: data.westminsterPolicy,
    ...data.inputs,
  });
  const keys = readoutKeys(data.stateId);
  const region = sovereigntyRegion(data.stateId);
  const governments = getSovereigntyGovernmentNames(data.stateId);
  const rows = [
    [t(keys.regionalPolicy, governments), data.drivers.policy],
    [t(keys.nationalPolicy, governments), data.drivers.westminsterPolicy],
    [
      t("regionalApproval", { value: data.inputs.regionalApproval.toFixed(1) }),
      data.drivers.regionalApproval,
    ],
    [
      t(keys.nationalApproval, { ...governments, value: data.inputs.nationalApproval.toFixed(1) }),
      data.drivers.nationalApproval,
    ],
    [
      t("inflation", {
        country: region?.nationalAdjective ?? "UK",
        value: data.inputs.inflationPercent.toFixed(1),
      }),
      data.drivers.inflation,
    ],
    [
      t("regionalEconomy", {
        country: region?.nationalAdjective ?? "UK",
        value: `${data.inputs.unemploymentGap >= 0 ? "+" : ""}${data.inputs.unemploymentGap.toFixed(1)}`,
      }),
      data.drivers.regionalEconomy,
    ],
    [t("recovery", { value: MEAN_REVERSION_TARGET }), data.drivers.meanReversion],
  ] as const;
  const whyReasons: DeltaReason[] = rows.map(([label, delta]) => ({
    label,
    delta,
    detail:
      delta > 0
        ? "Pushes desire upward this turn."
        : delta < 0
          ? "Pulls desire downward this turn."
          : "No push this turn.",
  }));
  return (
    <div className="space-y-6">
      <WhyThisMoved
        title="Why sovereignty desire moved"
        summary="Top factors changing regional desire this turn."
        totalDelta={data.delta}
        unit=" pts"
        reasons={whyReasons}
      />
      <section className="rounded-xl border border-card-border bg-card p-6">
        <h2 className="text-body text-muted">{t(keys.desire)}</h2>
        <div className="mt-2 text-display font-bold tabular-nums">{data.previous.toFixed(2)}</div>
        <p className="mt-2 text-body tabular-nums text-muted">
          {t("lastTurn", { value: formatDesireDrift(data.trend) })}
        </p>
        <p className="mt-1 text-body-sm text-muted">{t("scale")}</p>
        <p className="mt-3 text-body tabular-nums">
          {t("annualForecast", { value: formatDesireDrift(forecast.annualChange) })}
        </p>
        <p className="mt-1 text-body tabular-nums">
          {forecast.turnsToThreshold === 0
            ? t("thresholdMet", { threshold: forecast.threshold })
            : forecast.turnsToThreshold != null
              ? t("thresholdForecast", {
                  threshold: forecast.threshold,
                  turns: forecast.turnsToThreshold,
                  years: (forecast.turnsToThreshold / TURNS_PER_YEAR).toFixed(1),
                })
              : t("thresholdNotReached", { threshold: forecast.threshold })}
        </p>
        <p className="mt-1 text-body-sm text-muted">
          {t("forecastHelp", { consentBody: region?.consentBodyName ?? "the House of Commons" })}
        </p>
        <div className="mt-4 h-3 overflow-hidden rounded-full bg-card-border" aria-hidden>
          <div
            className="h-full bg-primary"
            style={{ width: `${Math.max(0, Math.min(100, data.previous))}%` }}
          />
        </div>
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            [keys.nationalStance, data.westminsterPolicy],
            [keys.regionalStance, data.policy],
          ] as const
        ).map(([label, policy]) => (
          <section key={label} className="rounded-xl border border-card-border bg-card p-4">
            <h3 className="text-body-lg text-muted">{t(label, governments)}</h3>
            <p className="mt-1 font-semibold">{t(stanceMessageKey(data.stateId, policy))}</p>
          </section>
        ))}
      </div>
      <section className="rounded-xl border border-card-border bg-card p-6">
        <h2 className="text-body text-muted">{t("drivers")}</h2>
        <ul className="mt-3 space-y-2 text-body">
          {rows.map(([label, value]) => (
            <li key={label} className="flex justify-between gap-4">
              <span>{label}</span>
              <span
                className={`tabular-nums ${value > 0 ? "text-success" : value < 0 ? "text-error" : "text-muted"}`}
              >
                {formatDesireDrift(value)}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex justify-between gap-4 border-t border-card-border pt-3 text-body font-medium">
          <span>{t("net")}</span>
          <span className="tabular-nums">{formatDesireDrift(data.delta)}</span>
        </div>
        <p className="mt-3 text-body-sm text-muted">{t(keys.policyHelp, governments)}</p>
      </section>
    </div>
  );
}
