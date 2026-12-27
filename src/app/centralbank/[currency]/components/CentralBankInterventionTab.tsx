"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState, type ReactNode } from "react";
import {
  fundamentalsDivergeFromSpot,
  interventionBandPreset,
  type DefencePreviewContext,
  type InterventionBandPreset,
} from "@/lib/currency/intervention/rules/preview";
import { InterventionPreview } from "./InterventionPreview";
import { defenceBounds } from "@/lib/currency/intervention/rules/defence";
import { bandDefenceStatus } from "@/lib/currency/interventionBandStatus";
import type { CountryId } from "@/lib/constants/countriesCore";
import { Button } from "@/components/ui/Button";
import { CURRENCY_SYMBOLS, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { INTERVENTION_POLICY_COOLDOWN_TURNS } from "@/lib/constants/currenciesTables";
import { ForexSpreadStrengthControl } from "@/components/forex/ForexSpreadStrengthControl";
import { CB_TH, CentralBankRow, CentralBankSection } from "./CentralBankSection";

interface InterventionRecord {
  turn: number;
  direction: "buy" | "sell";
  reservesSpent: number;
  fundingSource: "forexRevenue" | "reserveBalance" | "spreadFeeReserves" | "mixed";
  resultingRate: number;
}

const FUNDING_SOURCE_LABELS: Record<string, string> = {
  forexRevenue: "Forex revenue pool",
  reserveBalance: "Reserve balance",
  spreadFeeReserves: "Spread fees",
  mixed: "Mixed",
};

interface InterventionPolicyView {
  floor: number;
  ceiling: number;
  maxSpendPerTurn?: number;
  setByCharacterName: string | null;
  setAtTurn: number | null;
  lastAdjustedAtTurn: number | null;
  recentInterventions: InterventionRecord[];
}

export interface ForexSpreadView {
  strength: number;
  min: number;
  max: number;
  default: number;
  cooldownTurns: number;
  turnsRemaining: number;
  nextChangeTurn: number;
  canEdit: boolean;
}

export interface InterventionData {
  previewContext?: DefencePreviewContext | null;
  fxRegime?: "float" | "band" | "peg";
  currencyCode: CurrencyCode | null;
  baseRate: number | null;
  currentRate: number | null;
  policy: InterventionPolicyView | null;
  forexRevenue: number | null;
  reserveBalance: number | null;
  forexSpread?: ForexSpreadView | null;
}

interface Props {
  countryId: CountryId;
  data: InterventionData;
  isChair: boolean;
  isAdmin: boolean;
  chairControlsLocked: boolean;
  currentTurn: number;
  onChanged: () => void;
  /** Optional CurrencyRegimePanel to sit cleanly in the right FX policy column. */
  regimePanel?: ReactNode;
}

const COOLDOWN_TURNS = INTERVENTION_POLICY_COOLDOWN_TURNS;

const PRESET_CHOICES: ReadonlyArray<{
  key: InterventionBandPreset;
  label: string;
  title: string;
}> = [
  {
    key: "defend",
    label: "Defend currency",
    title: "Tight ceiling (+0.5%) to stop currency weakening; lets it strengthen up to 5%.",
  },
  {
    key: "steady",
    label: "Hold steady (±2%)",
    title: "Keep exchange rate within a ±2% corridor around the current rate.",
  },
  {
    key: "weaken",
    label: "Support exports",
    title: "Tight floor (-0.5%) to cap appreciation and build FX reserves; allows 5% weakening.",
  },
];

export function CentralBankInterventionTab({
  countryId,
  data,
  isChair,
  isAdmin,
  chairControlsLocked,
  currentTurn,
  onChanged,
  regimePanel,
}: Props) {
  const [floor, setFloor] = useState<string>(data.policy ? String(data.policy.floor) : "");
  const [ceiling, setCeiling] = useState<string>(data.policy ? String(data.policy.ceiling) : "");
  const [budget, setBudget] = useState(
    data.policy?.maxSpendPerTurn !== undefined ? String(data.policy.maxSpendPerTurn) : ""
  );
  const [submitting, setSubmitting] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const isPeg = data.fxRegime === "peg";
  const canEdit = !isPeg && ((isChair && !chairControlsLocked) || isAdmin);
  const currencySym = data.currencyCode ? (CURRENCY_SYMBOLS[data.currencyCode] ?? "") : "";
  const budgetValid =
    budget.trim() === "" || (Number.isFinite(Number(budget)) && Number(budget) >= 0);
  const inBand =
    data.policy && data.currentRate != null
      ? data.currentRate >= defenceBounds(data.policy).floor &&
        data.currentRate <= defenceBounds(data.policy).ceiling
      : null;

  const turnsSinceAdjusted =
    data.policy?.lastAdjustedAtTurn != null ? currentTurn - data.policy.lastAdjustedAtTurn : null;
  const cooldownRemaining =
    turnsSinceAdjusted !== null && turnsSinceAdjusted < COOLDOWN_TURNS
      ? COOLDOWN_TURNS - turnsSinceAdjusted
      : 0;
  const bandStatus =
    data.policy && data.currentRate != null
      ? bandDefenceStatus(data.currentRate, data.policy.floor, data.policy.ceiling)
      : { defending: false, turnsToReach: 0, unreachable: false, gapPct: 0 };

  const desiredFloor = parseFloat(floor);
  const desiredCeiling = parseFloat(ceiling);
  const bandValid =
    Number.isFinite(desiredFloor) &&
    Number.isFinite(desiredCeiling) &&
    desiredFloor > 0 &&
    desiredFloor < desiredCeiling;

  const isWiden =
    data.policy &&
    bandValid &&
    desiredFloor <= data.policy.floor &&
    desiredCeiling >= data.policy.ceiling &&
    ((budget.trim() === "" ? undefined : Number(budget)) === data.policy.maxSpendPerTurn ||
      (budget.trim() !== "" &&
        data.policy.maxSpendPerTurn !== undefined &&
        Number(budget) <= data.policy.maxSpendPerTurn));

  const submitLabel = data.policy ? (isWiden ? "Widen band" : "Narrow / shift band") : "Set band";

  async function submit(method: "POST" | "PATCH") {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/intervention`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          floor: desiredFloor,
          ceiling: desiredCeiling,
          ...(budget.trim() === "" ? {} : { maxSpendPerTurn: Number(budget) }),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(apiErrorText(json, "Request failed."));
      } else {
        setSuccess(json.action === "widen" ? "Band widened." : "Band updated.");
        onChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel() {
    setConfirmingCancel(false);
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(`/api/country/${countryId}/central-bank/intervention`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) {
        setError(apiErrorText(json, "Cancel failed."));
      } else {
        setSuccess("Band cancelled.");
        setFloor("");
        setCeiling("");
        onChanged();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cancel failed.");
    } finally {
      setSubmitting(false);
    }
  }

  const showFundamentalsPreset =
    data.previewContext != null && fundamentalsDivergeFromSpot(data.previewContext);

  const applyPreset = (preset: InterventionBandPreset) => {
    if (!data.previewContext) return;
    const suggested = interventionBandPreset(data.previewContext, preset);
    setFloor(String(suggested.floor));
    setCeiling(String(suggested.ceiling));
  };

  const bandSection = (
    <CentralBankSection
      title={isPeg ? "FX peg defence" : "FX intervention band"}
      meta={
        !isPeg
          ? "Lower rate = stronger currency. Below floor we sell home currency; above ceiling we buy it."
          : undefined
      }
      action={
        data.currentRate != null ? (
          <span className="font-mono text-body-sm font-semibold tabular-nums text-foreground">
            Spot {data.currentRate.toFixed(4)} {data.currencyCode ?? ""}
          </span>
        ) : undefined
      }
    >
      {isPeg && (
        <p className="mb-3 text-body-sm text-muted">
          Peg defence follows the declared target and available reserves. Use Currency regime to
          change or end the commitment.
        </p>
      )}
      {data.policy ? (
        <div className="mb-3 space-y-0.5 text-body-sm">
          <p>
            {isPeg ? "Peg target:" : "Active band:"}{" "}
            <span className="font-mono font-semibold">
              {isPeg
                ? data.policy.floor.toFixed(4)
                : `[${data.policy.floor.toFixed(4)}, ${data.policy.ceiling.toFixed(4)}]`}
            </span>
          </p>
          <p className="text-muted">
            Status:{" "}
            {inBand === null ? (
              "-"
            ) : inBand ? (
              <span className="text-foreground">In band</span>
            ) : (
              <span className="font-medium text-error">Defending (outside band)</span>
            )}
          </p>
          {bandStatus.defending && (
            <p className={bandStatus.unreachable ? "text-error" : "text-muted"}>
              {bandStatus.unreachable
                ? `Corridor is ${(bandStatus.gapPct * 100).toFixed(1)}% away. Maximum-strength defence would need ${bandStatus.turnsToReach} turns, beyond a game year.`
                : `Corridor is ${(bandStatus.gapPct * 100).toFixed(1)}% away, about ${bandStatus.turnsToReach} turn${bandStatus.turnsToReach === 1 ? "" : "s"} at maximum-strength defence.`}
            </p>
          )}
          <p className="text-muted">
            Set by {data.policy.setByCharacterName ?? "Unknown"}
            {data.policy.setAtTurn != null
              ? ` on turn ${data.policy.setAtTurn}`
              : " (turn unknown)"}
            {data.policy.lastAdjustedAtTurn != null &&
              data.policy.lastAdjustedAtTurn !== data.policy.setAtTurn &&
              ` · last adjusted turn ${data.policy.lastAdjustedAtTurn}`}
          </p>
          {!isPeg && cooldownRemaining > 0 && (
            <p className="text-warning">
              Cooldown: {cooldownRemaining} turn{cooldownRemaining === 1 ? "" : "s"} remaining
              before narrow/cancel
            </p>
          )}
        </div>
      ) : (
        <p className="mb-3 text-body-sm text-muted">No active band.</p>
      )}

      {canEdit && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit(data.policy ? "PATCH" : "POST");
          }}
        >
          {data.previewContext && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-body-sm text-muted">Strategy:</span>
              {PRESET_CHOICES.map((choice) => (
                <button
                  key={choice.key}
                  type="button"
                  title={choice.title}
                  disabled={submitting}
                  onClick={() => applyPreset(choice.key)}
                  className="h-7 rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-card-elevated disabled:opacity-40"
                >
                  {choice.label}
                </button>
              ))}
              {showFundamentalsPreset && (
                <button
                  type="button"
                  title={`Center a ±2% band on macro fundamentals (${data.previewContext.macroTarget.toFixed(4)}).`}
                  disabled={submitting}
                  onClick={() => applyPreset("fundamentals")}
                  className="h-7 rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-card-elevated disabled:opacity-40"
                >
                  Near fundamentals
                </button>
              )}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-body-sm text-muted">
              Floor
              <input
                type="number"
                step="0.0001"
                min={0}
                value={floor}
                onChange={(e) => setFloor(e.target.value)}
                placeholder="e.g. 0.9731"
                className="rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                disabled={submitting}
              />
            </label>
            <label className="flex flex-col gap-1 text-body-sm text-muted">
              Ceiling
              <input
                type="number"
                step="0.0001"
                min={0}
                value={ceiling}
                onChange={(e) => setCeiling(e.target.value)}
                placeholder="e.g. 1.0129"
                className="rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                disabled={submitting}
              />
            </label>
            <label className="flex flex-col gap-1 text-body-sm text-muted">
              Maximum reserve draw per turn ({data.currencyCode})
              <input
                type="number"
                min={0}
                step="any"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="Auto (10% reserves)"
                className="rounded-md border border-card-border bg-background px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                disabled={submitting}
              />
            </label>
          </div>
          {data.previewContext && floor.trim() !== "" && ceiling.trim() !== "" && (
            <InterventionPreview
              context={data.previewContext}
              currency={data.currencyCode ?? ""}
              policy={{
                floor: Number(floor),
                ceiling: Number(ceiling),
                ...(budget.trim() === "" ? {} : { maxSpendPerTurn: Number(budget) }),
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <Button size="sm" type="submit" disabled={!bandValid || !budgetValid || submitting}>
              {submitLabel}
            </Button>
            {data.policy && !confirmingCancel && (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                onClick={() => setConfirmingCancel(true)}
                disabled={submitting}
              >
                Cancel band
              </Button>
            )}
            {data.policy && confirmingCancel && (
              <>
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  onClick={() => void cancel()}
                  disabled={submitting}
                  className="border-error/40 text-error hover:bg-error/10"
                >
                  Confirm cancel ({COOLDOWN_TURNS}-turn cooldown)
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setConfirmingCancel(false)}
                  disabled={submitting}
                >
                  Keep band
                </Button>
              </>
            )}
            <span className="text-body-sm text-muted">
              Blank max draw = 10% auto budget; 0 pauses spending.
            </span>
          </div>
        </form>
      )}

      <InlineError error={error} className="mt-2 text-body-sm text-error" />
      {success && <p className="mt-2 text-body-sm text-success">{success}</p>}
    </CentralBankSection>
  );

  const reservesSection = (isChair || isAdmin) &&
    data.forexRevenue != null &&
    data.reserveBalance != null && (
      <CentralBankSection
        title="FX defence reserves"
        action={<span className="text-body-sm text-muted">Chair view</span>}
      >
        <div>
          <CentralBankRow
            label="Usable to support the currency"
            note="Foreign spread reserves spent to buy home currency"
            value={
              <span className="font-mono">
                {currencySym}
                {data.previewContext
                  ? Math.round(
                      data.previewContext.buyReservesAnchor * data.previewContext.homeRate
                    ).toLocaleString("en-US")
                  : "Unavailable"}
              </span>
            }
          />
          <CentralBankRow
            label="Usable to weaken the currency"
            note="Home reserves spent to sell home currency"
            value={
              <span className="font-mono">
                {currencySym}
                {data.previewContext
                  ? Math.round(
                      data.previewContext.sellReservesAnchor * data.previewContext.homeRate
                    ).toLocaleString("en-US")
                  : "Unavailable"}
              </span>
            }
          />
          <CentralBankRow
            label="Forex revenue pool"
            value={
              <span className="font-mono">
                {currencySym}
                {Math.round(data.forexRevenue).toLocaleString("en-US")}
              </span>
            }
          />
          <CentralBankRow
            label="Reserve balance"
            value={
              <span className="font-mono">
                {currencySym}
                {Math.round(data.reserveBalance).toLocaleString("en-US")}
              </span>
            }
          />
        </div>
      </CentralBankSection>
    );

  const recentSection = data.policy &&
    (isChair || isAdmin) &&
    data.policy.recentInterventions.length > 0 && (
      <CentralBankSection title="Recent interventions">
        <div className="overflow-x-auto">
          <table className="w-full text-body-sm">
            <thead>
              <tr>
                <th scope="col" className={CB_TH}>
                  Turn
                </th>
                <th scope="col" className={CB_TH}>
                  Direction
                </th>
                <th scope="col" className={CB_TH}>
                  Reserves spent
                </th>
                <th scope="col" className={CB_TH}>
                  Source
                </th>
                <th scope="col" className={CB_TH}>
                  Resulting rate
                </th>
              </tr>
            </thead>
            <tbody>
              {[...data.policy.recentInterventions].reverse().map((r) => (
                <tr key={r.turn} className="border-b border-card-border/60">
                  <td className="px-2 py-1.5 font-mono tabular-nums">{r.turn}</td>
                  <td className="px-2 py-1.5">{r.direction}</td>
                  <td className="px-2 py-1.5 font-mono tabular-nums">
                    {currencySym}
                    {Math.round(r.reservesSpent).toLocaleString("en-US")}
                  </td>
                  <td className="px-2 py-1.5 text-muted">
                    {FUNDING_SOURCE_LABELS[r.fundingSource] ?? r.fundingSource}
                  </td>
                  <td className="px-2 py-1.5 font-mono tabular-nums">
                    {r.resultingRate.toFixed(4)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CentralBankSection>
    );

  if (regimePanel) {
    return (
      <div className="grid items-start gap-x-10 gap-y-8 lg:grid-cols-12">
        <div className="min-w-0 space-y-8 lg:col-span-7">
          {bandSection}
          {recentSection}
        </div>
        <div className="min-w-0 space-y-8 lg:col-span-5">
          {regimePanel}
          {data.forexSpread && (
            <ForexSpreadStrengthControl
              countryId={countryId}
              currencyCode={data.currencyCode}
              forexSpread={data.forexSpread}
              onChanged={onChanged}
            />
          )}
          {reservesSection}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {data.forexSpread && (
        <ForexSpreadStrengthControl
          countryId={countryId}
          currencyCode={data.currencyCode}
          forexSpread={data.forexSpread}
          onChanged={onChanged}
        />
      )}
      {bandSection}
      {reservesSection}
      {recentSection}
    </div>
  );
}
