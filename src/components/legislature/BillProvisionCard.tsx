import { PositionBadges } from "@/components/PositionBadges";
import { PolicyEffectIndicators } from "@/components/legislation/PolicyEffectIndicators";
import { CurrentToProposed } from "@/components/legislature/dispatch/primitives";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatLocalAmount } from "@/lib/utils/formattersCore";
import { POLICY_PRESSURE_SCORE_POINTS } from "@/lib/resetMetrics/rules/policyDrift";
import { ladderBounds } from "@/lib/legislature/policyLadder";
import { formatConditionPointsDelta } from "@/components/legislation/guidedLegislationFormat";
import { NationalizationProvisionDetailCard } from "@/app/congress/bills/[id]/components/NationalizationProvisionDetailCard";
import type { BillProvisionView } from "@/lib/legislature/dto/provisionView";

/**
 * Shared provision box for both the national and state/regional bill-detail
 * pages. Renders the Current → Proposed comparison (with larp descriptions),
 * position badges, projected-effect chips, and archetype-approval rows.
 * Both pages map their DTO into a {@link BillProvisionView} and render this,
 * so the two surfaces cannot drift.
 */
export function BillProvisionCard({
  view,
  billCountry,
  index,
}: {
  view: BillProvisionView;
  billCountry?: string;
  index: number;
}) {
  return (
    <div className="space-y-3 rounded-lg border border-card-border bg-background/40 p-3">
      <div className="flex items-start justify-between gap-3">
        <span className="text-body font-semibold">
          <span className="text-muted">Provision {index + 1}: </span>
          {view.legislationTypeName}
        </span>
        <PositionBadges economic={view.economic} social={view.social} countryId={billCountry} />
      </div>
      <CurrentToProposed
        current={view.current ? view.current.title : null}
        currentDescription={view.current?.description}
        proposed={view.proposed.title}
        proposedDescription={view.proposed.description}
        direction={view.effectDirection ?? 0}
      />
      {view.fiscal && <ProvisionFiscalRow fiscal={view.fiscal} />}
      {!view.fiscal && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
          <span className="text-body-sm font-medium text-muted">Budget effect</span>
          <span className="text-muted">Budget effect information unavailable</span>
        </div>
      )}
      {view.metricEffects && view.metricEffects.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span
            className="text-body-sm font-medium text-muted"
            title="Modeled effect compared with the current law at full implementation."
          >
            Metric effect
          </span>
          <div className="flex flex-wrap gap-1.5">
            {view.metricEffects.map((effect) => {
              const favorable = effect.favorableNormalizedDelta > 0;
              const unfavorable = effect.favorableNormalizedDelta < 0;
              const pts = formatConditionPointsDelta(
                effect.favorableNormalizedDelta * POLICY_PRESSURE_SCORE_POINTS
              );
              return (
                <span
                  key={effect.metric}
                  className="inline-flex items-center gap-1 rounded-md border border-card-border px-2 py-0.5 text-body-sm text-foreground/80"
                  title={`${effect.metric}: ${favorable ? "favorable" : unfavorable ? "unfavorable" : "no"} modeled change from current law at full implementation`}
                >
                  <span
                    className={
                      favorable ? "text-success" : unfavorable ? "text-error" : "text-muted"
                    }
                    aria-hidden="true"
                  >
                    {favorable ? "+" : unfavorable ? "−" : "="}
                  </span>
                  {effect.metric}
                  <span
                    className={
                      favorable ? "text-success" : unfavorable ? "text-error" : "text-muted"
                    }
                  >
                    {favorable ? "Favorable" : unfavorable ? "Unfavorable" : "No change"}
                  </span>
                  {pts && <span className="tabular-nums text-muted">({pts})</span>}
                </span>
              );
            })}
          </div>
          <p className="text-body-sm text-muted">
            Full-implementation estimate (closes 4% of the gap per turn; diminishing returns apply
            on crowded measures).
          </p>
        </div>
      )}
      {view.leverNote && (
        <div className="rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm text-muted">
          <span className="font-medium text-foreground/80">Direct effect: </span>
          {view.leverNote}
        </div>
      )}
      {/* A provision with no modelled metric effect shows nothing here rather
          than repeating a placeholder under every provision. Restating current
          law is still worth saying. */}
      {(!view.effects || view.effects.length === 0) &&
        (!view.metricEffects || view.metricEffects.length === 0) &&
        view.currentPolicyIndex !== undefined &&
        view.currentPolicyIndex === view.proposedPolicyIndex && (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
            <span className="text-body-sm font-medium text-muted">Metric effect</span>
            <span className="text-muted">No modeled change from current law</span>
          </div>
        )}
      {view.effects && view.effects.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <span
            className="text-body-sm font-medium text-muted"
            title="Change relative to the current law. An arrow shows how each metric moves if this provision passes; green = beneficial, red = harmful."
          >
            Metric effect vs current law
          </span>
          <div className="flex flex-wrap gap-1.5">
            {view.effects.map((effect, j) => {
              const c = effect.isGood ? "var(--success)" : "var(--error)";
              return (
                <span
                  key={j}
                  className="inline-flex items-center gap-1 rounded-md border border-card-border px-2 py-0.5 text-body-sm text-foreground/80"
                  title={`${effect.metric} ${
                    effect.direction === "up" ? "rises" : "falls"
                  } vs the current law: ${effect.isGood ? "beneficial" : "harmful"}`}
                >
                  <span style={{ color: c }} aria-hidden="true">
                    {effect.direction === "up" ? "▲" : "▼"}
                  </span>
                  {effect.metric}
                </span>
              );
            })}
          </div>
        </div>
      )}
      {(!view.effects || view.effects.length === 0) &&
        view.currentPolicyIndex !== undefined &&
        view.currentPolicyIndex === view.proposedPolicyIndex && (
          <p className="text-body-sm text-muted">
            No change from current law
            {view.current?.title ? `: already ${view.current.title}` : ""}.
          </p>
        )}
      {view.nationalizationDetail && (
        <NationalizationProvisionDetailCard detail={view.nationalizationDetail} />
      )}
      {(view.policyDomain ||
        (view.bucketApprovals && Object.keys(view.bucketApprovals).length > 0)) && (
        <PolicyEffectIndicators
          effectDirection={view.effectDirection ?? 0}
          bucketApprovals={view.bucketApprovals}
          policyDomain={view.policyDomain}
          currentPolicyIndex={
            view.currentPolicyIndex ??
            (view.policyOptionScores?.length
              ? ladderBounds(view.policyOptionScores.length).centerIndex
              : undefined)
          }
          proposedPolicyIndex={view.proposedPolicyIndex}
          policyOptionScores={view.policyOptionScores}
          billCountry={billCountry}
        />
      )}
    </div>
  );
}

