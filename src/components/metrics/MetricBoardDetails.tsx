"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { DenseSection, KVList, KVRow, Tooltip, WhyThisMoved } from "@/components/ui";
import { CategoryIcon } from "@/app/country/[code]/political-metrics/components/categoryIcons";
import type { PrimaryMetricDefinition } from "@/lib/resetMetrics/catalog";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import {
  metricAggregationLabel,
  metricDataBasis,
  metricDomainId,
  metricFreshnessLabel,
  metricHasPolicyPressure,
  metricOwnerLabel,
  metricQualityExplanation,
  metricQualityLabel,
  metricRefreshLabel,
  metricWorldImpactSummary,
  playerMetricDescription,
} from "@/lib/resetMetrics/presentation";
import {
  ResetMetricHistoryChart,
  type ResetMetricDetailResponse,
} from "@/components/metrics/ResetMetricHistoryChart";
import {
  CATEGORY_ICONS,
  buildPolicyDrivers,
  interpretationLabel,
  interpretationShort,
  interpretationTone,
  lawStatePresentation,
  readableCategory,
  regionalDifferenceLabel,
  regionalRankLabel,
  valueLabel,
  type MetricCategory,
  type ResetMetricBoardResponse,
  type ResetMetricCountry,
  type ResetMetricRow,
} from "./metricBoardHelpers";

export {
  CATEGORY_ICONS,
  interpretationLabel,
  interpretationShort,
  interpretationTone,
  lawStatePresentation,
  ordinal,
  readableCategory,
  regionalDifferenceLabel,
  regionalRankLabel,
  valueLabel,
  type MetricCategory,
  type ResetMetricBoardResponse,
  type ResetMetricCountry,
  type ResetMetricRow,
} from "./metricBoardHelpers";

function TextKVRow({ label, text }: { label: string; text: string }) {
  return (
    <KVRow
      label={label}
      mono={false}
      value={<span className="whitespace-normal text-right">{text}</span>}
    />
  );
}

export function EffectLine({
  label,
  points,
  sources,
}: {
  label: string;
  points: number;
  sources: string[];
}) {
  const favorable = points >= 0;
  return (
    <p
      className={`font-mono text-body-sm font-semibold tabular-nums ${favorable ? "text-success" : "text-error"}`}
      title={`${label}: ${sources.join(", ")}`}
    >
      {favorable ? "+" : ""}
      {points.toFixed(2)} {label.toLowerCase()}
    </p>
  );
}

export function EffectDetail({
  label,
  points,
  sources,
}: {
  label: string;
  points: number;
  sources: string[];
}) {
  return (
    <div className="rounded-lg border border-card-border bg-card-muted p-3">
      <EffectLine label={label} points={points} sources={sources} />
      <div className="mt-2 flex flex-wrap gap-1.5">
        {sources.map((source) => (
          <span
            key={source}
            className="rounded border border-card-border bg-card px-2 py-0.5 font-mono text-body-sm text-foreground"
          >
            {source}
          </span>
        ))}
      </div>
    </div>
  );
}

export function StandingLawDetail({
  law,
  interpretation,
  asOfTurn,
}: {
  law: ResetMetricRow["standingLaws"][number] & { leverNote?: string | null };
  interpretation: PrimaryMetricDefinition["interpretation"];
  asOfTurn?: number;
}) {
  const presentation = lawStatePresentation(
    law.state,
    interpretation,
    law.nextFundingTurn != null && asOfTurn != null ? law.nextFundingTurn - asOfTurn : null
  );
  return (
    <div className="rounded-lg border border-card-border bg-card-muted p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-foreground">{law.currentLawTitle}</div>
          <div className="mt-0.5 text-body-sm text-muted">
            {law.familyTitle} · {law.policyLevelTitle}
          </div>
        </div>
        <span
          className={`flex-shrink-0 rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-semibold ${presentation.className}`}
        >
          {presentation.label}
        </span>
      </div>
      <p className="mt-2 text-body-sm leading-relaxed text-muted">{presentation.explanation}</p>
      {law.leverNote && <p className="mt-1 text-body-sm text-muted">{law.leverNote}</p>}
      {law.favorableNormalizedPoints !== null &&
        law.state !== "implementation_stalled" &&
        law.state !== "awaiting_first_funding" && (
          <div
            className={`mt-2 font-mono text-body-sm font-semibold tabular-nums ${presentation.className}`}
          >
            {law.favorableNormalizedPoints >= 0 ? "+" : ""}
            {law.favorableNormalizedPoints.toFixed(2)} pts law effect
          </div>
        )}
    </div>
  );
}

