"use client";

import { useState, type ReactNode } from "react";
import { GOUGE_JUMP } from "@/lib/market/brandLoyalty";
import { MAX_DIVIDEND_RATE } from "@/lib/constants/corporationsClient";
import {
  COST_PLUS_TARGET_STOPS,
  estimatePricing,
  estimateProduction,
  MARKET_TARGET_STOPS,
  OUTPUT_STOPS,
  PLANTS_RUNNING_STOPS,
  settingFor,
  TOLERANCE_STEPS,
  WAGE_STOPS,
  withSetting,
  type ControlPanelGood,
  type PricingMode,
  type PricingSetting,
  type ProductionSetting,
  type Scoped,
} from "@/lib/corporations/rules/controlPanel";
import { formatCount } from "@/lib/ui/numbers";
import { DenseSection, InlineStatus, Segmented, signTone, SmallButton } from "../../dense/DenseKit";
import { DecisionSlider, type DecisionMark } from "./DecisionSlider";

export interface ControlPanelSettings {
  pricing: Scoped<PricingSetting>;
  production: Scoped<ProductionSetting>;
  /** Pay against the industry baseline, in percent. */
  wage: number;
  /** Share of net income paid to owners, in percent. */
  dividend: number;
  /** Shares of revenue, in percent. */
  marketing: number;
  logistics: number;
  research: number;
}

export interface ControlPanelCompany {
  revenuePerTurn: number;
  incomePerTurn: number;
  wageBillPerTurn: number;
  /** Lowest pay a union agreement or law allows, in percent of baseline. */
  wageFloor: number | null;
  /** Lowest payout the legal structure or a parent allows, in percent. */
  dividendFloor: number | null;
}

interface CorporateControlPanelProps {
  goods: readonly ControlPanelGood[];
  company: ControlPanelCompany;
  saved: ControlPanelSettings;
  onApply: (next: ControlPanelSettings) => Promise<{ ok: boolean; error?: string }>;
  formatMoney: (amount: number) => string;
}

const DIVIDEND_STOPS = Array.from({ length: MAX_DIVIDEND_RATE + 1 }, (_, i) => i);
/** Budgets move half a point of revenue at a time. */
const BUDGET_STOPS = Array.from({ length: 41 }, (_, i) => i / 2);
const TOLERANCE_STOPS = TOLERANCE_STEPS.map((_, i) => i);

const signed = (n: number) => `${n > 0 ? "+" : ""}${n}%`;

function targetLabel(mode: PricingMode, target: number): string {
  if (mode === "costPlus") return target === 0 ? "At cost" : `${target}% over cost`;
  if (target === 0) return "Market price";
  return `${Math.abs(target)}% ${target > 0 ? "above" : "below"} market`;
}

function countChanges(saved: ControlPanelSettings, draft: ControlPanelSettings): number {
  let changes = 0;
  const scoped = <T extends object>(before: Scoped<T>, after: Scoped<T>) => {
    const fields = (from: T, to: T) =>
      (Object.keys(to) as (keyof T)[]).filter((key) => from[key] !== to[key]).length;
    changes += fields(before.company, after.company);
    for (const good of new Set([...Object.keys(before.byGood), ...Object.keys(after.byGood)])) {
      const moved = fields(settingFor(before, good), settingFor(after, good));
      // Leaving or joining the company setting is a change even when the values match.
      const switched = good in before.byGood !== good in after.byGood;
      changes += Math.max(moved, switched ? 1 : 0);
    }
  };
  scoped(saved.pricing, draft.pricing);
  scoped(saved.production, draft.production);
  for (const key of ["wage", "dividend", "marketing", "logistics", "research"] as const)
    if (saved[key] !== draft[key]) changes++;
  return changes;
}

function ControlBox({
  title,
  controls,
  children,
  result,
}: {
  title: string;
  controls?: ReactNode;
  children: ReactNode;
  result?: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col rounded-xl border border-card-border bg-card p-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-foreground">{title}</h3>
        {controls && <div className="flex flex-wrap items-center gap-2">{controls}</div>}
      </div>
      <div className="mt-3 flex-1 space-y-5">{children}</div>
      {result && (
        <div className="mt-4 border-t border-card-border pt-3 text-body-sm text-muted">
          {result}
        </div>
      )}
    </section>
  );
}

