"use client";

import { useState, type ReactNode } from "react";
import { MAX_DIVIDEND_RATE } from "@/lib/constants/corporationsClient";
import { EXPANSION_MAX_SHARE_PCT, turnsToAfford } from "@/lib/corporations/rules/expansion";
import type { ExpansionFocus, ExpansionHold } from "@/lib/corporations/rules/expansion";
import {
  estimatePricing,
  estimateProduction,
  OUTPUT_STOPS,
  PLANTS_RUNNING_STOPS,
  settingFor,
  WAGE_STOPS,
  withSetting,
  type ControlPanelGood,
  type PricingSetting,
  type ProductionSetting,
  type Scoped,
} from "@/lib/corporations/rules/controlPanel";
import { formatCount } from "@/lib/ui/numbers";
import { getInputMultiplier, getOutputMultiplier } from "@/lib/utils/productionPolicy";
import { DenseSection, InlineStatus, Segmented, signTone, SmallButton } from "../../dense/DenseKit";
import { DecisionSlider } from "./DecisionSlider";
import { PricingSliders } from "./PricingSliders";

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
  /** Share of revenue set aside for new plants, in percent. */
  expansion: number;
  expansionFocus: ExpansionFocus;
}

/** What the standing expansion order has done so far. */
export interface ExpansionStatus {
  saved: number;
  hold: ExpansionHold | null;
  next: { site: string; cost: number } | null;
  lastOrders: readonly { site: string; plants: number; cost: number; turn: number }[];
}

export interface ControlPanelCompany {
  revenuePerTurn: number;
  incomePerTurn: number;
  wageBillPerTurn: number;
  /** Lowest pay each union agreement allows, in percent of industry pay, one per covered site. */
  wageFloors: readonly number[];
  /** Lowest payout the legal structure or a parent allows, in percent. */
  dividendFloor: number | null;
  expansion: ExpansionStatus;
  /** Sites set apart from what the panel shows, by group. */
  exceptions: { pricing: number; production: number; wage: number };
  /** Hours until the dividend may change again, 0 when it may change now. */
  dividendWaitHours: number;
  /** What autopilot does when it is on. It resets budgets and dividends, and nudges prices, output and pay. */
  autopilot: { pricing: boolean; budgets: boolean; dividends: boolean } | null;
}

interface CorporateControlPanelProps {
  /** Empty hides everything that is set at the sites themselves. */
  goods: readonly ControlPanelGood[];
  company: ControlPanelCompany;
  saved: ControlPanelSettings;
  onApply: (next: ControlPanelSettings) => Promise<{ ok: boolean; error?: string }>;
  formatMoney: (amount: number) => string;
  /** What a budget does to the strength it pays for, in words. */
  budgetEffect?: (budget: BudgetKey, sharePct: number) => string | undefined;
}

export type BudgetKey = "marketing" | "logistics" | "research";

const DIVIDEND_STOPS = Array.from({ length: MAX_DIVIDEND_RATE + 1 }, (_, i) => i);
/** Budgets move half a point of revenue at a time, then wider: a young company may spend most of its sales. */
const BUDGET_STOPS = [...Array.from({ length: 41 }, (_, i) => i / 2), 25, 30, 40, 50, 75, 100];
/** Small steps first: most companies set aside a few percent. */
const EXPANSION_STOPS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50].filter(
  (stop) => stop <= EXPANSION_MAX_SHARE_PCT
);

const signed = (n: number) => `${n > 0 ? "+" : ""}${n}%`;

const share = (value: number) => `${Math.round(value * 10) / 10}%`;
const change = (multiplier: number) => `${Math.round(Math.abs(multiplier - 1) * 100)}%`;

const SINGLE_SETTINGS = [
  "wage",
  "dividend",
  "marketing",
  "logistics",
  "research",
  "expansion",
  "expansionFocus",
] as const;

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
  for (const key of SINGLE_SETTINGS) if (saved[key] !== draft[key]) changes++;
  return changes;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Fresh figures arrived: untouched settings follow them, and anything being edited stays as it is. */