export function ConditionScoreLabel({ score }: { score: number | null }) {
  if (score === null || !Number.isFinite(score)) return <>Not scored</>;
  return (
    <>
      Score{" "}
      <span className="font-mono font-semibold tabular-nums text-foreground">
        {Math.round(score)}
      </span>
      /100
    </>
  );
}

export function MetricRow({
  countryId,
  metric,
  onOpen,
}: {
  countryId: ResetMetricCountry;
  metric: ResetMetricRow;
  onOpen: () => void;
}) {
  const preset = useWorldPreset();
  return (
    <article className="rounded-xl border border-card-border bg-card shadow-card transition-colors">
      <div
        role="button"
        tabIndex={0}
        aria-label={`Open ${metric.name}`}
        onClick={onOpen}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") onOpen();
        }}
        className="card-hover flex cursor-pointer items-center gap-4 rounded-xl p-4"
      >
        <div className="w-24 flex-shrink-0 text-center">
          <span
            className={`inline-flex rounded border px-2 py-1 text-body-sm font-semibold ${interpretationTone(metric.interpretation)}`}
          >
            {interpretationShort(metric.interpretation)}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <h3 className="text-body-lg font-semibold leading-snug text-foreground">
              {metric.name}
            </h3>
            <Tooltip
              content={`${playerMetricDescription(metric)} ${interpretationLabel(metric.interpretation)}. Managed by ${metricOwnerLabel(metric.owner)}.`}
              label={`About ${metric.name}`}
            />
          </div>
          <p className="mt-0.5 text-body-sm leading-normal text-muted">
            {playerMetricDescription(metric)}
          </p>
          {(metric.temporaryActionEffect || metric.legislativeEffect) && (
            <div className="mt-1.5 flex flex-wrap gap-3">
              {metric.temporaryActionEffect && (
                <EffectLine
                  label="Temporary Cabinet effect"
                  points={metric.temporaryActionEffect.favorableNormalizedPoints}
                  sources={metric.temporaryActionEffect.contributingActions}
                />
              )}
              {metric.legislativeEffect && (
                <EffectLine
                  label="Law change from opening"
                  points={metric.legislativeEffect.favorableNormalizedPoints}
                  sources={metric.legislativeEffect.contributingPrograms}
                />
              )}
            </div>
          )}
          {metric.policyPressure && (
            <p className="mt-1 font-mono text-body-sm tabular-nums text-muted">
              Policy driver: {metric.policyPressure.combined >= 0 ? "+" : ""}
              {metric.policyPressure.combined.toFixed(2)} pts. Open for breakdown.
            </p>
          )}
        </div>
        <div className="w-72 max-w-[35%] flex-shrink-0 text-right">
          <div className="font-mono text-heading font-semibold leading-tight tabular-nums text-foreground">
            {valueLabel(metric, countryId, preset)}
          </div>
          <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
            Condition score:{" "}
            {metric.conditionScore === null
              ? "Not scored"
              : `${metric.conditionScore.toFixed(1)} / 100`}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {interpretationLabel(metric.interpretation)}
          </div>
          <div className="mt-0.5 text-body-sm text-muted">
            {metricFreshnessLabel(
              metric.observation.observedAtTurn ?? metric.observation.lastUpdatedTurn,
              metric.observation.source.includes("national rollup"),
              metric.refresh
            )}
          </div>
        </div>
        <span className="flex-shrink-0 text-muted">→</span>
      </div>
    </article>
  );
}