function GoodSelect({
  label,
  goods,
  value,
  ownSettings,
  onChange,
}: {
  label: string;
  goods: readonly ControlPanelGood[];
  value: string | null;
  ownSettings: Readonly<Record<string, unknown>>;
  onChange: (good: string | null) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value || null)}
      className="h-8 rounded-md border border-card-border bg-background px-2 text-body-sm font-medium text-foreground"
    >
      <option value="">Whole company</option>
      {goods.map((good) => (
        <option key={good.commodity} value={good.commodity}>
          {good.label}
          {ownSettings[good.commodity] ? " (own setting)" : ""}
        </option>
      ))}
    </select>
  );
}

/** Says whose setting the sliders show, and lets a good go back to the company's. */
function ScopeLine({
  good,
  goods,
  ownSettings,
  onFollowCompany,
}: {
  good: string | null;
  goods: readonly ControlPanelGood[];
  ownSettings: Readonly<Record<string, unknown>>;
  onFollowCompany: () => void;
}) {
  const own = goods.filter((g) => ownSettings[g.commodity]);
  if (good === null) {
    if (own.length === 0) return null;
    return (
      <p className="text-body-sm text-muted">
        {own.map((g) => g.label).join(", ")} {own.length === 1 ? "has its" : "have their"} own
        setting and {own.length === 1 ? "does" : "do"} not follow this one.
      </p>
    );
  }
  if (!ownSettings[good])
    return (
      <p className="text-body-sm text-muted">Follows the company. Move a slider to set its own.</p>
    );
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
      <span>Has its own setting.</span>
      <SmallButton onClick={onFollowCompany}>Follow the company</SmallButton>
    </div>
  );
}

function Change({ value, text }: { value: number; text: string }) {
  if (Math.abs(value) < 0.5) return null;
  return <span className={`ml-1 ${signTone(value)}`}>({text})</span>;
}

/**
 * The CEO's main decisions as sliders in one place. Pricing and production can be
 * set for the whole company or for one good; a good without its own setting
 * follows the company. Nothing is sent until Apply.
 */