/**
 * Political-legislation v2 (spec §8): the proposal's annual fiscal profile
 * beside the current law's, net delta highlighted — voters see what the
 * CHANGE costs, not just what the program costs. Tax sliders show the rate
 * move and its revenue delta.
 */
function ProvisionFiscalRow({ fiscal }: { fiscal: NonNullable<BillProvisionView["fiscal"]> }) {
  const currency = fiscal.currencyCode as CurrencyCode;
  const money = (amount: number) => formatLocalAmount(amount, currency);

  if (fiscal.proposedRate !== undefined && fiscal.currentRate !== undefined) {
    const delta = fiscal.revenueDelta;
    return (
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
        <span className="text-body-sm font-medium text-muted">Budget effect</span>
        <span className="tabular-nums">
          Rate {fiscal.currentRate}% → {fiscal.proposedRate}%
        </span>
        {delta === undefined || !Number.isFinite(delta) ? (
          <span className="text-muted">Revenue change information unavailable</span>
        ) : (
          <span
            className={`font-medium tabular-nums ${delta > 0 ? "text-success" : delta < 0 ? "text-error" : "text-muted"}`}
          >
            {delta > 0 ? "+" : delta < 0 ? "−" : ""}
            {money(Math.abs(delta))}/yr revenue
          </span>
        )}
      </div>
    );
  }

  if (fiscal.temporaryTotalCost !== undefined && fiscal.temporaryTotalCost > 0) {
    const turns = fiscal.temporaryDurationTurns ?? 1;
    const turnWord = turns === 1 ? "turn" : "turns";
    return (
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
        <span className="text-body-sm font-medium text-muted">Budget effect</span>
        <span className="font-medium tabular-nums text-error">
          One-time total {money(fiscal.temporaryTotalCost)}
          {fiscal.temporaryGdpPercent !== undefined
            ? ` (${fiscal.temporaryGdpPercent}% of GDP)`
            : ""}
        </span>
        {fiscal.temporaryPerTurnCost !== undefined && fiscal.temporaryPerTurnCost > 0 && (
          <span className="tabular-nums text-muted">
            {money(fiscal.temporaryPerTurnCost)}/turn over {turns} {turnWord}
          </span>
        )}
        <span className="text-muted">Treasury cash first; bonds cover shortfall</span>
      </div>
    );
  }

  const proposed = fiscal.proposed;
  if (!proposed) {
    return (
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
        <span className="text-body-sm font-medium text-muted">Budget effect</span>
        <span className="text-muted">Budget effect information unavailable</span>
      </div>
    );
  }
  const netDelta = fiscal.netDelta ?? proposed.net - (fiscal.current?.net ?? 0);
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-md bg-background/60 px-2.5 py-1.5 text-body-sm">
      <span className="text-body-sm font-medium text-muted">Budget effect</span>
      <span className="tabular-nums text-muted">
        Cost {fiscal.current ? `${money(fiscal.current.cost)}/yr → ` : ""}
        {money(proposed.cost)}/yr
        {proposed.revenue > 0 ? ` · ${money(proposed.revenue)}/yr revenue` : ""}
      </span>
      <span
        className={`font-medium tabular-nums ${netDelta > 0 ? "text-success" : netDelta < 0 ? "text-error" : "text-muted"}`}
      >
        Net change {netDelta > 0 ? "+" : netDelta < 0 ? "−" : ""}
        {money(Math.abs(netDelta))}/yr to the treasury
      </span>
      {fiscal.transitionCost !== undefined && fiscal.transitionCost > 0 && (
        <span className="tabular-nums text-muted">
          One-time transition cost {money(fiscal.transitionCost)}
        </span>
      )}
    </div>
  );
}