export function CategoryDetail({
  board,
  category,
  displayName,
  onBack,
  onOpenMetric,
  onCompareCategory,
}: {
  board: ResetMetricBoardResponse;
  category: MetricCategory;
  displayName: string;
  onBack: () => void;
  onOpenMetric: (metric: ResetMetricRow) => void;
  onCompareCategory: () => void;
}) {
  const [sort, setSort] = useState<"catalog" | "alpha" | "value">("catalog");
  const rows = useMemo(() => {
    const next = [...category.metrics];
    if (sort === "alpha") next.sort((left, right) => left.name.localeCompare(right.name));
    if (sort === "value") {
      next.sort(
        (left, right) =>
          (right.observation.value ?? Number.NEGATIVE_INFINITY) -
          (left.observation.value ?? Number.NEGATIVE_INFINITY)
      );
    }
    return next;
  }, [category.metrics, sort]);
  const sourced = category.metrics.length - category.provisional;

  return (
    <section className="mt-4 flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          ← {board.scope === "national" ? "National" : "Regional"} overview
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-card-border bg-card p-4 shadow-card">
        <span className="text-primary">
          <CategoryIcon icon={CATEGORY_ICONS[category.id] ?? "library"} className="h-6 w-6" />
        </span>
        <div className="min-w-[200px] flex-1">
          <h2 className="text-heading font-semibold text-foreground">{category.name}</h2>
          <div className="mt-0.5 text-body-sm text-muted">
            {displayName} · {category.metrics.length} tracked metrics
          </div>
        </div>
        <div className="text-right">
          <div className="flex items-center justify-end gap-1 text-body-sm font-medium text-muted">
            <span>Domain condition</span>
            <Tooltip
              content="Average of the 0 to 100 condition scores in this category. Higher is better."
              label="About domain condition"
            />
          </div>
          <div className="mt-1 font-mono text-display font-semibold leading-none tabular-nums text-success">
            {category.conditionScore === null ? "n/a" : Math.round(category.conditionScore)}
            {category.conditionScore !== null && (
              <span className="text-body-sm font-normal text-muted">/100</span>
            )}
          </div>
        </div>
        <div className="text-body-sm text-muted">
          <div className="font-medium text-foreground">Data coverage</div>
          <div className="mt-0.5 font-mono tabular-nums">
            {sourced} direct or calculated · {category.provisional} estimated
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={onCompareCategory}>
          Compare this domain
        </Button>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2.1fr)_minmax(250px,1fr)]">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-body-sm font-semibold text-muted">
              Primary metrics · reported units
            </span>
            <label className="flex items-center gap-2 text-body-sm text-muted">
              Sort
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as typeof sort)}
                className="rounded-md border border-card-border bg-card px-2 py-1 text-body-sm text-foreground"
              >
                <option value="catalog">Catalog order</option>
                <option value="alpha">Alphabetical</option>
                <option value="value">Observed value</option>
              </select>
            </label>
          </div>
          {rows.map((metric) => (
            <MetricRow
              key={metric.id}
              countryId={board.countryId}
              metric={metric}
              onOpen={() => onOpenMetric(metric)}
            />
          ))}
        </div>

        <div className="flex flex-col gap-4">
          <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
            <DenseSection title="Reading direction">
              <div className="mt-2 flex flex-col gap-2 text-body-sm text-muted">
                <span>
                  <strong className="font-semibold text-success">Higher:</strong> higher values are
                  generally better.
                </span>
                <span>
                  <strong className="font-semibold text-warning">Lower:</strong> lower values are
                  generally better.
                </span>
                <span>
                  <strong className="font-semibold text-primary">Band:</strong> a balanced range is
                  preferred.
                </span>
                <span>
                  <strong className="font-semibold text-foreground">Context:</strong> good or bad
                  depends on goals and conditions.
                </span>
              </div>
            </DenseSection>
          </div>
          <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
            <DenseSection title="Active policy pressure">
              <div className="mt-2">
                {category.influenced > 0 ? (
                  <div className="flex flex-col gap-1.5 text-body-sm text-foreground">
                    {category.metrics.filter(metricHasPolicyPressure).map((metric) => (
                      <button
                        key={metric.id}
                        type="button"
                        className="flex justify-between gap-3 text-left hover:text-primary"
                        onClick={() => onOpenMetric(metric)}
                      >
                        <span>{metric.name}</span>
                        <span className="shrink-0 text-muted">view →</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-body-sm text-muted">
                    No active law or Cabinet driver is pushing this category right now. Market and
                    world conditions still move these figures.
                  </p>
                )}
              </div>
            </DenseSection>
          </div>
          <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
            <DenseSection title="Data quality">
              <p className="mt-2 text-body-sm leading-relaxed text-muted">
                {sourced} metrics are recorded directly or calculated from game data.{" "}
                {category.provisional} use provisional estimates until direct measurements
                accumulate.
              </p>
            </DenseSection>
          </div>
        </div>
      </div>
    </section>
  );
}

export function MetricDetail({
  board,
  metric,
  displayName,
  onBack,
  onOpenMetric,
}: {
  board: ResetMetricBoardResponse;
  metric: ResetMetricRow;
  displayName: string;
  onBack: () => void;
  onOpenMetric: (metric: ResetMetricRow) => void;
}) {
  const preset = useWorldPreset();
  const requestKey = JSON.stringify([board.countryId, board.regionId, metric.id]);
  const [result, setResult] = useState<{
    key: string;
    detail: ResetMetricDetailResponse | null;
    error: string | null;
  } | null>(null);
  const detail = result && result.key === requestKey ? result.detail : null;
  const error = result && result.key === requestKey ? result.error : null;

  useEffect(() => {
    const controller = new AbortController();
    const query = board.regionId ? `?region=${encodeURIComponent(board.regionId)}` : "";
    void fetch(`/api/country/${board.countryId}/reset-metrics/${metric.id}${query}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Metric detail could not be loaded");
        return (await response.json()) as ResetMetricDetailResponse;
      })
      .then((loaded) => setResult({ key: requestKey, detail: loaded, error: null }))
      .catch((cause: unknown) => {
        if (cause instanceof DOMException && cause.name === "AbortError") return;
        setResult({
          key: requestKey,
          detail: null,
          error: cause instanceof Error ? cause.message : "Metric detail could not be loaded",
        });
      });
    return () => controller.abort();
  }, [board.countryId, board.regionId, metric.id, requestKey]);

  const related = board.metrics.filter(
    (candidate) =>
      candidate.id !== metric.id && metricDomainId(candidate) === metricDomainId(metric)
  );
  const regionalComparison =
    board.scope === "regional" && detail && metric.observation.value !== null
      ? regionalDifferenceLabel(
          metric,
          board.countryId,
          metric.observation.value - detail.nationalValue,
          preset
        )
      : null;
  const regionalRank =
    board.scope === "regional" && detail && metric.observation.value !== null
      ? regionalRankLabel(metric, detail.regions, board.regionId, metric.observation.value)
      : null;
  const impactSummary = metricWorldImpactSummary(metric.id);
  const policyDrivers = buildPolicyDrivers(metric);
  const isNationalRollup = metric.observation.source.includes("national rollup");
  const nationalAggregationText =
    metric.observation.status === "proxy" && metric.observation.source.includes("rollup")
      ? "Estimated from current regional figures."
      : metricAggregationLabel(metric.aggregation);

  return (
    <section className="mt-4 flex flex-col gap-4">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack}>
          ← Back to metrics
        </Button>
      </div>

      <header className="rounded-xl border border-card-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-3xl">
            <div className="text-body-sm font-medium text-muted">
              {displayName} · {readableCategory(metricDomainId(metric))}
            </div>
            <h2 className="mt-1 text-heading font-semibold text-foreground">{metric.name}</h2>
            <p className="mt-2 text-body leading-relaxed text-muted">
              {playerMetricDescription(metric)}
            </p>
            {impactSummary && (
              <p className="mt-2 text-body-sm text-foreground">
                <span className="font-semibold">What this affects:</span>{" "}
                <span className="text-muted">{impactSummary}</span>
              </p>
            )}
          </div>
          <div className="text-right">
            <div className="font-mono text-heading font-semibold tabular-nums text-foreground">
              {valueLabel(metric, board.countryId, preset)}
            </div>
            {regionalComparison && (
              <div className={`mt-1 text-body-sm tabular-nums ${regionalComparison.className}`}>
                {regionalComparison.text}
              </div>
            )}
            {regionalRank && (
              <div className="mt-1 font-mono text-body-sm tabular-nums text-muted">
                {regionalRank}
              </div>
            )}
            <div className="mt-1 text-body-sm text-muted">
              {interpretationLabel(metric.interpretation)}
            </div>
          </div>
        </div>
      </header>

      {error ? (
        <div className="rounded-xl border border-error/40 bg-error/10 p-4 text-error">{error}</div>
      ) : !detail ? (
        <div className="rounded-xl border border-card-border bg-card p-6 text-muted">
          Loading metric history...
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)]">
          <div className="flex flex-col gap-4">
            <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
              <DenseSection title="Historical series">
                {detail.openingNotice && (
                  <p className="mb-2 mt-1 text-body-sm text-muted">{detail.openingNotice}</p>
                )}
                {detail.historyNotice && (
                  <p className="mb-2 mt-1 text-body-sm text-muted">{detail.historyNotice}</p>
                )}
                <div className="mt-2">
                  <ResetMetricHistoryChart
                    countryId={board.countryId}
                    metric={metric}
                    history={detail.history}
                  />
                </div>
              </DenseSection>
            </div>

            {board.scope === "national" && (
              <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
                <DenseSection
                  title="Regional breakdown"
                  meta={detail.regions.length > 0 ? `${detail.regions.length} regions` : undefined}
                >
                  {detail.regions.length === 0 ? (
                    <p className="mt-2 text-body-sm text-muted">
                      Measured at the national level only.
                    </p>
                  ) : (
                    <KVList className="mt-1">
                      {detail.regions.map((region) => {
                        const row = {
                          ...metric,
                          observation: { ...metric.observation, value: region.value },
                        };
                        return (
                          <KVRow
                            key={region.regionId}
                            label={region.name}
                            value={valueLabel(row, board.countryId, preset)}
                          />
                        );
                      })}
                    </KVList>
                  )}
                </DenseSection>
              </div>
            )}
          </div>

          <aside className="flex flex-col gap-4">
            {policyDrivers && (
              <WhyThisMoved
                title="Why this moved"
                summary={policyDrivers.summary}
                totalDelta={policyDrivers.totalDelta}
                reasons={policyDrivers.reasons}
                format={(value) => `${value >= 0 ? "+" : ""}${value.toFixed(2)} pts`}
              />
            )}

            <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
              <DenseSection
                title="Condition score"
                help="0 to 100 score where higher is better. Domain scores average their scored metrics."
              >
                <KVList className="mt-1">
                  <KVRow
                    label="Score"
                    lead
                    value={
                      metric.conditionScore === null
                        ? "Not scored"
                        : `${metric.conditionScore.toFixed(1)} / 100`
                    }
                  />
                </KVList>
                {impactSummary && (
                  <p className="mt-2.5 border-t border-card-border/60 pt-2.5 text-body-sm leading-relaxed text-muted">
                    <span className="font-semibold text-foreground">What this affects: </span>
                    {impactSummary}
                  </p>
                )}
              </DenseSection>
            </div>

            <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
              <DenseSection title="How this measure works">
                <KVList className="mt-1">
                  <TextKVRow label="System" text={metricOwnerLabel(metric.owner)} />
                  <TextKVRow
                    label="Data basis"
                    text={metricDataBasis(metric.observation.status, isNationalRollup)}
                  />
                  <TextKVRow label="Updated" text={metricRefreshLabel(metric.refresh)} />
                  <TextKVRow
                    label="Latest update"
                    text={metricFreshnessLabel(
                      metric.observation.observedAtTurn ?? metric.observation.lastUpdatedTurn,
                      isNationalRollup,
                      metric.refresh
                    )}
                  />
                  <TextKVRow label="National figure" text={nationalAggregationText} />
                  <KVRow
                    label="Data quality"
                    mono={false}
                    value={metricQualityLabel(metric.observation.status)}
                  />
                </KVList>
                <p className="mt-3 border-t border-card-border/60 pt-2.5 text-body-sm leading-relaxed text-muted">
                  {metricQualityExplanation(metric.observation.status)}
                </p>
              </DenseSection>
            </div>

            <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
              <DenseSection title="Policy environment">
                <div className="mt-2 flex flex-col gap-2">
                  {metric.standingLaws.map((law) => (
                    <StandingLawDetail
                      key={law.familyId}
                      law={law}
                      interpretation={metric.interpretation}
                      asOfTurn={board.asOfTurn}
                    />
                  ))}
                  {metric.temporaryActionEffect && (
                    <EffectDetail
                      label="Temporary Cabinet effect"
                      points={metric.temporaryActionEffect.favorableNormalizedPoints}
                      sources={metric.temporaryActionEffect.contributingActions}
                    />
                  )}
                  {metric.legislativeEffect && (
                    <EffectDetail
                      label="Law change from opening"
                      points={metric.legislativeEffect.favorableNormalizedPoints}
                      sources={metric.legislativeEffect.contributingPrograms}
                    />
                  )}
                  {metric.standingLaws.length === 0 &&
                    !metric.temporaryActionEffect &&
                    !metric.legislativeEffect && (
                      <p className="text-body-sm text-muted">
                        No law or Cabinet action currently targets this measure.
                      </p>
                    )}
                </div>
              </DenseSection>
            </div>

            <div className="rounded-xl border border-card-border bg-card p-4 shadow-card">
              <DenseSection title="Related metrics">
                <div className="mt-2 flex flex-col gap-2">
                  {related.map((candidate) => (
                    <button
                      type="button"
                      key={candidate.id}
                      onClick={() => onOpenMetric(candidate)}
                      className="text-left text-body-sm text-foreground hover:text-primary"
                    >
                      {candidate.name} →
                    </button>
                  ))}
                </div>
              </DenseSection>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}