export function CorporateControlPanel({
  goods,
  company,
  saved,
  onApply,
  formatMoney,
}: CorporateControlPanelProps) {
  const [draft, setDraft] = useState(saved);
  const [pricingGood, setPricingGood] = useState<string | null>(null);
  const [productionGood, setProductionGood] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const changes = countChanges(saved, draft);
  const edit = (patch: Partial<ControlPanelSettings>) => {
    setStatus(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const inScope = (good: string | null) =>
    good === null ? goods : goods.filter((g) => g.commodity === good);

  const pricing = settingFor(draft.pricing, pricingGood);
  const savedPricing = settingFor(saved.pricing, pricingGood);
  const setPricing = (patch: Partial<PricingSetting>) =>
    edit({ pricing: withSetting(draft.pricing, pricingGood, { ...pricing, ...patch }) });
  const pricedGoods = inScope(pricingGood);
  const pricingResult = estimatePricing(pricedGoods, saved.pricing, draft.pricing);
  const canCostPlus = goods.some((g) => g.unitCost != null);

  const production = settingFor(draft.production, productionGood);
  const savedProduction = settingFor(saved.production, productionGood);
  const setProduction = (patch: Partial<ProductionSetting>) =>
    edit({
      production: withSetting(draft.production, productionGood, { ...production, ...patch }),
    });
  const productionResult = estimateProduction(
    inScope(productionGood),
    saved.production,
    draft.production
  );

  // Break-even and loyalty differ by good, so the track only marks them for one good at a time.
  const targetMarks: DecisionMark[] = [];
  const pricedGood = pricingGood === null ? null : (pricedGoods[0] ?? null);
  if (pricedGood && pricing.mode === "market") {
    if (pricedGood.usualPricePct != null)
      targetMarks.push({
        at: pricedGood.usualPricePct + GOUGE_JUMP * 100,
        label: "Past this, loyalty drops",
      });
    if (pricedGood.unitCost != null && pricedGood.marketUnitPrice > 0)
      targetMarks.push({
        at: (pricedGood.unitCost / pricedGood.marketUnitPrice - 1) * 100,
        label: "Below this, each sale loses money",
      });
  }

  const tolerance = TOLERANCE_STEPS.findIndex((step) => step.id === pricing.tolerance);
  const savedTolerance = TOLERANCE_STEPS.findIndex((step) => step.id === savedPricing.tolerance);
  const costPlus = pricing.mode === "costPlus";

  const wageBill = company.wageBillPerTurn * (draft.wage / saved.wage);
  const payoutRate = Math.max(draft.dividend, company.dividendFloor ?? 0);
  const payout = (Math.max(0, company.incomePerTurn) * payoutRate) / 100;
  const budgetMoney = (share: number) => formatMoney((company.revenuePerTurn * share) / 100);
  const budgets = draft.marketing + draft.logistics + draft.research;

  const apply = async () => {
    setSaving(true);
    setStatus(null);
    const result = await onApply(draft).catch(() => ({ ok: false, error: "Network error" }));
    setSaving(false);
    setStatus(
      result.ok
        ? { tone: "success", text: "Saved. It takes effect next turn." }
        : { tone: "error", text: result.error ?? "Could not save" }
    );
  };

  return (
    <DenseSection
      id="ceo-controls"
      title="Controls"
      help="The main decisions that run the company. Move the sliders, check the estimate under each group, then apply."
    >
      <div className="grid gap-4 pt-2 lg:grid-cols-2">
        <ControlBox
          title="Pricing"
          controls={
            <>
              <GoodSelect
                label="Good to price"
                goods={goods}
                value={pricingGood}
                ownSettings={draft.pricing.byGood}
                onChange={setPricingGood}
              />
              {canCostPlus && (
                <Segmented
                  ariaLabel="Pricing mode"
                  value={pricing.mode}
                  options={[
                    { value: "market", label: "Market" },
                    { value: "costPlus", label: "Cost-plus" },
                  ]}
                  onChange={(mode) =>
                    mode !== pricing.mode &&
                    setPricing({ mode, target: mode === "costPlus" ? 10 : 0 })
                  }
                />
              )}
            </>
          }
          result={
            pricingResult && (
              <div className="flex flex-wrap gap-x-6 gap-y-1">
                <span>
                  Sells{" "}
                  <strong className="tabular-nums text-foreground">
                    {Math.round(pricingResult.soldPct)}%
                  </strong>
                  <Change
                    value={pricingResult.soldPctChange}
                    text={`${pricingResult.soldPctChange > 0 ? "+" : ""}${Math.round(pricingResult.soldPctChange)} points`}
                  />
                </span>
                <span>
                  Profit{" "}
                  <strong className="tabular-nums text-foreground">
                    {formatMoney(pricingResult.profit)}
                  </strong>{" "}
                  a turn
                  <Change
                    value={pricingResult.profitChange}
                    text={`${pricingResult.profitChange > 0 ? "+" : "-"}${formatMoney(Math.abs(pricingResult.profitChange))}`}
                  />
                </span>
                <span>Estimate, if rivals hold their prices.</span>
              </div>
            )
          }
        >
          <ScopeLine
            good={pricingGood}
            goods={goods}
            ownSettings={draft.pricing.byGood}
            onFollowCompany={() => edit({ pricing: withSetting(draft.pricing, pricingGood, null) })}
          />
          <DecisionSlider
            name="Target"
            left="Profit"
            right="Market share"
            stops={costPlus ? COST_PLUS_TARGET_STOPS : MARKET_TARGET_STOPS}
            value={pricing.target}
            saved={savedPricing.mode === pricing.mode ? savedPricing.target : pricing.target}
            neutral={costPlus ? undefined : 0}
            format={(value) => targetLabel(pricing.mode, value)}
            marks={targetMarks}
            onChange={(target) => setPricing({ target })}
          />
          <DecisionSlider
            name="Tolerance"
            left="Hold firm on price"
            right="Sell goods"
            stops={TOLERANCE_STOPS}
            stepped
            value={tolerance}
            saved={savedTolerance}
            disabled={costPlus}
            format={(value) => TOLERANCE_STEPS[value]?.label ?? ""}
            note={
              costPlus
                ? "Cost-plus never cuts the price for unsold stock."
                : TOLERANCE_STEPS[tolerance]?.detail
            }
            onChange={(value) => setPricing({ tolerance: TOLERANCE_STEPS[value].id })}
          />
        </ControlBox>

        <ControlBox
          title="Production"
          controls={
            <GoodSelect
              label="Good to produce"
              goods={goods}
              value={productionGood}
              ownSettings={draft.production.byGood}
              onChange={setProductionGood}
            />
          }
          result={
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                Makes{" "}
                <strong className="tabular-nums text-foreground">
                  {formatCount(Math.round(productionResult.units))}
                </strong>{" "}
                units a turn
                <Change
                  value={productionResult.unitsChange}
                  text={`${productionResult.unitsChange > 0 ? "+" : ""}${formatCount(Math.round(productionResult.unitsChange))}`}
                />
              </span>
              {Math.abs(productionResult.inputsPerUnitPct) >= 0.5 && (
                <span>Inputs per unit {signed(Math.round(productionResult.inputsPerUnitPct))}</span>
              )}
              {productionResult.turnsToReach > 0 && (
                <span>
                  Takes {productionResult.turnsToReach}{" "}
                  {productionResult.turnsToReach === 1 ? "turn" : "turns"}
                </span>
              )}
            </div>
          }
        >
          <ScopeLine
            good={productionGood}
            goods={goods}
            ownSettings={draft.production.byGood}
            onFollowCompany={() =>
              edit({ production: withSetting(draft.production, productionGood, null) })
            }
          />
          <DecisionSlider
            name="Output"
            left="Save inputs"
            right="Make more"
            stops={OUTPUT_STOPS}
            value={production.output}
            saved={savedProduction.output}
            neutral={0}
            format={(value) => (value === 0 ? "Normal" : signed(value))}
            onChange={(output) => setProduction({ output })}
          />
          <DecisionSlider
            name="Plants running"
            left="Pause"
            right="Run everything"
            stops={PLANTS_RUNNING_STOPS}
            stepped
            value={production.plantsRunning}
            saved={savedProduction.plantsRunning}
            format={(value) => (value === 0 ? "All paused" : value === 100 ? "All" : `${value}%`)}
            note="Paused plants still cost a little upkeep."
            onChange={(plantsRunning) => setProduction({ plantsRunning })}
          />
        </ControlBox>

        <ControlBox
          title="Pay and dividends"
          result={
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>
                Wages{" "}
                <strong className="tabular-nums text-foreground">{formatMoney(wageBill)}</strong> a
                turn
              </span>
              <span>
                Dividends{" "}
                <strong className="tabular-nums text-foreground">{formatMoney(payout)}</strong> a
                turn
              </span>
            </div>
          }
        >
          <DecisionSlider
            name="Wages"
            left="Save on pay"
            right="Attract workers"
            stops={WAGE_STOPS}
            value={draft.wage}
            saved={saved.wage}
            neutral={100}
            format={(value) =>
              value === 100
                ? "Industry pay"
                : `${Math.abs(value - 100)}% ${value > 100 ? "above" : "below"} industry`
            }
            marks={
              company.wageFloor != null
                ? [{ at: company.wageFloor, label: "Lowest pay allowed" }]
                : []
            }
            onChange={(wage) => edit({ wage })}
          />
          <DecisionSlider
            name="Dividend"
            left="Keep cash"
            right="Pay owners"
            stops={DIVIDEND_STOPS}
            value={draft.dividend}
            saved={saved.dividend}
            format={(value) => `${value}% of income`}
            marks={
              company.dividendFloor != null
                ? [{ at: company.dividendFloor, label: "Legal minimum" }]
                : []
            }
            onChange={(dividend) => edit({ dividend })}
          />
        </ControlBox>

        <ControlBox
          title="Growth spending"
          result={
            <span>
              Total <strong className="tabular-nums text-foreground">{budgetMoney(budgets)}</strong>{" "}
              a turn, {budgets}% of revenue
            </span>
          }
        >
          {(
            [
              ["marketing", "Marketing", "Save", "Build the brand"],
              ["logistics", "Logistics", "Save", "Cheaper shipping"],
              ["research", "Research", "Save", "New products"],
            ] as const
          ).map(([key, name, left, right]) => (
            <DecisionSlider
              key={key}
              name={name}
              left={left}
              right={right}
              stops={BUDGET_STOPS}
              value={draft[key]}
              saved={saved[key]}
              format={(value) =>
                value === 0 ? "Nothing" : `${value}% of revenue, ${budgetMoney(value)}`
              }
              onChange={(value) => edit({ [key]: value })}
            />
          ))}
        </ControlBox>
      </div>

      {(changes > 0 || status) && (
        <div className="sticky bottom-2 z-10 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/50 bg-card px-4 py-3 shadow-lg">
          {changes > 0 ? (
            <span className="text-body font-medium text-foreground">
              {changes} {changes === 1 ? "change" : "changes"} not applied
            </span>
          ) : (
            <span />
          )}
          <InlineStatus message={status?.text} tone={status?.tone ?? "muted"} />
          {changes > 0 && (
            <div className="flex gap-2">
              <SmallButton disabled={saving} onClick={() => setDraft(saved)}>
                Undo
              </SmallButton>
              <SmallButton tone="primary" disabled={saving} onClick={() => void apply()}>
                {saving ? "Applying" : "Apply next turn"}
              </SmallButton>
            </div>
          )}
        </div>
      )}
    </DenseSection>
  );
}
