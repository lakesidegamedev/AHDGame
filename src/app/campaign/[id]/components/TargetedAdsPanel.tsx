"use client";

import { useEffect, useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { CampaignReview } from "./CampaignReview";
import { useTranslations } from "next-intl";
import { apiErrorText } from "@/lib/errors/catalog";

interface Target {
  dimension: string;
  bucket: string;
  label?: string;
  dimLabel?: string;
  eligibleAudience: number;
  cohesion: number;
  cost: number;
  currentBonus: number;
  afterBonus: number;
  available: boolean;
  maxCount: number;
}

interface CandidateProfile {
  favorability: number;
  influence: number;
  isPresidential?: boolean;
  campaignStrength?: number;
}

interface Quote {
  fundingCampaigns?: {
    id: string;
    office: string;
    region: string;
    actions: number;
    funds: number;
  }[];
  candidateProfile?: CandidateProfile;
  enabled: boolean;
  message?: string;
  stateId: string;
  regions: { id: string; name: string }[];
  targets: Target[];
  actionCost: number;
  currentTurn: number;
  revision: number;
  maxCount: number;
}

const label = (value: string) => value.replaceAll("_", " ");

function audienceSections(targets: Target[]) {
  const groups: { dim: string; dimLabel: string; options: Target[] }[] = [];
  for (const target of targets) {
    const last = groups[groups.length - 1];
    if (last?.dim === target.dimension) last.options.push(target);
    else {
      groups.push({
        dim: target.dimension,
        dimLabel: target.dimLabel ?? label(target.dimension),
        options: [target],
      });
    }
  }
  return groups;
}

function audienceLabel(target: Target) {
  return target.label ?? `${label(target.dimension)}: ${label(target.bucket)}`;
}

export function TargetedAdsPanel({
  campaignId,
  onResourcesSpent,
}: {
  campaignId?: string;
  onResourcesSpent: () => void;
}) {
  const endpoint = campaignId ? `/api/campaigns/${campaignId}/targeted-ads` : "/api/targeted-ads";
  const { formatFull } = useCurrency();
  const t = useTranslations("elections.campaignTargeting");
  const [fundingId, setFundingId] = useState("");
  const [region, setRegion] = useState("");
  const [targetKey, setTargetKey] = useState("");
  const [count, setCount] = useState(1);
  const [quote, setQuote] = useState<(Quote & { requestKey: string }) | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const requestKey = JSON.stringify([endpoint, region, count, revision]);
  const regionChanged = !!region && !!quote?.enabled && quote.stateId !== region;
  const current = !!quote && quote.requestKey === requestKey && !loading && !regionChanged;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetch(`${endpoint}?count=${count}${region ? `&stateId=${encodeURIComponent(region)}` : ""}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(apiErrorText(data, t("failed")));
        if (!controller.signal.aborted) setQuote({ ...data, requestKey });
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setQuote(null);
          setMessage(error.message ?? t("failed"));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, region, requestKey, count, t]);

  const target = quote?.targets.find((value) => `${value.dimension}:${value.bucket}` === targetKey);

  const maxCount = Math.max(1, target?.maxCount ?? quote?.maxCount ?? 1);
  useEffect(() => {
    setCount((value) => Math.min(value, maxCount));
  }, [maxCount]);

  const funding = quote?.fundingCampaigns?.find((c) => c.id === fundingId);
  const unavailable =
    !!fundingId &&
    (!funding ||
      (!!target &&
        (funding.actions < (quote?.actionCost ?? 0) * count ||
          funding.funds < target.cost * count)));
  const canBuy =
    current &&
    quote.enabled &&
    target?.available &&
    count <= maxCount &&
    count <= quote.maxCount &&
    !busy &&
    !unavailable;
  async function buy() {
    if (!quote || !target || !canBuy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(fundingId && { fundingCampaignId: fundingId }),
          stateId: quote.stateId,
          dimension: target.dimension,
          bucket: target.bucket,
          count,
          quote: { turn: quote.currentTurn, cost: target.cost * count, revision: quote.revision },
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setRevision((value) => value + 1);
        throw new Error(apiErrorText(data, t("failed")));
      }
      setMessage(t("success"));
      onResourcesSpent();
      setRevision((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 space-y-4 rounded-lg border border-card-border bg-card p-4 sm:p-6">
      <h3 className="text-body-lg font-bold">{t("title")}</h3>
      <p className="text-body text-muted">{t("description")}</p>
      {loading && <p role="status">{t("loading")}</p>}
      {quote && !quote.enabled && <p>{quote.message}</p>}
      {quote?.enabled && (
        <>
          {(!!quote.fundingCampaigns?.length || !!fundingId) && (
            <label className="block">
              {t("fundingSource")}
              <select
                className="mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-card-border bg-background px-3 text-body text-foreground"
                value={fundingId}
                disabled={busy || loading}
                onChange={(event) => {
                  setFundingId(event.target.value);
                  setMessage("");
                }}
              >
                <option value="">{t("personalFunding")}</option>
                {fundingId && !funding && <option value={fundingId}>{t("closedFunding")}</option>}
                {quote.fundingCampaigns?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t("raceFunding", {
                      office: label(c.office),
                      region: c.region,
                      actions: c.actions,
                      funds: formatFull(c.funds),
                    })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="block">
            {t("region")}
            <select
              className="mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-card-border bg-background px-3 text-body text-foreground"
              value={region || quote.stateId}
              disabled={busy || loading}
              onChange={(event) => {
                setRegion(event.target.value);
                setTargetKey("");
                setMessage("");
              }}
            >
              {quote.regions.map((value) => (
                <option key={value.id} value={value.id}>
                  {value.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            {t("target")}
            <select
              className="mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-card-border bg-background px-3 text-body text-foreground"
              value={targetKey}
              disabled={busy || loading}
              onChange={(event) => {
                setTargetKey(event.target.value);
                setMessage("");
                setCount(1);
              }}
            >
              <option value="">{t("chooseTarget")}</option>
              {audienceSections(quote.targets).map((section) => (
                <optgroup key={section.dim} label={section.dimLabel}>
                  {section.options.map((value) => (
                    <option
                      key={`${value.dimension}:${value.bucket}`}
                      value={`${value.dimension}:${value.bucket}`}
                    >
                      {audienceLabel(value)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="block">
            {t("quantity")}
            <select
              className="mt-1 block min-h-12 w-full min-w-0 rounded-lg border border-card-border bg-background px-3 text-body text-foreground"
              value={count}
              disabled={busy || loading}
              onChange={(event) => {
                setMessage("");
                setCount(Number(event.target.value));
              }}
            >
              {Array.from({ length: maxCount }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {t("actions", { count: value })}
                </option>
              ))}
            </select>
          </label>
          {target && current && (
            <div className="space-y-2 text-body" aria-live="polite">
              <p>
                {t("reach", {
                  count: target.eligibleAudience.toLocaleString(),
                  cohesion: (target.cohesion * 100).toFixed(0),
                })}
              </p>
              <p>
                {t("bonus", {
                  before: (target.currentBonus * 100).toFixed(2),
                  after: (target.afterBonus * 100).toFixed(2),
                })}
              </p>
              <p className="text-body-sm text-muted">{t("multiplierNote")}</p>
              {quote.candidateProfile &&
                (quote.candidateProfile.favorability < 40 ||
                  quote.candidateProfile.influence < 25 ||
                  (quote.candidateProfile.isPresidential &&
                    (quote.candidateProfile.campaignStrength ?? 0) <= 0)) && (
                  <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-body-sm text-amber-700 dark:text-amber-300">
                    {quote.candidateProfile.isPresidential &&
                    (quote.candidateProfile.campaignStrength ?? 0) <= 0
                      ? t("lowBaseWarningPresidential", {
                          favor: Math.round(quote.candidateProfile.favorability),
                          influence: Math.round(quote.candidateProfile.influence),
                        })
                      : t("lowBaseWarning", {
                          favor: Math.round(quote.candidateProfile.favorability),
                          influence: Math.round(quote.candidateProfile.influence),
                        })}
                  </p>
                )}
              {!target.available && <p>{t("atCap")}</p>}
            </div>
          )}
          {current && !target && quote.targets[0] && (
            <p className="text-body">
              {t(fundingId ? "campaignUnitCost" : "unitCost", {
                funds: formatFull(quote.targets[0].cost),
                actions: quote.actionCost,
              })}
            </p>
          )}
          {unavailable && <p role="status">{t("fundingUnavailable")}</p>}
          <p className="text-body text-muted">{t("decay")}</p>
          {current && target && (
            <CampaignReview
              audience={audienceLabel(target)}
              region={
                quote.regions.find((entry) => entry.id === quote.stateId)?.name ?? quote.stateId
              }
              payer={
                funding
                  ? label(funding.office) + " (" + funding.region + ")"
                  : fundingId
                    ? t("closedFunding")
                    : undefined
              }
              cost={t(fundingId ? "campaignCost" : "cost", {
                funds: formatFull(target.cost * count),
                actions: quote.actionCost * count,
              })}
            />
          )}
          <button
            type="button"
            className="min-h-12 w-full rounded-lg bg-primary text-primary-foreground px-4 py-2 font-semibold disabled:bg-card-border disabled:text-muted"
            disabled={!canBuy}
            onClick={buy}
          >
            {t(busy ? "buying" : "buy")}
          </button>
        </>
      )}
      <p role="status" className="text-body">
        {regionChanged && !loading ? t("regionChanged") : message}
      </p>
      {!loading && (!quote || regionChanged) && (
        <button
          type="button"
          className="min-h-12 px-3 text-primary"
          onClick={() => {
            setMessage("");
            setRevision((value) => value + 1);
          }}
        >
          {t("refresh")}
        </button>
      )}
    </section>
  );
}
