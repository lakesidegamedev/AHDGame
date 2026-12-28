"use client";

import { InlineError } from "@/components/ui/InlineError";
import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { formatCompactNumber } from "@/lib/utils/formattersCore";
import {
  soeCapacityAdvice,
  type CommandEconomyDashboard,
  type SoeView,
} from "@/lib/economy/commandEconomyDashboard";
import {
  buildSoeTreasurySummary,
  previewMandateSwitch,
  SOE_MANDATE_LABELS,
  type SoeMandateMode,
} from "@/lib/nationalization/rules/soeStatusSummary";
import { apiErrorText } from "@/lib/errors/catalog";

interface Props {
  dashboard: CommandEconomyDashboard;
  soe: SoeView;
  onSaved: () => void;
}

/**
 * SOE Director panel — one per enterprise the player directs. Set a production
 * target, choose the labour-vs-quality tradeoff, and request investment from
 * Gosbank. Writes soe.planTarget + soe.directive.
 */
export function SoeDirectorPanel({ dashboard, soe, onSaved }: Props) {
  const [target, setTarget] = useState(String(Math.round(soe.planTarget)));
  const [labor, setLabor] = useState(Math.round(soe.laborQuality * 100));
  const [request, setRequest] = useState(String(Math.round(soe.investmentRequest)));
  const [currentMandate, setCurrentMandate] = useState<SoeMandateMode>("commercial");
  const [nextMandate, setNextMandate] = useState<SoeMandateMode>("price_controlled");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { laborQuality: labor / 100 };
      const t = Number(target);
      if (Number.isFinite(t) && t >= 0) body.planTarget = t;
      const r = Number(request);
      if (Number.isFinite(r) && r >= 0) body.investmentRequest = r;
      const res = await fetch(
        `/api/country/${dashboard.countryId.toLowerCase()}/command-economy/soe/${soe.corpId}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(apiErrorText(j, `Save failed (${res.status})`));
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  const under = soe.planFulfillment < 0.9;
  const requestValue = Number(request);
  const capacityAdvice = soeCapacityAdvice({
    output: soe.output,
    capacity: soe.capacity,
    investmentRequest: Number.isFinite(requestValue) ? requestValue : soe.investmentRequest,
  });
  const treasurySummary = buildSoeTreasurySummary(
    dashboard.soes.map((row) => ({
      corpId: row.corpId,
      corpName: row.corpName,
      sectorLabel: row.sectorLabel,
      operatingProfit: row.output,
      treasuryBacking: row.directedCreditLastTurn ?? 0,
      remittance: Math.max(0, Math.round(row.output * 0.25)),
      capexBudget: row.investmentRequest,
    }))
  );
  const mandatePreview = previewMandateSwitch(currentMandate, nextMandate);
  const mandateModes = Object.keys(SOE_MANDATE_LABELS) as SoeMandateMode[];

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-body-lg font-bold text-foreground">{soe.corpName}</h3>
        <Badge color="success" variant="subtle">
          {soe.sectorLabel}
        </Badge>
        <Badge color={under ? "warning" : "default"} variant="subtle">
          {Math.round(soe.planFulfillment * 100)}% of plan
        </Badge>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-3 rounded-lg border border-card-border bg-card-muted/30 p-3 text-center">
        <Readout label="Output" value={formatCompactNumber(soe.output)} />
        <Readout label="Efficiency" value={`${Math.round(soe.efficiency * 100)}%`} />
        <Readout label="Losses" value={formatCompactNumber(soe.cumulativeLosses)} />
      </div>

      {/* Reconciled SOE treasury summary: net = remittance - backing */}
      <div className="mt-4 rounded-lg border border-card-border bg-card-muted/20 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-body-sm font-semibold text-foreground">SOE treasury summary</h4>
          <span className="text-body-sm text-muted">
            Net impact equals remittance minus treasury backing
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          <Readout
            label="Remittance"
            value={formatCompactNumber(treasurySummary.remittanceTotal)}
          />
          <Readout
            label="Backing"
            value={formatCompactNumber(treasurySummary.treasuryBackingTotal)}
          />
          <Readout
            label="Net treasury"
            value={`${treasurySummary.netTreasuryImpact >= 0 ? "+" : ""}${formatCompactNumber(treasurySummary.netTreasuryImpact)}`}
          />
          <Readout
            label="Capex budget"
            value={formatCompactNumber(treasurySummary.capexBudgetTotal)}
          />
        </div>
      </div>

      {/* Mandate switch tradeoff preview */}
      <div className="mt-4 rounded-lg border border-card-border bg-card-muted/20 p-3">
        <h4 className="text-body-sm font-semibold text-foreground">Mandate switch preview</h4>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="text-body-sm text-muted">
            Current mandate
            <select
              value={currentMandate}
              onChange={(e) => setCurrentMandate(e.target.value as SoeMandateMode)}
              className="mt-1 w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground"
            >
              {mandateModes.map((mode) => (
                <option key={mode} value={mode}>
                  {SOE_MANDATE_LABELS[mode]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-body-sm text-muted">
            Target mandate
            <select
              value={nextMandate}
              onChange={(e) => setNextMandate(e.target.value as SoeMandateMode)}
              className="mt-1 w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-body-sm text-foreground"
            >
              {mandateModes.map((mode) => (
                <option key={mode} value={mode}>
                  {SOE_MANDATE_LABELS[mode]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-2 space-y-1 text-body-sm">
          <p className="text-foreground">{mandatePreview.summary}</p>
          <p className="text-body-sm text-muted">
            Margin delta: {mandatePreview.profitMarginDeltaPp >= 0 ? "+" : ""}
            {mandatePreview.profitMarginDeltaPp}pp | Efficiency delta:{" "}
            {mandatePreview.efficiencyDeltaPp >= 0 ? "+" : ""}
            {mandatePreview.efficiencyDeltaPp}pp
          </p>
          <p className="text-body-sm text-muted">
            {mandatePreview.publicServiceEffect} {mandatePreview.unemploymentEffect}
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        <div>
          <label className="text-body-sm font-semibold text-foreground">Production target</label>
          <input
            type="number"
            min={0}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="mt-1 w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-right text-body tabular-nums text-foreground focus:border-primary focus:outline-none"
          />
          <p className="mt-1 text-body-sm text-muted">
            A stretch target above capacity pushes output but risks missing the plan.
          </p>
        </div>
        <div>
          <div className="flex items-center justify-between text-body-sm">
            <span className="font-semibold text-foreground">Labour vs quality</span>
            <span className="tabular-nums text-muted">
              {labor < 40 ? "Quantity" : labor > 60 ? "Quality" : "Balanced"}
            </span>
          </div>
          <Slider
            min={0}
            max={100}
            value={labor}
            onChange={(e) => setLabor(Number(e.target.value))}
          />
          <p className="mt-1 text-body-sm text-muted">
            Chase raw output on the left, chase efficiency and quality on the right.
          </p>
        </div>
        <div>
          <label className="text-body-sm font-semibold text-foreground">Investment request</label>
          <input
            type="number"
            min={0}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            className="mt-1 w-full rounded-md border border-card-border bg-card px-2 py-1.5 text-right text-body tabular-nums text-foreground focus:border-primary focus:outline-none"
          />
          <p className="mt-1 text-body-sm text-muted">
            Ask Gosbank for capital. A request draws more directed credit toward this plant.
          </p>
          {capacityAdvice && (
            <div
              className={`mt-2 rounded-lg border p-3 text-body-sm leading-snug ${
                capacityAdvice.severity === "warning"
                  ? "border-warning/40 bg-warning/10 text-warning"
                  : "border-card-border bg-card-muted/40 text-muted"
              }`}
              aria-live="polite"
            >
              <p className="font-semibold text-foreground">Excess capacity</p>
              <p className="mt-1">{capacityAdvice.message}</p>
              <Link
                href={`/corporation/${soe.corpId}`}
                className="mt-2 inline-block font-semibold text-primary hover:underline"
              >
                Open enterprise plants
              </Link>
            </div>
          )}
        </div>
      </div>

      <InlineError error={error} className="mt-3 text-body-sm text-error" />
      <div className="mt-4">
        <Button size="sm" onClick={save} disabled={saving}>
          {saving ? "Saving..." : "Update enterprise"}
        </Button>
      </div>
    </div>
  );
}

function Readout({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <div className="text-body-sm font-medium text-muted">{label}</div>
      <div className="mt-0.5 text-body font-bold tabular-nums text-foreground">{value}</div>
    </div>
  );
}

export default SoeDirectorPanel;
