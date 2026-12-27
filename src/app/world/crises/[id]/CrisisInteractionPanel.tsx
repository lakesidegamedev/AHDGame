"use client";

import { automaticCrisisOption } from "@/lib/crises/rules/automaticResponse";
import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import type { CrisisDecisionNode, CrisisDecisionOption, CrisisEffect } from "@/lib/db/types/crisis";
import type { RefugeeReceptionResult } from "@/lib/livingConflict/rules/refugeeReception";
import type { ConflictCivilianLossResult } from "@/lib/livingConflict/rules/civilianLoss";
import { CrisisEffectChip } from "@/components/crises/CrisisRowParts";
import { describeCrisisEffect } from "@/lib/crises/effectDisplay";
import { describeRoleRequirement } from "@/lib/crises/rules/authorization";
import { buildDecisionHistory } from "@/lib/crises/decisionHistory";
import { computeFiscalImpact } from "@/lib/budget/fiscalImpact";
import { computeAidOutcome } from "@/lib/crises/aidScaling";
import { AID_MAX_PCT_GDP, AID_DEFAULT_PCT_GDP } from "@/lib/constants/crises";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryFlagUrlForEra } from "@/lib/constants/flags";
import { useActivePreset } from "@/contexts/RegisteredCountriesContext";
import { Tooltip } from "@/components/ui/Tooltip";
import { Tooltip as HoverTooltip } from "@/components/Tooltip";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";

/** One leader's response to a multi-responder (global) crisis. */
interface LeaderResponse {
  countryId: string;
  characterName: string;
  nodeId: string;
  optionId: string;
  optionLabel: string;
  responseRole?: string;
  effects?: CrisisEffect[];
  responseScores?: Record<string, number>;
  respondedAt: string;
  refugeeReceptionResult?: RefugeeReceptionResult;
}

/** Interaction shape as serialized by GET /api/crises/[id]/interaction (ObjectId → string). */
interface SerializedInteraction {
  _id: string;
  crisisId: string;
  decisionTree: CrisisDecisionNode[];
  currentNodeId: string | null;
  collectiveTarget: number | null;
  collectiveCurrent: number;
  contributors: Array<{ countryId: string; amount: number }>;
  leaderResponses?: LeaderResponse[];
  decisionDeadline: string | null;
  autoResolveOnExpiry?: boolean;
  resolvedAt: string | null;
  resolutionPath: string[];
  resolutionOutcome: string | null;
  globalResponseOutcome?: {
    outcomeId: string;
    label: string;
    description: string;
    scores: Record<string, number>;
    respondedCountries: number;
    eligibleCountries: number;
    campaignStageBefore?: string;
    campaignStageAfter?: string;
    civilianLossResult?: ConflictCivilianLossResult;
  };
}

interface CampaignBrief {
  stage: "posture" | "mobilization" | "operations" | "settlement" | "aftermath";
  stageLabel: string;
  stageTurns: number;
  cycle: number;
  capability: {
    treasuryPctGdp: number;
    militaryReadiness: number;
    logistics: number;
    domesticSupport: number;
    intelligence: number;
  };
  intelligence: {
    riskBand: string;
    confidence: string;
    estimatedRiskMin: number;
    estimatedRiskMax: number;
    summary: string;
  };
  countryMemory: {
    credibility: number;
    warWeariness: number;
    militaryCommitment: number;
    humanitarianCommitment: number;
    covertExposure: number;
  };
  consequenceBands: Record<string, string>;
  optionAvailability: Record<string, { eligible: boolean; reasons: string[] }>;
}

const CAMPAIGN_STAGES = ["posture", "mobilization", "operations", "settlement", "aftermath"];

