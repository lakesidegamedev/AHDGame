"use client";

import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { OutputSlider, outputLabel } from "@/components/corporation/ceo/controls/SiteSliders";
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

/** How hard one site runs: the same output slider the CEO has for the whole company. */
export default function ProductionPolicyPanel({
  sector,
  isCeo,
  policyDraft,
  policySaving,
  policyMessage,
  onPolicyChange,
  onSave,
}: ProductionPolicyPanelProps) {
  const level = sector.productionPolicyLevel;
  const saved = sector.productionPolicy;
  const target = isCeo ? policyDraft : saved;
  const turns = Math.ceil(Math.abs(target - level) / PRODUCTION_POLICY_STEP_PER_TURN);
  const effects = getPolicyEffectInfo(target);
  const moved = policyDraft !== saved;

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-6">
      <h2 className="text-heading font-bold text-foreground">Production</h2>
      {isCeo ? (
        <div>
          <OutputSlider
            value={policyDraft}
            saved={saved}
            onChange={onPolicyChange}
            disabled={policySaving}
          />
        </div>
      ) : (
        <p className="text-body text-muted">Output is set to {outputLabel(saved)}.</p>
      )}
      {(target !== 0 || turns > 0) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-card-border pt-3 text-body-sm text-muted">
          <span>
            Output{" "}
            <strong className={toneFor(effects.output.multiplier, "text-success", "text-error")}>
              {effects.output.label}
            </strong>
          </span>
          <span>
            Inputs{" "}
            <strong className={toneFor(effects.input.multiplier, "text-warning", "text-success")}>
              {effects.input.label}
            </strong>
          </span>
          <span>
            Revenue{" "}
            <strong className={toneFor(effects.revenue.multiplier, "text-success", "text-error")}>
              {effects.revenue.label}
            </strong>
          </span>
          {turns > 0 && (
            <span>
              Running at {outputLabel(level)} now, takes {turns} {turns === 1 ? "turn" : "turns"}
            </span>
          )}
        </div>
      )}
      {isCeo && (moved || policyMessage) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {policyMessage && (
            <span
              role="status"
              className={`text-body-sm font-medium ${
                policyMessage.startsWith("Saved") ? "text-success" : "text-error"
              }`}
            >
              {policyMessage}
            </span>
          )}
          {moved && (
            <>
              <SmallButton disabled={policySaving} onClick={() => onPolicyChange(saved)}>
                Undo
              </SmallButton>
              <SmallButton tone="primary" disabled={policySaving} onClick={onSave}>
                {policySaving ? "Saving" : "Save output"}
              </SmallButton>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** An unchanged multiplier (+0%) is neither good nor bad, so it stays plain. */
function toneFor(multiplier: number, above: string, below: string): string {
  if (Math.abs(multiplier - 1) < 0.0005) return "text-foreground";
  return multiplier > 1 ? above : below;
}
