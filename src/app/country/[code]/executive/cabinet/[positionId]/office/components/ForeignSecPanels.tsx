"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  AID_PRIORITY_EFFECTS,
  type AidPriority,
  TRADE_ENVOY_EFFECTS,
} from "@/lib/cabinet/foreignSettingEffects";

interface CurrentSettings {
  targetCountryId: string | null;
  aidPriority: string | null;
}

interface ForeignSecPanelsProps {
  currentSettings: CurrentSettings | null;
  targetCountries: Array<{ id: string; label: string }>;
  canAct: boolean;
  positionId: string;
  countryCode: string;
  onUpdate: () => void;
}

const signed = (value: number) => (value > 0 ? `+${value}` : `${value}`);

function describeAid(id: AidPriority, label: string, metric: string): string {
  const effects = AID_PRIORITY_EFFECTS[id];
  return `${signed(effects[metric])} ${label}, ${signed(effects["governance.budgetBalance"])} budget balance.`;
}

const AID_PRIORITIES = [
  {
    id: "economic",
    label: "Economic development",
    description: describeAid("economic", "economic growth", "economic.gdpGrowth"),
  },
  {
    id: "humanitarian",
    label: "Humanitarian aid",
    description: describeAid("humanitarian", "public trust", "governance.publicTrust"),
  },
  {
    id: "security",
    label: "Security cooperation",
    description: describeAid(
      "security",
      "public safety confidence",
      "publicSafety.publicSafetyConfidence"
    ),
  },
] as const;

export function ForeignSecPanels({
  currentSettings,
  targetCountries,
  canAct,
  positionId,
  countryCode,
  onUpdate,
}: ForeignSecPanelsProps) {
  const [selectedCountry, setSelectedCountry] = useState<string>(
    currentSettings?.targetCountryId ?? ""
  );
  const [selectedPriority, setSelectedPriority] = useState<string>(
    currentSettings?.aidPriority ?? ""
  );
  const [savingCountry, setSavingCountry] = useState(false);
  const [savingPriority, setSavingPriority] = useState(false);
  const [countryFeedback, setCountryFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [priorityFeedback, setPriorityFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const countryDirty = selectedCountry !== (currentSettings?.targetCountryId ?? "");
  const priorityDirty = selectedPriority !== (currentSettings?.aidPriority ?? "");

  async function postSetting(
    body: Record<string, unknown>
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await fetch(`/api/country/${countryCode}/executive/cabinet/${positionId}/setting`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const json = (await res.json()) as { error?: string };
      return { ok: false, error: apiErrorText(json, "Failed to save") };
    }
    return { ok: true };
  }

  async function handleSaveCountry() {
    if (!countryDirty || !canAct) return;
    setSavingCountry(true);
    setCountryFeedback(null);
    try {
      const result = await postSetting({ targetCountryId: selectedCountry || null });
      if (!result.ok) {
        setCountryFeedback({ type: "error", message: apiErrorText(result, "Failed to save") });
        return;
      }
      setCountryFeedback({ type: "success", message: "Trade envoy updated." });
      onUpdate();
    } catch {
      setCountryFeedback({ type: "error", message: "Network error" });
    } finally {
      setSavingCountry(false);
    }
  }

  async function handleSavePriority() {
    if (!priorityDirty || !canAct) return;
    setSavingPriority(true);
    setPriorityFeedback(null);
    try {
      const result = await postSetting({ aidPriority: selectedPriority || null });
      if (!result.ok) {
        setPriorityFeedback({ type: "error", message: apiErrorText(result, "Failed to save") });
        return;
      }
      setPriorityFeedback({ type: "success", message: "Aid priority updated." });
      onUpdate();
    } catch {
      setPriorityFeedback({ type: "error", message: "Network error" });
    } finally {
      setSavingPriority(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-card-border bg-card p-6">
        <div className="mb-4">
          <h2 className="text-heading font-semibold text-foreground">Trade envoy</h2>
          <p className="mt-1 text-body text-muted">
            Send a trade envoy to one partner country. While an envoy is posted, your trade balance
            gains {signed(TRADE_ENVOY_EFFECTS["economic.tradeBalance"])} each turn.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-4">
          <div className="flex-1">
            <label
              htmlFor="trade-envoy-select"
              className="mb-1 block text-body-sm font-medium text-muted"
            >
              Partner country
            </label>
            <select
              id="trade-envoy-select"
              value={selectedCountry}
              disabled={!canAct}
              onChange={(e) => setSelectedCountry(e.target.value)}
              className={[
                "w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body text-foreground",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                !canAct ? "cursor-not-allowed opacity-50" : "",
              ]
                .join(" ")
                .trim()}
            >
              <option value="">- None -</option>
              {targetCountries.map((country) => (
                <option key={country.id} value={country.id}>
                  {country.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              disabled={!countryDirty || !canAct || savingCountry}
              isLoading={savingCountry}
              onClick={handleSaveCountry}
            >
              Save
            </Button>
            {countryFeedback && (
              <span
                className={`text-body ${countryFeedback.type === "success" ? "text-success" : "text-error"}`}
              >
                {countryFeedback.message}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card p-6">
        <div className="mb-4">
          <h2 className="text-heading font-semibold text-foreground">Aid priority</h2>
          <p className="mt-1 text-body text-muted">
            Choose what overseas aid is for. Each choice helps one national measure and costs a
            little of the budget balance, every turn.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {AID_PRIORITIES.map((option) => {
            const isActive = selectedPriority === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={!canAct}
                onClick={() => setSelectedPriority(option.id)}
                className={[
                  "rounded-lg border p-4 text-left transition-all duration-150",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                  isActive
                    ? "border-primary bg-primary/10 ring-1 ring-primary/40"
                    : "border-card-border bg-card-elevated hover:border-muted/40",
                  !canAct ? "cursor-not-allowed opacity-50" : "cursor-pointer",
                ]
                  .join(" ")
                  .trim()}
              >
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-body font-semibold text-foreground">{option.label}</span>
                  {isActive && (
                    <span className="text-body-sm font-medium text-primary">Active</span>
                  )}
                </div>
                <p className="text-body-sm leading-snug text-muted">{option.description}</p>
              </button>
            );
          })}
        </div>

        <div className="mt-4 flex items-center gap-3">
          <Button
            variant="primary"
            disabled={!priorityDirty || !canAct || savingPriority}
            isLoading={savingPriority}
            onClick={handleSavePriority}
          >
            Apply priority
          </Button>
          {priorityFeedback && (
            <span
              className={`text-body ${priorityFeedback.type === "success" ? "text-success" : "text-error"}`}
            >
              {priorityFeedback.message}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