function followSaved(
  before: ControlPanelSettings,
  after: ControlPanelSettings,
  draft: ControlPanelSettings
): ControlPanelSettings {
  const pick = <K extends keyof ControlPanelSettings>(key: K) =>
    sameValue(draft[key], before[key]) ? after[key] : draft[key];
  return {
    pricing: pick("pricing"),
    production: pick("production"),
    wage: pick("wage"),
    dividend: pick("dividend"),
    marketing: pick("marketing"),
    logistics: pick("logistics"),
    research: pick("research"),
    expansion: pick("expansion"),
    expansionFocus: pick("expansionFocus"),
  };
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
  exceptions,
  onFollowCompany,
}: {
  good: string | null;
  goods: readonly ControlPanelGood[];
  ownSettings: Readonly<Record<string, unknown>>;
  exceptions: number;
  onFollowCompany: () => void;
}) {
  const own = goods.filter((g) => ownSettings[g.commodity]);
  if (good === null) {
    if (own.length === 0 && exceptions === 0) return null;
    return (
      <p className="text-body-sm text-muted">
        {own.length > 0 &&
          `${own.map((g) => g.label).join(", ")} ${own.length === 1 ? "has its" : "have their"} own setting and ${own.length === 1 ? "does" : "do"} not follow this one. `}
        {exceptions > 0 &&
          `${exceptions} ${exceptions === 1 ? "site is" : "sites are"} set differently. Moving a slider sets ${exceptions === 1 ? "it" : "them"} too.`}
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
  budgetEffect,
}: CorporateControlPanelProps) {
  const [draft, setDraft] = useState(saved);
  const [seen, setSeen] = useState(saved);
  const [applied, setApplied] = useState(false);
  const [pricingGood, setPricingGood] = useState<string | null>(null);
  const [productionGood, setProductionGood] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  if (applied || !sameValue(seen, saved)) {
    setSeen(saved);
    setDraft(applied ? saved : followSaved(seen, saved, draft));
    setApplied(false);
  }

  const hasSites = goods.length > 0;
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
  const pricedGood = pricingGood === null ? null : (pricedGoods[0] ?? null);
  const inputCost = pricedGoods.reduce((sum, g) => sum + g.inputCost, 0);
  const outputValue = pricedGoods.reduce((sum, g) => sum + g.outputValue, 0);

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

  // Running a supplier less is paid for somewhere else in the company, so say so first.
  const makesLess = inScope(productionGood).filter((g) => {
    const from = settingFor(saved.production, g.commodity);
    const to = settingFor(draft.production, g.commodity);
    return (
      g.ownSupplyValue > 0 && (to.output < from.output || to.plantsRunning < from.plantsRunning)
    );
  });
  const ownSupply = makesLess.reduce((sum, g) => sum + g.ownSupplyValue, 0);

  const wageBill = saved.wage > 0 ? (company.wageBillPerTurn * draft.wage) / saved.wage : 0;
  const payoutRate = Math.max(draft.dividend, company.dividendFloor ?? 0);
  const payout = (Math.max(0, company.incomePerTurn) * payoutRate) / 100;
  const budgetMoney = (share: number) => formatMoney((company.revenuePerTurn * share) / 100);
  const budgets = draft.marketing + draft.logistics + draft.research + draft.expansion;
  const protectedSites = company.wageFloors.filter((floor) => floor > draft.wage).length;

  const { next, hold } = company.expansion;
  const waitTurns = next
    ? turnsToAfford(next.cost - company.expansion.saved, company.revenuePerTurn, draft.expansion)
    : null;
  let expansionNote: string | undefined;
  if (draft.expansion > 0 && saved.expansion > 0) {
    if (hold === "saving" && next)
      expansionNote = `Saved ${formatMoney(company.expansion.saved)} of ${formatMoney(next.cost)} for a plant at ${next.site}${
        waitTurns ? `, about ${waitTurns} ${waitTurns === 1 ? "turn" : "turns"} to go` : ""
      }.`;
    else if (hold === "cash")
      expansionNote = "Waiting for cash. One turn of sales always stays in the company.";
    else if (hold === "no_room")
      expansionNote = "No site has room for another whole plant right now, so nothing was ordered.";
  }

  const apply = async () => {
    setSaving(true);
    setStatus(null);
    const result = await onApply(draft).catch(() => ({ ok: false, error: "Network error" }));
    setSaving(false);
    if (result.ok) setApplied(true);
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
        {hasSites && (
          <>
            <ControlBox
              title="Pricing"
              controls={
                <GoodSelect
                  label="Good to price"
                  goods={goods}
                  value={pricingGood}
                  ownSettings={draft.pricing.byGood}
                  onChange={setPricingGood}
                />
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
                exceptions={company.exceptions.pricing}
                onFollowCompany={() =>
                  edit({ pricing: withSetting(draft.pricing, pricingGood, null) })
                }
              />
              {company.autopilot?.pricing && (
                <p className="text-body-sm text-muted">Autopilot is on and may move these again.</p>
              )}
              <PricingSliders
                value={pricing}
                saved={savedPricing}
                onChange={setPricing}
                good={pricedGood}
                inputShare={inputCost > 0 && outputValue > 0 ? inputCost / outputValue : null}
                showInputs={pricedGood === null || pricedGood.main}
              />
            </ControlBox>

            <ControlBox
              title="Production"
              controls={
                <GoodSelect
                  label="Good to produce"
                  goods={goods.filter((g) => g.main)}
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
                    <span>
                      Inputs per unit {signed(Math.round(productionResult.inputsPerUnitPct))}
                    </span>
                  )}
                  {ownSupply > 0 && (
                    <span className="basis-full text-foreground">
                      Your own sites took {formatMoney(ownSupply)} a turn of{" "}
                      {makesLess.map((g) => g.label).join(", ")}. Making less means they buy more
                      from other companies.
                    </span>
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
                exceptions={company.exceptions.production}
                onFollowCompany={() =>
                  edit({ production: withSetting(draft.production, productionGood, null) })
                }
              />
              {company.autopilot && (
                <p className="text-body-sm text-muted">Autopilot is on and may move these again.</p>
              )}
              <DecisionSlider
                name="Output"
                left={{
                  label: "Save inputs",
                  means: `${change(getOutputMultiplier(-25))} less output, ${change(getInputMultiplier(-25))} fewer inputs.`,
                }}
                right={{
                  label: "Make more",
                  means: `${change(getOutputMultiplier(25))} more output, ${change(getInputMultiplier(25))} more inputs.`,
                }}
                stops={OUTPUT_STOPS}
                value={production.output}
                saved={savedProduction.output}
                neutral={0}
                format={(value) => (value === 0 ? "Normal" : signed(value))}
                onChange={(output) => setProduction({ output })}
              />
              <DecisionSlider
                name="Plants running"
                left={{
                  label: "Pause",
                  means: "Every plant stops. You still pay a little upkeep.",
                }}
                right={{ label: "Run everything", means: "Every plant works, every turn." }}
                stops={PLANTS_RUNNING_STOPS}
                stepped
                value={production.plantsRunning}
                saved={savedProduction.plantsRunning}
                format={(value) =>
                  value === 0 ? "All paused" : value === 100 ? "All" : `${value}%`
                }
                onChange={(plantsRunning) => setProduction({ plantsRunning })}
              />
            </ControlBox>
          </>
        )}

        <ControlBox
          title={hasSites ? "Pay and dividends" : "Dividends"}
          result={
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {hasSites && (
                <span>
                  Wages{" "}
                  <strong className="tabular-nums text-foreground">{formatMoney(wageBill)}</strong>{" "}
                  a turn
                </span>
              )}
              <span>
                Dividends{" "}
                <strong className="tabular-nums text-foreground">{formatMoney(payout)}</strong> a
                turn
              </span>
            </div>
          }
        >
          {hasSites && (
            <DecisionSlider
              name="Wages"
              left={{
                label: "Save on pay",
                means: `${100 - WAGE_STOPS[0]}% below industry pay. Harder to fill jobs.`,
              }}
              right={{
                label: "Attract workers",
                means: `${WAGE_STOPS[WAGE_STOPS.length - 1] / 100} times industry pay.`,
              }}
              stops={WAGE_STOPS}
              value={draft.wage}
              saved={saved.wage}
              neutral={100}
              format={(value) =>
                value === 100
                  ? "Industry pay"
                  : `${Math.abs(value - 100)}% ${value > 100 ? "above" : "below"} industry`
              }
              note={
                [
                  protectedSites > 0 &&
                    `${protectedSites} ${protectedSites === 1 ? "site keeps its" : "sites keep their"} higher union pay.`,
                  company.exceptions.wage > 0 &&
                    `${company.exceptions.wage} ${company.exceptions.wage === 1 ? "site pays" : "sites pay"} differently. Moving this sets ${company.exceptions.wage === 1 ? "it" : "them"} too.`,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              onChange={(wage) => edit({ wage })}
            />
          )}
          <DecisionSlider
            name="Dividend"
            left={{ label: "Keep cash", means: "Owners get nothing." }}
            right={{
              label: "Pay owners",
              means: `${MAX_DIVIDEND_RATE}% of income goes to owners.`,
            }}
            stops={DIVIDEND_STOPS}
            value={draft.dividend}
            saved={saved.dividend}
            format={(value) => `${value}% of income`}
            marks={
              company.dividendFloor != null
                ? [{ at: company.dividendFloor, label: "Legal minimum" }]
                : []
            }
            note={
              company.autopilot?.dividends
                ? "Autopilot sets this."
                : company.dividendWaitHours > 0
                  ? `Changed recently. It can change again in ${company.dividendWaitHours} ${company.dividendWaitHours === 1 ? "hour" : "hours"}.`
                  : undefined
            }
            disabled={company.autopilot?.dividends || company.dividendWaitHours > 0}
            onChange={(dividend) => edit({ dividend })}
          />
        </ControlBox>

        <ControlBox
          title="Growth spending"
          result={
            <span>
              Total <strong className="tabular-nums text-foreground">{budgetMoney(budgets)}</strong>{" "}
              a turn, {share(budgets)} of revenue
            </span>
          }
        >
          {company.autopilot?.budgets && (
            <p className="text-body-sm text-muted">
              Autopilot sets marketing, logistics and research every turn. Turn it off in Policies
              to set them yourself.
            </p>
          )}
          {(
            [
              ["marketing", "Marketing", "Build the brand"],
              ["logistics", "Logistics", "Cheaper shipping"],
              ["research", "Research", "New products"],
            ] as const
          ).map(([key, name, right]) => (
            <DecisionSlider
              key={key}
              name={name}
              left={{ label: "Save", means: "Spend nothing. Strength fades." }}
              right={{
                label: right,
                means: `Spend ${BUDGET_STOPS[BUDGET_STOPS.length - 1]}% of revenue.`,
              }}
              stops={BUDGET_STOPS}
              value={draft[key]}
              saved={saved[key]}
              format={(value) =>
                value === 0 ? "Nothing" : `${share(value)} of revenue, ${budgetMoney(value)}`
              }
              note={budgetEffect?.(key, draft[key])}
              disabled={company.autopilot?.budgets}
              onChange={(value) => edit({ [key]: value })}
            />
          ))}
          {hasSites && (
            <DecisionSlider
              name="Automatic expansion"
              left={{ label: "Build nothing", means: "You order every new plant yourself." }}
              right={{
                label: "Expand fast",
                means: `${EXPANSION_MAX_SHARE_PCT}% of revenue goes into new plants.`,
              }}
              stops={EXPANSION_STOPS}
              value={draft.expansion}
              saved={saved.expansion}
              format={(value) =>
                value === 0 ? "Off" : `${share(value)} of revenue, ${budgetMoney(value)}`
              }
              note={expansionNote}
              onChange={(expansion) => edit({ expansion })}
            />
          )}
          {hasSites && draft.expansion > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-body-sm text-foreground">Build first where you find</span>
                <Segmented
                  ariaLabel="What to expand first"
                  value={draft.expansionFocus}
                  options={[
                    { value: "profit", label: "Most profit" },
                    { value: "shortage", label: "Biggest shortages" },
                  ]}
                  onChange={(expansionFocus) => edit({ expansionFocus })}
                />
              </div>
              <p className="text-body-sm text-muted">
                Adds whole plants at sites you already own, one site at a time. A shortage counts
                only if it would keep a whole plant busy and has lasted two turns.
              </p>
              {company.expansion.lastOrders.map((order) => (
                <p key={`${order.turn}:${order.site}`} className="text-body-sm text-muted">
                  Turn {order.turn}: ordered {order.plants}{" "}
                  {order.plants === 1 ? "plant" : "plants"} at {order.site} for{" "}
                  {formatMoney(order.cost)}.
                </p>
              ))}
            </div>
          )}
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
