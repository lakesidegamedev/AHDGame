"use client";

import { CampaignReview } from "./CampaignReview";
import { useTranslations } from "next-intl";
import { useState, useEffect, useCallback } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatRaceRegion } from "@/lib/utils/raceLocationLabel";
import { bucketLabel, dimensionLabelFor } from "@/lib/demographics/bucketLabels";
import { BLEND, FONT, BLEND_LABEL } from "@/components/blend/tokens";
import { blendButtonStyle, BlendLabel, BlendSelect } from "@/components/blend/BlendControls";
import { apiErrorText } from "@/lib/errors/catalog";

const COST_ACTIONS = 1;

interface CanvassingPanelProps {
  electionId?: string;
  countryId?: string;
  characterActions?: number;
  characterFunds?: number;
  onResourcesSpent?: () => void;
  /**
   * "blend" renders the panel in the Proposal D treatment used by the campaign
   * manager. The standalone /actions/canvass page keeps the default card.
   */
  variant?: "default" | "blend";
}

type CanvassSource = "home" | "travel" | "primaryCampaign" | "runningMateSurrogate";

type EligibilityState =
  | { status: "loading" }
  | { status: "eligible"; stateId: string; source: CanvassSource }
  | { status: "blocked"; reason: "needs_travel" | "needs_primary_campaign"; message: string };

// Mirrors CANVASS_ELIGIBILITY_MESSAGE in src/lib/canvassing/eligibility.ts.
// Duplicated here so the client bundle does not import the server-only resolver.
const ELIGIBILITY_MESSAGE: Record<"needs_travel" | "needs_primary_campaign", string> = {
  needs_travel: "Travel to a state to canvass voters there",
  needs_primary_campaign: "Set your primary campaign state to canvass voters there",
};

const SOURCE_DESCRIPTION: Record<CanvassSource, string> = {
  home: "Boost turnout for specific demographics in your home state or region.",
  travel: "Boost turnout for specific demographics in your travel state.",
  primaryCampaign: "Boost turnout for specific demographics in your primary campaign state.",
  runningMateSurrogate:
    "Boost turnout for the ticket in the state you are campaigning in as running mate. Spends a shared surrogate action.",
};

function calculateMaxCanvasses(actions: number, funds: number, cost: number): number {
  const maxByActions = Math.floor(actions / COST_ACTIONS);
  const maxByFunds = Math.floor(funds / cost);
  return Math.min(maxByActions, maxByFunds, 50);
}

function signedPoints(delta: number): string {
  return `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(2)}`;
}

