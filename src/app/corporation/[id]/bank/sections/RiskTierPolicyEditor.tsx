"use client";

import { useState } from "react";
import {
  BORROWER_CREDIT_TIERS,
  BORROWER_CREDIT_TIER_LABELS,
  DEFAULT_RISK_TIER_LENDING_POLICY,
  RISK_TIER_COLLATERAL_MAX,
  RISK_TIER_COLLATERAL_MIN,
  RISK_TIER_COVERAGE_MAX,
  RISK_TIER_COVERAGE_MIN,
  RISK_TIER_SPREAD_MAX_PP,
  RISK_TIER_SPREAD_MIN_PP,
  normalizeRiskTierPolicy,
  type BorrowerCreditTier,
  type RiskTierLendingPolicy,
} from "@/lib/banking/rules/riskTierPolicy";
import { apiErrorText } from "@/lib/errors/catalog";
import { SmallButton, TableScroll, Td, Th } from "@/components/corporation/dense/DenseKit";
import { BankPanel } from "../components/BankSection";
import type { ShowToast } from "../types";

interface RiskTierPolicyEditorProps {
  corporationId: string;
  policy?: RiskTierLendingPolicy | null;
  canMutate: boolean;
  onChanged: () => Promise<void>;
  showToast: ShowToast;
}

const TIER_DESCRIPTION: Record<BorrowerCreditTier, string> = {
  clean: "No prior defaults or active penalties",
  priorDefault: "Settled past default(s) on record",
  activePenalty: "Active 96-turn default penalty window",
};

export function RiskTierPolicyEditor({
  corporationId,
  policy,
  canMutate,
  onChanged,
  showToast,
}: RiskTierPolicyEditorProps) {
  const initial = normalizeRiskTierPolicy(policy ?? DEFAULT_RISK_TIER_LENDING_POLICY);
  const [draft, setDraft] = useState<RiskTierLendingPolicy>(initial);
  const [busy, setBusy] = useState(false);

  function updateField(
    tier: BorrowerCreditTier,
    field: "spreadAddOnPp" | "minCoverageMultiplier" | "collateralCapFactor",
    raw: string
  ) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    setDraft((prev) => ({
      ...prev,
      [tier]: {
        ...prev[tier],
        [field]: field === "collateralCapFactor" ? parsed / 100 : parsed,
      },
    }));
  }

  async function save() {
    if (!canMutate || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/corporations/${corporationId}/bank/risk-policy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ riskTierPolicy: draft }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        showToast(apiErrorText(json, "Could not save risk-tier lending policy"), "error");
        return;
      }
      showToast(json.message ?? "Risk-tier lending policy updated.", "success");
      await onChanged();
    } catch {
      showToast("Could not save risk-tier lending policy", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <BankPanel
      kind="ceoControl"
      title="Risk-tier lending policy"
      actions={
        canMutate ? (
          <SmallButton tone="primary" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save risk policy"}
          </SmallButton>
        ) : undefined
      }
    >
      <p className="py-1 text-body-sm text-muted">
        Configure spread add-ons, minimum debt-service coverage multipliers, and collateral caps by
        borrower credit tier. Leave at 0 pp / 1.0x / 100% for standard baseline terms.
      </p>
      <TableScroll>
        <table className="w-full min-w-[580px] border-collapse">
          <thead>
            <tr>
              <Th>Credit tier</Th>
              <Th align="right">Spread add-on (pp)</Th>
              <Th align="right">Min coverage (x)</Th>
              <Th align="right">Collateral cap (%)</Th>
            </tr>
          </thead>
          <tbody>
            {BORROWER_CREDIT_TIERS.map((tier) => {
              const row = draft[tier];
              return (
                <tr key={tier}>
                  <Td wrap>
                    <div className="font-medium text-foreground">
                      {BORROWER_CREDIT_TIER_LABELS[tier]}
                    </div>
                    <div className="text-body-sm text-muted">{TIER_DESCRIPTION[tier]}</div>
                  </Td>
                  <Td align="right">
                    <input
                      aria-label={`${BORROWER_CREDIT_TIER_LABELS[tier]} spread add-on`}
                      type="number"
                      step="0.25"
                      min={RISK_TIER_SPREAD_MIN_PP}
                      max={RISK_TIER_SPREAD_MAX_PP}
                      disabled={!canMutate || busy}
                      value={row.spreadAddOnPp}
                      onChange={(e) => updateField(tier, "spreadAddOnPp", e.target.value)}
                      className="h-7 w-20 rounded border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground disabled:opacity-60"
                    />
                  </Td>
                  <Td align="right">
                    <input
                      aria-label={`${BORROWER_CREDIT_TIER_LABELS[tier]} min coverage multiplier`}
                      type="number"
                      step="0.1"
                      min={RISK_TIER_COVERAGE_MIN}
                      max={RISK_TIER_COVERAGE_MAX}
                      disabled={!canMutate || busy}
                      value={row.minCoverageMultiplier}
                      onChange={(e) => updateField(tier, "minCoverageMultiplier", e.target.value)}
                      className="h-7 w-20 rounded border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground disabled:opacity-60"
                    />
                  </Td>
                  <Td align="right">
                    <input
                      aria-label={`${BORROWER_CREDIT_TIER_LABELS[tier]} collateral cap percent`}
                      type="number"
                      step="5"
                      min={Math.round(RISK_TIER_COLLATERAL_MIN * 100)}
                      max={Math.round(RISK_TIER_COLLATERAL_MAX * 100)}
                      disabled={!canMutate || busy}
                      value={Math.round(row.collateralCapFactor * 100)}
                      onChange={(e) => updateField(tier, "collateralCapFactor", e.target.value)}
                      className="h-7 w-20 rounded border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground disabled:opacity-60"
                    />
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
    </BankPanel>
  );
}
