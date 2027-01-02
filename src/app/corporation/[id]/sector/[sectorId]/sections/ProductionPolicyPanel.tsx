"use client";

import { Slider } from "@/components/ui/Slider";
import { getPolicyEffectInfo, PRODUCTION_POLICY_STEP_PER_TURN } from "@/lib/utils/productionPolicy";
import type { SectorData } from "../types";

interface ProductionPolicyPanelProps {
  sector: SectorData;
  isCeo: boolean;
  policyDraft: number;
  policySaving: boolean;
  policyMessage: string;
  onPolicyChange: (value: number) => void;
  onSave: () => void;
}

export default function ProductionPolicyPanel({
  sector,
  isCeo,
  policyDraft,
  policySaving,
  policyMessage,
  onPolicyChange,
  onSave,
}: ProductionPolicyPanelProps) {
  const effects = getPolicyEffectInfo(sector.productionPolicyLevel);

  return (
    <div className="rounded-xl border border-card-border bg-card p-6">
      <h2 className="mb-1 text-heading font-bold text-foreground">Production policy</h2>
      <p className="text-body-sm text-muted mb-4">
        Output intensity level. High policy favors output over input efficiency; low policy
        aggressively cuts input costs. Moves toward the target by {PRODUCTION_POLICY_STEP_PER_TURN}{" "}
        points per turn.
      </p>
      <div className="flex items-center gap-3 mb-2">
        <span className="text-body-sm text-muted w-24">
          Active:{" "}
          <span
            className={
              sector.productionPolicyLevel >= 0
                ? "text-success font-medium"
                : "text-error font-medium"
            }
          >
            {sector.productionPolicyLevel >= 0 ? "+" : ""}
            {sector.productionPolicyLevel}%
          </span>
        </span>
        <span className="text-body-sm text-muted">
          Target:{" "}
          <span className="text-foreground font-medium">
            {sector.productionPolicy >= 0 ? "+" : ""}
            {sector.productionPolicy}%
          </span>
        </span>
      </div>
      {/* Effect breakdown */}
      <div className="mb-4 grid grid-cols-3 gap-2 rounded-lg border border-card-border bg-background/50 p-3">
        <div className="text-center">
          <div className="text-body-sm text-muted">Revenue</div>
          <div
            className={`text-body font-semibold ${toneFor(effects.revenue.multiplier, "text-success", "text-error")}`}
          >
            {effects.revenue.label}
          </div>
        </div>
        <div className="text-center">
          <div className="text-body-sm text-muted">Output (supply)</div>
          <div
            className={`text-body font-semibold ${toneFor(effects.output.multiplier, "text-success", "text-error")}`}
          >
            {effects.output.label}
          </div>
        </div>
        <div className="text-center">
          <div className="text-body-sm text-muted">Input (demand)</div>
          <div
            className={`text-body font-semibold ${toneFor(effects.input.multiplier, "text-warning", "text-success")}`}
          >
            {effects.input.label}
          </div>
        </div>
      </div>
      {isCeo && (
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <Slider
              min={-25}
              max={25}
              step={1}
              value={policyDraft}
              onChange={(e) => onPolicyChange(Number(e.target.value))}
              variant={policyDraft >= 0 ? "success" : "error"}
              className="flex-1"
            />
            <input
              type="number"
              min={-25}
              max={25}
              step={1}
              value={policyDraft}
              onChange={(e) => onPolicyChange(Math.max(-25, Math.min(25, Number(e.target.value))))}
              className="w-20 rounded-lg border border-card-border bg-background px-3 py-2 text-body focus:border-primary/60 focus:outline-none"
            />
            <span className="text-body text-muted">%</span>
            <button
              onClick={onSave}
              disabled={policySaving}
              className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
            >
              {policySaving ? "Saving..." : "Set target"}
            </button>
          </div>
          {policyMessage && (
            <p
              className={`text-body-sm font-medium ${
                policyMessage.startsWith("Target") ? "text-success" : "text-error"
              }`}
            >
              {policyMessage}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** An unchanged multiplier (+0%) is neither good nor bad, so it stays plain. */
function toneFor(multiplier: number, above: string, below: string): string {
  if (Math.abs(multiplier - 1) < 0.0005) return "text-muted";
  return multiplier > 1 ? above : below;
}