export function CanvassingPanel({
  electionId,
  countryId,
  characterActions,
  characterFunds,
  onResourcesSpent,
  variant = "default",
}: CanvassingPanelProps) {
  const t = useTranslations("elections.campaignTargeting");
  const [quote, setQuote] = useState<{
    key: string;
    fundsCost: number;
    currency: CurrencyCode;
  } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewRevision, setPreviewRevision] = useState(0);
  const [nativeTargets, setNativeTargets] = useState<Array<{ dimension: string; bucket: string }>>(
    []
  );
  const [preview, setPreview] = useState<{
    bucketBoost: number;
    turnoutBefore: number;
    turnoutAfter: number;
  } | null>(null);
  const blend = variant === "blend";

  // Targets are the census buckets of the player's active campaign state.
  const categories: Array<{
    key: string;
    label: string;
    groups: Array<{ id: string; name: string }>;
  }> = [];
  for (const target of nativeTargets) {
    let category = categories.find((item) => item.key === target.dimension);
    if (!category) {
      category = {
        key: target.dimension,
        label: dimensionLabelFor(target.dimension, countryId),
        groups: [],
      };
      categories.push(category);
    }
    if (!category.groups.some((group) => group.id === target.bucket))
      category.groups.push({
        id: target.bucket,
        name: bucketLabel(`${target.dimension}:${target.bucket}`, countryId),
      });
  }

  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [selectedGroup, setSelectedGroup] = useState<string>("");
  const [count, setCount] = useState(1);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [eligibility, setEligibility] = useState<EligibilityState>({ status: "loading" });

  const refreshEligibility = useCallback(async () => {
    try {
      const res = await fetch("/api/canvassing/eligibility");
      if (!res.ok) {
        setEligibility({
          status: "blocked",
          reason: "needs_travel",
          message: "Unable to determine canvass eligibility.",
        });
        return;
      }
      const data = await res.json();
      if (data.ok) {
        setEligibility({ status: "eligible", stateId: data.stateId, source: data.source });
      } else {
        const reason: "needs_travel" | "needs_primary_campaign" =
          data.reason === "needs_primary_campaign" ? "needs_primary_campaign" : "needs_travel";
        setEligibility({
          status: "blocked",
          reason,
          message: ELIGIBILITY_MESSAGE[reason],
        });
      }
    } catch {
      setEligibility({
        status: "blocked",
        reason: "needs_travel",
        message: "Unable to reach the server. Try again shortly.",
      });
    }
  }, []);

  useEffect(() => {
    refreshEligibility();
  }, [refreshEligibility]);

  const eligibleStateId = eligibility.status === "eligible" ? eligibility.stateId : null;
  const quoteKey = JSON.stringify([
    eligibleStateId,
    electionId,
    selectedCategory,
    selectedGroup,
    count,
    previewRevision,
  ]);
  useEffect(() => {
    if (!eligibleStateId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({
      category: selectedCategory,
      group: selectedGroup,
      count: String(count),
      ...(electionId ? { electionId } : {}),
    });
    setQuote(null);
    setPreview(null);
    setPreviewError("");
    fetch(`/api/canvassing?${query}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(t("failed"));
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (data.stateId !== eligibleStateId) {
          setPreviewError(t("regionChanged"));
          void refreshEligibility();
          return;
        }
        setNativeTargets(data.targets ?? []);
        if (typeof data.fundsCost === "number" && data.currency) {
          setQuote({ key: quoteKey, fundsCost: data.fundsCost, currency: data.currency });
        } else setPreviewError(t("failed"));
        setPreview(data.preview ?? null);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error("Canvassing preview failed", error);
        setPreviewError(t("failed"));
      });
    return () => controller.abort();
  }, [
    eligibleStateId,
    electionId,
    selectedCategory,
    selectedGroup,
    count,
    quoteKey,
    refreshEligibility,
    t,
  ]);

  const activeCategory = categories.find((c) => c.key === selectedCategory) ?? null;

  const selectedAudience = activeCategory?.groups.find((group) => group.id === selectedGroup);
  const activeQuote = quote?.key === quoteKey ? quote : null;
  const fundsCost = activeQuote?.fundsCost;
  const hasResources = characterActions != null && characterFunds != null;
  const maxCanvasses =
    fundsCost == null
      ? 0
      : hasResources
        ? calculateMaxCanvasses(characterActions, characterFunds, fundsCost)
        : 50;

  const totalFundsCost = fundsCost == null ? null : fundsCost * count;
  const totalActionsCost = COST_ACTIONS * count;
  const canAfford =
    totalFundsCost !== null &&
    (!hasResources || (characterActions >= totalActionsCost && characterFunds >= totalFundsCost));

  async function handleCanvass() {
    if (eligibility.status !== "eligible") return;
    if (loading || !selectedCategory || !selectedAudience || !canAfford) return;

    setLoading(true);
    setMessage("");

    try {
      const res = await fetch("/api/canvassing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId,
          stateId: eligibility.stateId,
          category: selectedCategory,
          group: selectedGroup,
          count,
        }),
      });

      const data = await res.json();

      if (res.ok) {
        const prefix = data.count > 1 ? `Canvassed ${data.count}x` : "Canvassed";
        setMessage(`${prefix}: ${data.message}`);
        if (data.effect) {
          setMessage(
            (prev) =>
              `${prev}\n${
                data.effect.turnoutBefore != null && data.effect.turnoutAfter != null
                  ? t("canvassResult", {
                      boost: data.effect.boost,
                      modifier: data.effect.newModifier,
                      before: data.effect.turnoutBefore.toFixed(2),
                      after: data.effect.turnoutAfter.toFixed(2),
                      change: signedPoints(data.effect.turnoutAfter - data.effect.turnoutBefore),
                    })
                  : t("canvassInput", {
                      boost: data.effect.boost,
                      modifier: data.effect.newModifier,
                    })
              }${
                data.effect.legacyBoost !== data.effect.boost
                  ? `\n${t("canvassLegacy", { boost: data.effect.legacyBoost })}`
                  : ""
              }`
          );
        }
        setSelectedGroup("");
        setSelectedCategory("");
        setCount(1);
        onResourcesSpent?.();
      } else {
        setMessage(`Error: ${apiErrorText(data, "Request failed")}`);
        if (
          data.error === ELIGIBILITY_MESSAGE.needs_travel ||
          data.error === ELIGIBILITY_MESSAGE.needs_primary_campaign ||
          data.error === "You can only canvass in your active campaign state"
        ) {
          refreshEligibility();
        }
      }
    } catch (error) {
      setMessage("Error: Failed to canvass. Please try again.");
      console.error("Canvassing error:", error);
    } finally {
      setLoading(false);
    }
  }

  const QUANTITY_OPTIONS = [1, 5, 10];
  const previewCopy = previewError ? (
    <p role="status" className="text-body my-3">
      {previewError}{" "}
      <button type="button" onClick={() => setPreviewRevision((value) => value + 1)}>
        {t("refresh")}
      </button>
    </p>
  ) : preview ? (
    <p className="text-body my-3" aria-live="polite">
      {t("canvassPreview", {
        boost: preview.bucketBoost.toFixed(2),
        before: preview.turnoutBefore.toFixed(2),
        after: preview.turnoutAfter.toFixed(2),
        change: signedPoints(preview.turnoutAfter - preview.turnoutBefore),
      })}
    </p>
  ) : null;

  // ── Shell + heading, per variant ──────────────────────────────────────────
  const shellStyle: React.CSSProperties | undefined = blend ? { marginBottom: 0 } : undefined;
  const shellClass = blend ? "" : "rounded-lg border border-card-border bg-card p-6";

  const heading = blend ? (
    <h3 style={{ margin: "0 0 8px", fontFamily: FONT.sans, fontSize: 16, fontWeight: 600 }}>
      Voter canvassing
    </h3>
  ) : (
    <h3 className="text-body-lg font-bold text-foreground mb-4">Voter canvassing</h3>
  );

  if (eligibility.status === "loading") {
    return (
      <div className={shellClass} style={shellStyle}>
        {heading}
        <div className="min-h-[360px] space-y-4">
          <Skeleton className="h-4 w-3/4" />
          {[1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-10 w-full rounded-md" />
            </div>
          ))}
          <Skeleton className="h-12 w-full rounded-md" />
        </div>
      </div>
    );
  }

  if (eligibility.status === "blocked") {
    return (
      <div className={shellClass} style={shellStyle}>
        {heading}
        {blend ? (
          <p style={{ margin: 0, fontFamily: FONT.sans, fontSize: 14, color: BLEND.muted }}>
            {eligibility.message}
          </p>
        ) : (
          <p className="text-body text-muted">{eligibility.message}</p>
        )}
      </div>
    );
  }

  const activeStateId = eligibility.stateId;
  const activeStateName = formatRaceRegion(activeStateId, (countryId ?? "US") as CountryId);
  const description = SOURCE_DESCRIPTION[eligibility.source];
  const costSuffix =
    totalFundsCost !== null && activeQuote
      ? t("canvassSpend", {
          actions: totalActionsCost,
          funds: formatCurrencyFaceAmount(totalFundsCost, activeQuote.currency),
        })
      : previewError
        ? "Price unavailable"
        : "Loading price…";
  const review =
    selectedGroup && !selectedAudience ? (
      <p role="status">{t("missingAudience")}</p>
    ) : selectedAudience && activeQuote ? (
      <CampaignReview
        audience={selectedAudience.name}
        region={activeStateName}
        cost={costSuffix}
        blend={blend}
      />
    ) : null;

  function quantityStyle(active: boolean, enabled: boolean): React.CSSProperties {
    return {
      border: `1px solid ${active ? BLEND.accent : BLEND.hairlineStrong}`,
      background: active ? "rgba(220,38,38,.12)" : "transparent",
      color: !enabled ? BLEND.mutedDimmer : active ? BLEND.accentInk : BLEND.ink,
      padding: "7px 13px",
      font: "inherit",
      fontFamily: FONT.mono,
      fontSize: 12,
      fontWeight: 600,
      cursor: enabled ? "pointer" : "not-allowed",
    };
  }

  if (blend) {
    return (
      <div style={shellStyle}>
        {heading}
        <p
          style={{
            margin: "0 0 14px",
            fontFamily: FONT.sans,
            fontSize: 14,
            lineHeight: 1.55,
            color: BLEND.muted,
          }}
        >
          Canvassing in <span style={{ color: BLEND.ink, fontWeight: 600 }}>{activeStateName}</span>
          . {description}
        </p>

        {previewCopy}
        <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 460 }}>
          <div>
            <BlendLabel>Demographic category</BlendLabel>
            <div style={{ marginTop: 6 }}>
              <BlendSelect
                value={selectedCategory}
                onChange={(e) => {
                  setSelectedCategory(e.target.value);
                  setSelectedGroup("");
                }}
              >
                <option value="">Select category…</option>
                {categories.map((cat) => (
                  <option key={cat.key} value={cat.key}>
                    {cat.label}
                  </option>
                ))}
              </BlendSelect>
            </div>
          </div>

          {activeCategory && (
            <div>
              <BlendLabel>Specific group</BlendLabel>
              <div style={{ marginTop: 6 }}>
                <BlendSelect
                  value={selectedGroup}
                  onChange={(e) => setSelectedGroup(e.target.value)}
                >
                  <option value="">Select group…</option>
                  {activeCategory.groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </BlendSelect>
              </div>
            </div>
          )}

          <div>
            <BlendLabel>Quantity</BlendLabel>
            <div style={{ marginTop: 6, display: "flex", gap: 6, flexWrap: "wrap" }}>
              {QUANTITY_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCount(n)}
                  disabled={n > maxCanvasses}
                  style={quantityStyle(count === n, n <= maxCanvasses)}
                >
                  {n}x
                </button>
              ))}
              <button
                type="button"
                onClick={() => setCount(maxCanvasses)}
                disabled={maxCanvasses < 1}
                style={quantityStyle(
                  count === maxCanvasses && !QUANTITY_OPTIONS.includes(maxCanvasses),
                  maxCanvasses >= 1
                )}
              >
                {fundsCost == null ? "Max" : `Max (${maxCanvasses})`}
              </button>
            </div>
          </div>
          {review}
          <button
            type="button"
            onClick={handleCanvass}
            disabled={!selectedAudience || loading || !canAfford}
            style={{
              ...blendButtonStyle("primary", !!selectedAudience && !loading && canAfford, true),
              minHeight: 48,
              height: "auto",
              whiteSpace: "normal",
            }}
          >
            {loading
              ? "Canvassing"
              : `Canvass voters${count > 1 ? ` (${count}x)` : ""}${review ? "" : " · " + costSuffix}`}
          </button>

          {message && (
            <div
              style={{
                padding: "11px 14px",
                borderLeft: `2px solid ${BLEND.hairlineStrong}`,
                background: "rgba(255,255,255,.02)",
                fontFamily: FONT.sans,
                fontSize: 12,
                lineHeight: 1.55,
                color: BLEND.ink,
                whiteSpace: "pre-line",
              }}
            >
              {message}
            </div>
          )}
        </div>

        <div
          style={{
            marginTop: 18,
            paddingTop: 14,
            borderTop: `1px solid ${BLEND.hairline}`,
          }}
        >
          <div style={BLEND_LABEL}>How canvassing works</div>
          <ul
            style={{
              margin: "8px 0 0",
              paddingLeft: 18,
              fontFamily: FONT.sans,
              fontSize: 12,
              lineHeight: 1.6,
              color: BLEND.muted,
            }}
          >
            <li>Effectiveness scales with your alignment to the demographic</li>
            <li>
              Twice as effective during active campaign season, the 4 turns before an election
            </li>
            <li>Boosts turnout for this demographic in {activeStateName}</li>
            <li>{t("canvassRules")}</li>
            <li>
              Diminishing returns apply, so each successive canvass is slightly less effective
            </li>
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className={shellClass}>
      {heading}
      <p className="text-body text-muted mb-4">
        Canvassing in <span className="font-semibold text-foreground">{activeStateName}</span>.{" "}
        {description}
      </p>

      {previewCopy}
      <div className="space-y-4">
        <div>
          <label className="block text-body font-medium text-foreground mb-2">
            Demographic category
          </label>
          <select
            aria-label="Demographic category"
            value={selectedCategory}
            onChange={(e) => {
              setSelectedCategory(e.target.value);
              setSelectedGroup("");
            }}
            className="min-h-12 w-full rounded-lg border border-card-border bg-card px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="">Select category...</option>
            {categories.map((cat) => (
              <option key={cat.key} value={cat.key}>
                {cat.label}
              </option>
            ))}
          </select>
        </div>

        {/* Group selector. */}
        {activeCategory && (
          <div>
            <label className="block text-body font-medium text-foreground mb-2">
              Specific group
            </label>
            <select
              aria-label="Specific group"
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              className="min-h-12 w-full rounded-lg border border-card-border bg-card px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="">Select group...</option>
              {activeCategory.groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Quantity selector */}
        <div>
          <label className="block text-body font-medium text-foreground mb-2">Quantity</label>
          <div className="flex flex-wrap gap-2">
            {QUANTITY_OPTIONS.map((n) => (
              <button
                key={n}
                onClick={() => setCount(n)}
                disabled={n > maxCanvasses}
                className={`min-h-12 min-w-12 rounded-lg px-3 py-2 text-body font-medium transition-colors ${
                  count === n
                    ? "bg-primary text-primary-foreground"
                    : n > maxCanvasses
                      ? "bg-muted/20 text-muted cursor-not-allowed"
                      : "bg-card-muted text-foreground hover:bg-primary/20"
                }`}
              >
                {n}x
              </button>
            ))}
            <button
              onClick={() => setCount(maxCanvasses)}
              disabled={maxCanvasses < 1}
              className={`min-h-12 min-w-12 rounded-lg px-3 py-2 text-body font-medium transition-colors ${
                count === maxCanvasses && !QUANTITY_OPTIONS.includes(maxCanvasses)
                  ? "bg-primary text-primary-foreground"
                  : maxCanvasses < 1
                    ? "bg-muted/20 text-muted cursor-not-allowed"
                    : "bg-card-muted text-foreground hover:bg-primary/20"
              }`}
            >
              {fundsCost == null ? "Max" : `Max (${maxCanvasses})`}
            </button>
          </div>
          {review && <div className="mt-3">{review}</div>}
        </div>

        {/* Canvass button */}
        <button
          onClick={handleCanvass}
          disabled={!selectedAudience || loading || !canAfford}
          className="min-h-12 w-full bg-primary hover:bg-primary-dark disabled:bg-muted/50 text-primary-foreground font-medium py-3 px-4 rounded-md transition-colors disabled:cursor-not-allowed"
        >
          {loading
            ? "Canvassing..."
            : `Canvass Voters${count > 1 ? ` (${count}x)` : ""}${review ? "" : " · " + costSuffix}`}
        </button>

        {/* Message */}
        {message && (
          <div className="rounded-md bg-card-muted p-3 text-body text-foreground whitespace-pre-line">
            {message}
          </div>
        )}
      </div>

      <div className="mt-6 rounded-md bg-info/10 p-4">
        <p className="text-body text-foreground">
          <strong>How canvassing works:</strong>
        </p>
        <ul className="mt-2 list-inside list-disc space-y-1 text-body text-muted">
          <li>Effectiveness scales with your alignment to the demographic</li>
          <li>2x more effective during active campaign season (4 turns before election)</li>
          <li>Boosts turnout for this demographic in {activeStateName}</li>
          <li>{t("canvassRules")}</li>
          <li>Diminishing returns apply, so each successive canvass is slightly less effective</li>
        </ul>
      </div>
    </div>
  );
}