function campaignLabel(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function roleLabel(role?: string): string | null {
  if (!role) return null;
  return role.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatTimeRemaining(deadlineIso: string): string | null {
  const minutes = Math.ceil((new Date(deadlineIso).getTime() - Date.now()) / 60_000);
  if (minutes <= 0) return "Expired";
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hours > 0 ? `${hours}h ${mins}m remaining` : `${mins}m remaining`;
}

/**
 * Live deadline label that re-renders each minute so the countdown reads as
 * urgent rather than stale on a long-lived page. Turns rose once under an hour.
 */
function DeadlineCountdown({ deadlineIso }: { deadlineIso: string }) {
  const [label, setLabel] = useState(() => formatTimeRemaining(deadlineIso));
  useEffect(() => {
    const tick = () => setLabel(formatTimeRemaining(deadlineIso));
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, [deadlineIso]);

  if (!label) return null;
  const urgent =
    label === "Expired" ||
    (!label.includes("h") && parseInt(label, 10) <= 60 && !Number.isNaN(parseInt(label, 10)));
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-body-sm font-medium tabular-nums ${
        urgent
          ? "border-error/30 bg-error/10 text-error"
          : "border-card-border bg-card-elevated text-muted"
      }`}
    >
      <svg className="h-3 w-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
      {label}
    </span>
  );
}

/**
 * Compact, signed, color-coded effect chips. Mirrors the EffectPills pattern on
 * the crises list page so the two surfaces read consistently. Used both to
 * preview what a decision option will do and to show a resolution's net effect.
 */
function EffectChips({ effects, max = 4 }: { effects: CrisisEffect[]; max?: number }) {
  if (!effects || effects.length === 0) return null;
  const shown = effects.slice(0, max);
  const overflow = effects.length - shown.length;
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((e, i) => (
        <CrisisEffectChip key={i} effect={e} />
      ))}
      {overflow > 0 && (
        <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
          +{overflow} more
        </span>
      )}
    </div>
  );
}

/**
 * One leader's response, rendered as a single compact row: flag + nation, the
 * leader's name, their chosen option, and the option's effects collapsed into a
 * tooltip-on-hover chip count so a roomful of responders stays readable.
 */
function LeaderResponseRow({ r, effects }: { r: LeaderResponse; effects: CrisisEffect[] }) {
  const countryName = useCountryDisplayName();
  const preset = useActivePreset();
  return (
    <li className="flex items-center gap-2 text-body-sm">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={getCountryFlagUrlForEra(r.countryId, preset, 40)}
        alt=""
        width={20}
        height={14}
        loading="lazy"
        className="h-3.5 w-5 shrink-0 rounded-[2px] object-cover ring-1 ring-card-border"
      />
      <span className="font-medium text-foreground shrink-0">
        {countryName(r.countryId as CountryId)}
      </span>
      {r.responseRole ? (
        <span className="rounded-full border border-card-border px-1.5 py-0.5 text-body-sm uppercase tracking-wide text-muted">
          {roleLabel(r.responseRole)}
        </span>
      ) : null}
      <span className="text-muted/70 shrink-0">·</span>
      <span className="text-muted truncate">
        {/* Older background responses were stored as "Unknown leader". */}
        {r.characterName === "Unknown leader" ? "Government" : r.characterName}
      </span>
      {r.refugeeReceptionResult ? (
        <span
          className="text-muted tabular-nums"
          title={[
            ...r.refugeeReceptionResult.routes.map(
              (route) =>
                `${route.originRegionId} to ${route.destinationRegionId}: ${Math.round(route.people).toLocaleString()} people`
            ),
            `Annual initial services in host currency: ${Math.round(r.refugeeReceptionResult.annualServiceCost).toLocaleString()}`,
          ].join("; ")}
        >
          {Math.round(r.refugeeReceptionResult.movedPeople).toLocaleString()} received;
          {r.refugeeReceptionResult.movedPeople > 0
            ? `support through turn ${r.refugeeReceptionResult.serviceEndTurn - 1}`
            : ""}
        </span>
      ) : null}
      <span className="ml-auto flex items-center gap-1.5 shrink-0">
        <span className="rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-body-sm font-medium text-primary">
          {r.optionLabel}
        </span>
        {effects.length > 0 && (
          <span
            title={effects
              .map((e) => {
                const view = describeCrisisEffect(e);
                return `${view.target} ${view.amount}`;
              })
              .join(" · ")}
            className="cursor-help text-body-sm text-muted tabular-nums"
          >
            {effects.length} effect{effects.length === 1 ? "" : "s"}
          </span>
        )}
      </span>
    </li>
  );
}

function CampaignBriefPanel({ brief }: { brief: CampaignBrief }) {
  const currentStage = CAMPAIGN_STAGES.indexOf(brief.stage);
  const capacity = [
    ["Readiness", brief.capability.militaryReadiness],
    ["Logistics", brief.capability.logistics],
    ["Mandate", brief.capability.domesticSupport],
    ["Intelligence", brief.capability.intelligence],
  ] as const;
  const scars = Object.entries(brief.consequenceBands).filter(([, band]) => band !== "low");
  const treasuryPctGdp = Math.abs(brief.capability.treasuryPctGdp * 100).toFixed(2);
  const treasuryLabel =
    brief.capability.treasuryPctGdp < 0
      ? `Treasury debt ${treasuryPctGdp}% GDP`
      : `Treasury surplus ${treasuryPctGdp}% GDP`;
  return (
    <div className="rounded-lg border border-primary/20 bg-primary/[0.03] p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-body-sm font-medium text-primary">Active standoff</p>
          <p className="text-body font-semibold text-foreground">{brief.stageLabel}</p>
        </div>
        <p className="text-body-sm text-muted">{treasuryLabel}</p>
      </div>
      <div className="grid grid-cols-5 gap-1">
        {CAMPAIGN_STAGES.map((stage, index) => (
          <div key={stage} className="text-center">
            <div
              className={`h-1.5 rounded-full ${
                index <= currentStage ? "bg-primary" : "bg-card-border"
              }`}
            />
            <p className="mt-1 truncate text-body-sm font-medium text-muted">
              {campaignLabel(stage)}
            </p>
          </div>
        ))}
      </div>
      <div>
        <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
          {capacity.map(([label, value]) => (
            <div key={label}>
              <div className="flex justify-between text-body-sm text-muted">
                <span>{label}</span>
                <span>{Math.round(value)}</span>
              </div>
              <div className="h-1 rounded-full bg-card-border">
                <div
                  className="h-1 rounded-full bg-primary"
                  style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-1.5 text-body-sm leading-relaxed text-muted">
          Readiness comes from your formations. Logistics reflects support equipment across your
          formations; refit them from military stores to raise it. Mandate is government approval;
          intelligence combines readiness and logistics. Crisis spending uses treasury surplus
          first, then adds debt.
        </p>
      </div>
      <details className="rounded-md border border-card-border bg-card/60 px-2.5 py-2 text-body-sm">
        <summary className="cursor-pointer font-medium text-muted hover:text-foreground">
          Intelligence &amp; background ({campaignLabel(brief.intelligence.riskBand)} risk)
        </summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div>
            <p className="font-medium text-muted">Intelligence estimate</p>
            <p className="text-muted">
              Range {brief.intelligence.estimatedRiskMin} to {brief.intelligence.estimatedRiskMax},{" "}
              {brief.intelligence.confidence} confidence
            </p>
          </div>
          <div>
            <p className="font-medium text-muted">Track record</p>
            <p className="text-muted">
              Credibility {Math.round(brief.countryMemory.credibility)} · War weariness{" "}
              {Math.round(brief.countryMemory.warWeariness)} · Military{" "}
              {Math.round(brief.countryMemory.militaryCommitment)} · Relief{" "}
              {Math.round(brief.countryMemory.humanitarianCommitment)}
            </p>
          </div>
        </div>
      </details>
      {scars.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {scars.map(([key, band]) => (
            <span
              key={key}
              className="rounded-full border border-warning/25 bg-warning/5 px-2 py-0.5 text-body-sm text-warning"
            >
              {campaignLabel(key)}: {band}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function OptionPreview({
  option,
  currency,
}: {
  option: CrisisDecisionOption;
  currency: string | null;
}) {
  const costs: string[] = [];
  if (option.requiredBudget && option.requiredBudget > 0) {
    const amount = option.requiredBudget.toLocaleString("en-US");
    costs.push(
      currency ? `${currency} ${amount} from the treasury` : `${amount} from the treasury`
    );
  }
  if (option.treasuryCostPctGdp && option.treasuryCostPctGdp > 0) {
    const share = new Intl.NumberFormat("en-US", {
      style: "percent",
      maximumFractionDigits: 4,
    }).format(option.treasuryCostPctGdp);
    costs.push(`${share} of national GDP from the treasury`);
  }
  const turns = option.durationReductionTurns;

  return (
    <div className="mt-1.5 space-y-0.5 text-body-sm text-foreground/90">
      <div>{costs.length > 0 ? costs.join(" + ") : "No fixed treasury cost listed."}</div>
      {turns != null && turns > 0 && (
        <div>
          Shortens the crisis by up to {turns} {turns === 1 ? "turn" : "turns"}.
        </div>
      )}
    </div>
  );
}

/**
 * Interactive crisis-decision panel for the crisis detail page. Consumes
 * GET /api/crises/[id]/interaction and submits decisions via
 * POST /api/crises/[id]/interact. Renders nothing for crises without an active
 * interaction (non-interactive crises, or when the feature flag is off).
 */
export default function CrisisInteractionPanel({
  crisisId,
  crisisActive,
}: {
  crisisId: string;
  crisisActive?: boolean;
}) {
  const [interaction, setInteraction] = useState<SerializedInteraction | null>(null);
  const [canInteract, setCanInteract] = useState(false);
  const [multiResponder, setMultiResponder] = useState(false);
  const [alreadyResponded, setAlreadyResponded] = useState(false);
  const [responseRole, setResponseRole] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [hasContributed, setHasContributed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aidContext, setAidContext] = useState<{
    senderGdp: number;
    senderTreasuryBalance: number;
    senderCurrencyCode: string;
    alreadyPledged: boolean;
  } | null>(null);
  const [campaignBrief, setCampaignBrief] = useState<CampaignBrief | null>(null);
  const [showCampaignBrief, setShowCampaignBrief] = useState(true);
  const [responseCurrency, setResponseCurrency] = useState<string | null>(null);
  const { showToast } = useToast();

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/crises/${crisisId}/interaction`);
      if (!res.ok) {
        setInteraction(null);
        return;
      }
      const data = await res.json();
      setInteraction(data.interaction ?? null);
      setCanInteract(!!data.canInteract);
      setMultiResponder(!!data.multiResponder);
      setAlreadyResponded(!!data.alreadyResponded);
      setResponseRole(data.responseRole ?? null);
      setAidContext(data.aidContext ?? null);
      setCampaignBrief(data.campaignBrief ?? null);
      setShowCampaignBrief(data.showCampaignBrief !== false);
      setResponseCurrency(data.responseCurrency ?? null);
    } catch {
      setInteraction(null);
    } finally {
      setLoading(false);
    }
  }, [crisisId]);

  useEffect(() => {
    load();
  }, [load]);

  const submit = async (optionId: string) => {
    setSubmitting(optionId);
    setError(null);
    try {
      const res = await fetch(`/api/crises/${crisisId}/interact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ optionId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to submit decision"));
        return;
      }
      if (data.appliedEffects?.length) {
        showToast("Decision applied", "success");
      } else if (data.nextNode) {
        showToast("Decision submitted", "success");
      } else {
        showToast("Response complete", "success");
      }
      setHasContributed(true);
      await load();
    } catch {
      setError("Network error");
    } finally {
      setSubmitting(null);
    }
  };

  const submitAid = async (pctGdp: number) => {
    setSubmitting("aid");
    setError(null);
    try {
      const res = await fetch(`/api/crises/${crisisId}/interact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pctGdp }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorText(data, "Failed to pledge aid"));
        return;
      }
      showToast("Aid pledged — bill sent to your legislature", "success");
      await load();
    } catch {
      setError("Network error");
    } finally {
      setSubmitting(null);
    }
  };

  const submitAidDecline = async (node: CrisisDecisionNode) => {
    const declineOptionId = node.options?.[0]?.optionId;
    setSubmitting("aid");
    try {
      await fetch(`/api/crises/${crisisId}/interact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decline: true, optionId: declineOptionId }),
      });
      await load();
    } finally {
      setSubmitting(null);
    }
  };

  if (loading || !interaction) return null;

  const currentNode =
    interaction.decisionTree.find((n) => n.nodeId === interaction.currentNodeId) ?? null;
  const resolved = !!interaction.resolvedAt;
  const fallback = currentNode ? automaticCrisisOption(currentNode) : undefined;
  const terminalId = interaction.resolutionPath.at(-1);
  const terminalNode = interaction.decisionTree.find(
    (n) => n.nodeId === terminalId && n.type === "terminal"
  );

  return (
    <div className="relative rounded-xl border border-card-border bg-card shadow-card overflow-hidden">
      <div
        className={`absolute inset-x-0 top-0 h-[2px] ${
          resolved
            ? "bg-gradient-to-r from-muted/40 via-muted/20 to-transparent"
            : "bg-gradient-to-r from-primary/60 via-primary/30 to-transparent"
        }`}
      />
      <div className="px-5 py-4 border-b border-card-border flex items-center justify-between gap-3">
        <h2 className="text-body font-semibold text-foreground flex items-center gap-1">
          Crisis response
          <Tooltip content="Interactive crises let players choose a response. Each option has different mechanical effects and political consequences." />
        </h2>
        {!resolved && interaction.decisionDeadline && (
          <DeadlineCountdown deadlineIso={interaction.decisionDeadline} />
        )}
      </div>

      <div className="p-5 space-y-4">
        {showCampaignBrief && campaignBrief && <CampaignBriefPanel brief={campaignBrief} />}

        {/* Active decision node */}
        {!resolved && currentNode && (
          <div>
            <h3 className="text-body-lg font-medium text-foreground">{currentNode.title}</h3>
            <p className="text-body-sm text-muted mt-0.5 mb-3">{currentNode.description}</p>

            {!multiResponder && (
              <div className="mb-3 space-y-1 text-body-sm text-muted">
                <p>
                  {currentNode.type === "collective"
                    ? "Each eligible responder can contribute once."
                    : currentNode.type === "aid"
                      ? "Each eligible country can pledge once."
                      : "This decision closes or advances after one choice."}
                </p>
                <p>
                  {interaction.decisionDeadline && interaction.autoResolveOnExpiry
                    ? fallback
                      ? `If nobody responds by the deadline, the game uses “${fallback.label}”.`
                      : "If nobody responds by the deadline, the window closes."
                    : "There is no automatic choice for this decision."}
                </p>
              </div>
            )}

            {multiResponder && (
              <div className="text-body-sm text-muted -mt-2 mb-3 space-y-1">
                <p>
                  Each nation&rsquo;s leader responds for their own country. The combined choices
                  determine the global outcome.
                </p>
                <p>
                  Governments that send no order do not submit a response. The event applies its
                  default posture when the response window closes.
                </p>
                {responseRole ? (
                  <p className="font-medium text-foreground/80">
                    Your role: {roleLabel(responseRole)}
                  </p>
                ) : null}
              </div>
            )}

            {currentNode.type === "collective" && (
              <div className="mb-3">
                <div className="flex items-center justify-between text-body-sm mb-1">
                  <span className="text-muted">Response fund</span>
                  <span className="tabular-nums">
                    ${interaction.collectiveCurrent.toLocaleString("en-US")} / $
                    {(interaction.collectiveTarget ?? 0).toLocaleString("en-US")}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{
                      width: `${Math.min(100, (interaction.collectiveCurrent / (interaction.collectiveTarget || 1)) * 100)}%`,
                    }}
                  />
                </div>
                {interaction.contributors.length > 0 && (
                  <p className="text-body-sm text-muted mt-1">
                    {interaction.contributors.length} contributor
                    {interaction.contributors.length === 1 ? "" : "s"}
                  </p>
                )}
              </div>
            )}

            {currentNode.type === "aid" && aidContext && (
              <AidSlider
                node={currentNode}
                ctx={aidContext}
                disabled={!canInteract || aidContext.alreadyPledged || !!submitting}
                onPledge={(pctGdp) => submitAid(pctGdp)}
                onDecline={() => submitAidDecline(currentNode)}
              />
            )}

            {currentNode.type !== "aid" &&
              !(multiResponder && alreadyResponded) &&
              currentNode.options &&
              currentNode.options.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {currentNode.options.map((option) => {
                    const isSubmitting = submitting === option.optionId;
                    const availability = campaignBrief?.optionAvailability[option.optionId];
                    const disabled =
                      !canInteract ||
                      isSubmitting ||
                      availability?.eligible === false ||
                      (currentNode.type === "collective" && hasContributed);
                    return (
                      <button
                        key={option.optionId}
                        onClick={() => submit(option.optionId)}
                        disabled={disabled}
                        className={`group rounded-lg border border-card-border bg-card-elevated p-3 text-left transition-all hover:border-primary/40 hover:-translate-y-px disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0 motion-reduce:transition-none ${
                          isSubmitting ? "opacity-70" : ""
                        }`}
                      >
                        <div className="text-body font-medium text-foreground">{option.label}</div>
                        <div className="text-body-sm text-muted mt-0.5">{option.description}</div>
                        <OptionPreview option={option} currency={responseCurrency} />
                        <div className="mt-1 flex flex-wrap gap-1">
                          {option.campaignCommitment ? (
                            <span className="rounded-full border border-card-border px-1.5 py-0.5 text-body-sm uppercase tracking-wide text-muted">
                              {campaignLabel(option.campaignCommitment.kind)} commitment
                            </span>
                          ) : null}
                          {option.responseVisibility === "covert" ? (
                            <span className="rounded-full border border-warning/30 bg-warning/5 px-1.5 py-0.5 text-body-sm uppercase tracking-wide text-warning">
                              Covert
                            </span>
                          ) : null}
                        </div>
                        {availability?.eligible === false ? (
                          <ul className="mt-2 space-y-0.5 text-body-sm text-error">
                            {availability.reasons.map((reason) => (
                              <li key={reason}>{reason}</li>
                            ))}
                          </ul>
                        ) : null}
                        {option.collectiveContribution ? (
                          <div className="text-body-sm text-primary mt-1">
                            Contribute ${option.collectiveContribution.toLocaleString("en-US")}
                          </div>
                        ) : null}
                        {option.effects && option.effects.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-card-border/60">
                            <EffectChips effects={option.effects} />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

            {multiResponder && alreadyResponded ? (
              <p className="text-body-sm text-success mt-2">
                Your nation has responded. Other leaders may still respond for theirs.
              </p>
            ) : (
              !canInteract && (
                <p className="text-body-sm text-muted mt-2">
                  Requires: {describeRoleRequirement(currentNode)}
                </p>
              )
            )}
          </div>
        )}

        {/* Resolved */}
        {resolved && (
          <div>
            <div className="flex items-center gap-2">
              <span className="text-body-sm px-2 py-0.5 rounded-full border border-card-border bg-card-elevated text-muted">
                {interaction.resolutionOutcome === "auto"
                  ? "Response window closed"
                  : "Response complete"}
              </span>
            </div>
            {terminalNode?.outcomeMessage ? (
              <p className="text-body text-foreground/80 mt-2 leading-relaxed">
                {terminalNode.outcomeMessage}
              </p>
            ) : terminalNode ? (
              <div className="mt-2">
                <p className="text-body font-medium text-foreground">{terminalNode.title}</p>
                <p className="text-body-sm text-muted mt-0.5 leading-relaxed">
                  {terminalNode.description}
                </p>
              </div>
            ) : null}
            {interaction.resolutionPath.length > 0 &&
              (() => {
                const chosenOptions = interaction.decisionTree.flatMap((node) =>
                  (node.options ?? []).filter((opt) =>
                    interaction.resolutionPath.includes(opt.optionId)
                  )
                );
                const appliedEffects = [
                  ...chosenOptions.flatMap((opt) => opt.effects ?? []),
                  ...(terminalNode?.outcomeEffects ?? []),
                ];
                const totalTurnsCut = chosenOptions.reduce(
                  (sum, opt) => sum + (opt.durationReductionTurns ?? 0),
                  0
                );
                const totalTreasuryPctGdp = chosenOptions.reduce(
                  (sum, opt) => sum + (opt.treasuryCostPctGdp ?? 0),
                  0
                );
                if (
                  chosenOptions.length === 0 &&
                  appliedEffects.length === 0 &&
                  totalTurnsCut === 0 &&
                  totalTreasuryPctGdp === 0
                ) {
                  return null;
                }
                return (
                  <div className="mt-3 rounded-lg border border-card-border bg-card-elevated/60 p-3">
                    <p className="text-body-sm font-medium text-foreground">Resolution receipt</p>
                    {chosenOptions.length > 0 && (
                      <p className="mt-1 text-body-sm text-muted">
                        Chosen: {chosenOptions.map((o) => o.label).join(" -> ")}
                      </p>
                    )}
                    {(totalTreasuryPctGdp > 0 || totalTurnsCut > 0) && (
                      <div className="mt-1.5 flex flex-wrap gap-2 text-body-sm text-muted">
                        {totalTreasuryPctGdp > 0 && (
                          <span>
                            Treasury committed: {(totalTreasuryPctGdp * 100).toFixed(2)}% of GDP
                          </span>
                        )}
                        {totalTurnsCut > 0 && (
                          <span>Duration reduced by {totalTurnsCut} turns</span>
                        )}
                      </div>
                    )}
                    {appliedEffects.length > 0 && (
                      <div className="mt-2">
                        <EffectChips effects={appliedEffects} max={6} />
                      </div>
                    )}
                  </div>
                );
              })()}
            {interaction.globalResponseOutcome ? (
              <div className="mt-3 rounded-lg border border-primary/25 bg-primary/5 p-3">
                <p className="text-body-sm font-medium text-primary">Global outcome</p>
                <p className="mt-1 text-body font-semibold text-foreground">
                  {interaction.globalResponseOutcome.label}
                </p>
                <p className="mt-0.5 text-body-sm leading-relaxed text-muted">
                  {interaction.globalResponseOutcome.description}
                </p>
                <p className="mt-2 text-body-sm text-muted">
                  {interaction.globalResponseOutcome.respondedCountries} of{" "}
                  {interaction.globalResponseOutcome.eligibleCountries} eligible governments
                  responded
                </p>
                {interaction.globalResponseOutcome.civilianLossResult ? (
                  <p className="mt-1 text-body-sm text-muted">
                    <HoverTooltip
                      content={
                        interaction.globalResponseOutcome.civilianLossResult.regions
                          .map(
                            (region) =>
                              `${region.regionId}: ${Math.round(region.deaths).toLocaleString()} civilian deaths`
                          )
                          .join("; ") || "No eligible civilian stock in the authorized territory"
                      }
                    >
                      <span>
                        {Math.round(
                          interaction.globalResponseOutcome.civilianLossResult.deaths
                        ).toLocaleString()}{" "}
                        civilian deaths recorded
                      </span>
                    </HoverTooltip>
                  </p>
                ) : null}
                {interaction.globalResponseOutcome.campaignStageAfter ? (
                  <p className="mt-1 text-body-sm text-muted">
                    Campaign stage: {/* An unchanged stage reads "stayed at X", not "X to X". */}
                    {(interaction.globalResponseOutcome.campaignStageBefore ?? "posture") ===
                    interaction.globalResponseOutcome.campaignStageAfter
                      ? `stayed at ${campaignLabel(interaction.globalResponseOutcome.campaignStageAfter)}`
                      : `${campaignLabel(
                          interaction.globalResponseOutcome.campaignStageBefore ?? "posture"
                        )} to ${campaignLabel(interaction.globalResponseOutcome.campaignStageAfter)}`}
                  </p>
                ) : null}
                {Object.keys(interaction.globalResponseOutcome.scores).length > 0 ? (
                  <details className="mt-2 text-body-sm text-muted">
                    <summary className="cursor-pointer hover:text-foreground">
                      Outcome breakdown
                    </summary>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {Object.entries(interaction.globalResponseOutcome.scores).map(
                        ([axis, value]) => (
                          <span
                            key={axis}
                            className="rounded-full border border-card-border bg-card px-2 py-0.5 text-body-sm text-muted"
                          >
                            {axis.replaceAll("_", " ")} {value > 0 ? "+" : ""}
                            {value}
                          </span>
                        )
                      )}
                    </div>
                  </details>
                ) : null}
              </div>
            ) : null}
            {terminalNode?.outcomeEffects && terminalNode.outcomeEffects.length > 0 && (
              <div className="mt-3 rounded-lg border border-card-border bg-card-elevated p-3">
                <p className="text-body-sm font-medium text-muted mb-2">
                  Net effect, applied at turn resolve
                </p>
                <EffectChips effects={terminalNode.outcomeEffects} max={8} />
              </div>
            )}
          </div>
        )}

        {/* Leadership responses (multi-responder global crises) */}
        {(interaction.leaderResponses?.length ?? 0) > 0 && (
          <div className="pt-3 border-t border-card-border">
            <p className="text-body-sm font-medium text-muted mb-2">
              Government responses · {interaction.leaderResponses!.length}
            </p>
            <ul className="space-y-1.5">
              {interaction.leaderResponses!.slice(0, 6).map((r) => {
                return <LeaderResponseRow key={r.countryId} r={r} effects={r.effects ?? []} />;
              })}
            </ul>
            {interaction.leaderResponses!.length > 6 && (
              <details className="mt-2">
                <summary className="cursor-pointer text-body-sm text-primary hover:underline">
                  Show {interaction.leaderResponses!.length - 6} more government responses
                </summary>
                <ul className="mt-2 space-y-1.5">
                  {interaction.leaderResponses!.slice(6).map((r) => {
                    return <LeaderResponseRow key={r.countryId} r={r} effects={r.effects ?? []} />;
                  })}
                </ul>
              </details>
            )}
          </div>
        )}

        {/* Decision history */}
        {interaction.resolutionPath.length > 0 && (
          <div className="pt-3 border-t border-card-border">
            <p className="text-body-sm font-medium text-muted mb-1.5">Decision history</p>
            <ul className="text-body-sm text-muted space-y-0.5">
              {buildDecisionHistory(interaction.decisionTree, interaction.resolutionPath).map(
                (line, i) => (
                  <li key={i} className="flex gap-1.5">
                    <span className="text-muted/60">{i + 1}.</span>
                    <span>{line}</span>
                  </li>
                )
              )}
            </ul>
          </div>
        )}

        {error && <p className="text-body-sm text-error">{error}</p>}
      </div>
    </div>
  );
}

function AidSlider({
  node,
  ctx,
  disabled,
  onPledge,
  onDecline,
}: {
  node: CrisisDecisionNode;
  ctx: {
    senderGdp: number;
    senderTreasuryBalance: number;
    senderCurrencyCode: string;
    alreadyPledged: boolean;
  };
  disabled: boolean;
  onPledge: (pctGdp: number) => void;
  onDecline: () => void;
}) {
  const max = node.aidMaxPctGdp ?? AID_MAX_PCT_GDP;
  const [pct, setPct] = useState(node.aidDefaultPctGdp ?? AID_DEFAULT_PCT_GDP);
  const { amountLocal, senderEffects } = computeAidOutcome(pct, ctx.senderGdp);
  const { fromSurplus, addedToDebt } = computeFiscalImpact(ctx.senderTreasuryBalance, amountLocal);
  const cur = ctx.senderCurrencyCode;
  const fmt = (n: number) => `${cur} ${Math.round(n).toLocaleString("en-US")}`;
  const approval = senderEffects.find((e) => e.targetType === "approval")?.value ?? 0;

  if (ctx.alreadyPledged) {
    return (
      <p className="text-body-sm text-muted">
        Your country has already pledged aid to this crisis.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <input
        type="range"
        min={0}
        max={max}
        step={max / 100}
        value={pct}
        onChange={(e) => setPct(Number(e.target.value))}
        disabled={disabled}
        className="w-full accent-primary"
      />
      <div className="flex items-center justify-between text-body-sm">
        <span className="text-muted">Pledge</span>
        <span className="tabular-nums font-medium text-foreground">
          {(pct * 100).toFixed(2)}% of GDP · {fmt(amountLocal)}
        </span>
      </div>
      <p className="text-body-sm text-success">
        Diplomatic standing +{approval.toFixed(1)}% if the legislature approves.
      </p>
      <FiscalBadge fromSurplus={fromSurplus} addedToDebt={addedToDebt} fmt={fmt} />
      <div className="flex gap-2">
        <button
          onClick={() => onPledge(pct)}
          disabled={disabled || amountLocal <= 0}
          className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-body font-medium text-primary disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Pledge aid
        </button>
        <button
          onClick={onDecline}
          disabled={disabled}
          className="rounded-lg border border-card-border px-3 py-2 text-body text-muted disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Decline
        </button>
      </div>
    </div>
  );
}

function FiscalBadge({
  fromSurplus,
  addedToDebt,
  fmt,
}: {
  fromSurplus: number;
  addedToDebt: number;
  fmt: (n: number) => string;
}) {
  if (addedToDebt <= 0) {
    return (
      <p className="text-body-sm text-success">Funded from your {fmt(fromSurplus)} surplus.</p>
    );
  }
  if (fromSurplus > 0) {
    return (
      <p className="text-body-sm text-warning">
        {fmt(fromSurplus)} from surplus, {fmt(addedToDebt)} added to national debt (covered at next
        bond issuance).
      </p>
    );
  }
  return (
    <p className="text-body-sm text-warning">
      Adds {fmt(addedToDebt)} to national debt — financed at next bond issuance.
    </p>
  );
}
