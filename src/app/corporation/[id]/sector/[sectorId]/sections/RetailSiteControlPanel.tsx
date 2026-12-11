"use client";

import { useEffect, useState } from "react";
import { assortmentProfile, type AssortmentProfile } from "@/lib/stores/rules/stock/assortment";
import type { ChainScaleEffect } from "@/lib/stores/rules/stock/chainScale";
import type { ConglomerateScopeEffect } from "@/lib/stores/rules/stock/conglomerateScope";
import type { StockStoreLedgerView } from "@/lib/stores/rules/stock/liveAdapter";
import { FEATURED_SHARE_DEFAULT, type PricingMode } from "@/lib/stores/rules/stock/pricing";
import {
  RETAIL_SITE_PRESETS,
  resolveRetailSectorConfig,
  type ResolvedRetailSectorConfig,
  type RetailSectorConfig,
} from "@/lib/stores/rules/stock/sectorConfig";
import { PERISHABLE_AUTO_COVER_CAP, strategyRules } from "@/lib/stores/rules/stock/strategies";
import { STORE_GOODS, type StoreGood } from "@/lib/stores/rules/stock/types";

const GOOD_LABELS: Record<StoreGood, string> = {
  food: "Food",
  consumer_goods: "Consumer goods",
  electronics: "Electronics",
};

interface RetailSiteApiPayload {
  config: ResolvedRetailSectorConfig;
  assortment: AssortmentProfile;
  scope: ConglomerateScopeEffect;
  chain: ChainScaleEffect;
  stockLedger: StockStoreLedgerView | null;
}

/**
 * Automatic-first Retail CEO Office site controls: 4 playbook presets, consumer
 * assortment picker, Auto (Optimal) / Volume & Loss Leader / Manual pricing,
 * and a collapsed Advanced drawer for stock cover and corporate scope.
 */
export default function RetailSiteControlPanel({
  corpId,
  sectorId,
  strategyId,
  isCeo,
  onSaved,
}: {
  corpId: string;
  sectorId: string;
  strategyId?: string | null;
  isCeo: boolean;
  onSaved?: () => void;
}) {
  const [data, setData] = useState<RetailSiteApiPayload | null>(null);
  const [draft, setDraft] = useState<ResolvedRetailSectorConfig>(() =>
    resolveRetailSectorConfig(strategyId)
  );
  const [loading, setLoading] = useState(isCeo);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (!isCeo) return;
    const controller = new AbortController();
    fetch(`/api/corporations/${corpId}/sectors/${sectorId}/pricing?scope=retail-config`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as RetailSiteApiPayload;
        if (!controller.signal.aborted && json.config) {
          setData(json);
          setDraft(json.config);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted && err instanceof Error) {
          setStatus({ tone: "err", text: "Could not load retail settings." });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [corpId, sectorId, isCeo]);

  if (!isCeo) return null;

  const rules = strategyRules(draft.strategyId);
  const assort = assortmentProfile(draft.range.length);
  const canLossLeader = draft.range.length >= 2;

  async function saveConfig(next: RetailSectorConfig, notice?: string) {
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch(
        `/api/corporations/${corpId}/sectors/${sectorId}/pricing?scope=retail-config`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(next),
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        config?: ResolvedRetailSectorConfig;
        assortment?: AssortmentProfile;
        error?: string;
      };
      if (!res.ok || !json.config) {
        setStatus({ tone: "err", text: json.error ?? "Could not save retail settings." });
        return;
      }
      setDraft(json.config);
      setData((prev) =>
        prev
          ? {
              ...prev,
              config: json.config!,
              assortment: json.assortment ?? assortmentProfile(json.config!.range.length),
            }
          : prev
      );
      setStatus({ tone: "ok", text: notice ?? "Retail settings saved." });
      onSaved?.();
    } catch {
      setStatus({ tone: "err", text: "Network error while saving retail settings." });
    } finally {
      setSaving(false);
    }
  }

  function applyPreset(presetId: (typeof RETAIL_SITE_PRESETS)[number]["id"]) {
    const preset = RETAIL_SITE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const resolved = resolveRetailSectorConfig(draft.strategyId, preset.config);
    setDraft(resolved);
    void saveConfig(preset.config, `Applied ${preset.label} preset.`);
  }

  function toggleGood(good: StoreGood) {
    const set = new Set(draft.range);
    if (set.has(good)) {
      if (set.size <= 1) return;
      set.delete(good);
    } else {
      set.add(good);
    }
    const nextRange = STORE_GOODS.filter((g) => set.has(g));
    const nextMode: PricingMode =
      draft.pricingMode === "volume_leader" && nextRange.length < 2 ? "auto" : draft.pricingMode;
    const next = { ...draft, range: nextRange, pricingMode: nextMode };
    setDraft(next);
    void saveConfig({ range: nextRange, pricingMode: nextMode });
  }

  function selectPricingMode(mode: PricingMode) {
    if (mode === "volume_leader" && !canLossLeader) return;
    const next = { ...draft, pricingMode: mode };
    setDraft(next);
    void saveConfig({ pricingMode: mode });
  }

  return (
    <section
      aria-labelledby="retail-ceo-controls-heading"
      className="mb-6 space-y-4 rounded-xl border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="retail-ceo-controls-heading" className="text-body-lg font-semibold">
            Retail store settings
          </h2>
          <p className="mt-0.5 text-body-sm text-muted">
            Retail stores carry household consumer goods only (Food, Consumer goods, Electronics).
            Industrial and service sectors sell direct without retail stores.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-body-sm">
          <span className="rounded-full border border-border px-2.5 py-0.5 capitalize">
            {assort.focusStyle} ({draft.range.length}/3 goods)
          </span>
          <span className="rounded-full border border-border px-2.5 py-0.5">
            {rules.name} ({rules.reach === "country" ? "National" : "State"})
          </span>
          {data?.scope && data.scope.runningCostDelta !== 0 && (
            <span className="rounded-full border border-border px-2.5 py-0.5">
              Scope: {data.scope.runningCostDelta > 0 ? "+" : ""}
              {Math.round(data.scope.runningCostDelta * 100)}% ({data.scope.distinctSectorTypes}{" "}
              sectors)
            </span>
          )}
        </div>
      </div>

      {status && (
        <p
          role="status"
          className={`text-body-sm ${status.tone === "err" ? "text-danger" : "text-success"}`}
        >
          {status.text}
        </p>
      )}

      {loading ? (
        <p className="text-body-sm text-muted">Loading retail settings...</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-body-sm font-medium">Quick playbooks (optional presets)</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {RETAIL_SITE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={saving}
                  onClick={() => applyPreset(preset.id)}
                  className="rounded-lg border border-border bg-background p-2.5 text-left transition-colors hover:border-foreground disabled:opacity-60"
                >
                  <div className="text-body-sm font-semibold">{preset.label}</div>
                  <div className="mt-0.5 text-body-sm text-muted">{preset.tagline}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium">1. Consumer goods carried</span>
              <span className="text-body-sm text-muted">
                {assort.focusStyle === "specialist"
                  ? "Specialist: +28% quality, strong markup power, -20% spoilage"
                  : assort.focusStyle === "focused"
                    ? "Focused: +14% quality, balanced margins and traffic"
                    : "Generalist: max one-stop traffic and loss-leader pull, thinner margins"}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {STORE_GOODS.map((good) => {
                const checked = draft.range.includes(good);
                return (
                  <label
                    key={good}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-body-sm ${
                      checked
                        ? "border-primary bg-background font-medium"
                        : "border-border text-muted"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={saving || (checked && draft.range.length === 1)}
                      onChange={() => toggleGood(good)}
                    />
                    {GOOD_LABELS[good]}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium">2. Pricing strategy</span>
              <span className="text-body-sm text-muted">Recommended: Auto (Optimal)</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: "auto" as const,
                    title: "Auto (Optimal)",
                    sub: "Updates markups automatically for format, focus, and rivals",
                  },
                  {
                    id: "volume_leader" as const,
                    title: "Volume & Loss Leader",
                    sub: canLossLeader
                      ? "Auto 8% featured -22% food promo to pull one-stop shoppers"
                      : "Select at least 2 goods to cross-sell",
                  },
                  {
                    id: "manual" as const,
                    title: "Manual",
                    sub: "Set blanket markup, cost basis, and promos yourself",
                  },
                ] as const
              ).map((m) => {
                const active = draft.pricingMode === m.id;
                const disabled = saving || (m.id === "volume_leader" && !canLossLeader);
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => selectPricingMode(m.id)}
                    className={`rounded-lg border p-2.5 text-left transition-colors ${
                      active ? "border-primary bg-background ring-1 ring-primary" : "border-border"
                    } ${disabled ? "cursor-not-allowed opacity-50" : "hover:border-foreground"}`}
                  >
                    <div className="text-body-sm font-semibold">{m.title}</div>
                    <div className="mt-0.5 text-body-sm text-muted">{m.sub}</div>
                  </button>
                );
              })}
            </div>

            {draft.pricingMode === "manual" && (
              <div className="space-y-3 rounded-lg border border-border bg-background p-3 text-body-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">Manual pricing controls</span>
                  <div className="flex gap-1">
                    {(["average_cost", "replacement_cost"] as const).map((basis) => (
                      <button
                        key={basis}
                        type="button"
                        onClick={() => setDraft({ ...draft, basis })}
                        className={`rounded border px-2 py-0.5 ${
                          draft.basis === basis
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border"
                        }`}
                      >
                        {basis === "average_cost" ? "Average cost" : "Replacement cost"}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="block">
                  Blanket markup: <strong>{Math.round(draft.blanketMarkup * 100)}%</strong>
                  <input
                    type="range"
                    min={0}
                    max={0.5}
                    step={0.01}
                    value={draft.blanketMarkup}
                    onChange={(e) => setDraft({ ...draft, blanketMarkup: Number(e.target.value) })}
                    className="mt-1 w-full"
                  />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2">
                    <span>Featured loss leader</span>
                    <select
                      value={draft.lossLeader?.good ?? ""}
                      onChange={(e) => {
                        const good = e.target.value as StoreGood | "";
                        setDraft({
                          ...draft,
                          lossLeader: good
                            ? {
                                good,
                                markup: draft.lossLeader?.markup ?? -0.22,
                                featuredShare:
                                  draft.lossLeader?.featuredShare ?? FEATURED_SHARE_DEFAULT,
                              }
                            : undefined,
                        });
                      }}
                      className="rounded border border-border bg-surface px-2 py-1"
                    >
                      <option value="">None</option>
                      {draft.range.map((g) => (
                        <option key={g} value={g}>
                          {GOOD_LABELS[g]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void saveConfig({
                        pricingMode: "manual",
                        basis: draft.basis,
                        blanketMarkup: draft.blanketMarkup,
                        overrides: draft.overrides,
                        lossLeader: draft.lossLeader ?? null,
                      })
                    }
                    className="rounded-md bg-primary px-3 py-1 font-medium text-primary-foreground"
                  >
                    {saving ? "Saving..." : "Save manual pricing"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <details className="rounded-lg border border-border bg-background">
            <summary className="cursor-pointer px-3 py-2 text-body-sm font-medium">
              Advanced: Stock cover & corporate scope (
              {draft.autoInventory ? "Auto stock" : "Custom stock"})
            </summary>
            <div className="space-y-2.5 border-t border-border p-3 text-body-sm">
              <label className="flex items-center justify-between gap-2">
                <span>Auto stock cover (caps perishable Food at {PERISHABLE_AUTO_COVER_CAP}t)</span>
                <input
                  type="checkbox"
                  checked={draft.autoInventory}
                  onChange={(e) => {
                    const autoInventory = e.target.checked;
                    setDraft({ ...draft, autoInventory });
                    void saveConfig({ autoInventory });
                  }}
                />
              </label>
              {!draft.autoInventory && (
                <div className="space-y-2">
                  <label className="block">
                    Target stock cover:{" "}
                    <strong>{draft.targetCoverTurns ?? rules.defaultCoverTurns} turns</strong> (max{" "}
                    {rules.shelfTurns}t)
                    <input
                      type="range"
                      min={1}
                      max={rules.shelfTurns}
                      step={0.5}
                      value={draft.targetCoverTurns ?? rules.defaultCoverTurns}
                      onChange={(e) =>
                        setDraft({ ...draft, targetCoverTurns: Number(e.target.value) })
                      }
                      className="mt-1 w-full"
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={draft.opportunisticBuying}
                        onChange={(e) =>
                          setDraft({ ...draft, opportunisticBuying: e.target.checked })
                        }
                      />
                      Opportunistic buying when wholesale dips
                    </label>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void saveConfig({
                          autoInventory: false,
                          targetCoverTurns: draft.targetCoverTurns ?? rules.defaultCoverTurns,
                          opportunisticBuying: draft.opportunisticBuying,
                        })
                      }
                      className="rounded border border-border px-2.5 py-1 font-medium"
                    >
                      Save stock policy
                    </button>
                  </div>
                </div>
              )}
              {data?.scope && (
                <p className="text-muted">
                  Corporation scope: {data.scope.distinctSectorTypes} active sector types (1 sector
                  gets -12% focus credit, 2 sectors pay 0%, each extra off-focus sector adds +4.5%
                  up to +45%). Multi-state chain scale: {data.chain.stateCount}{" "}
                  {data.chain.stateCount === 1 ? "state" : "states"}.
                </p>
              )}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
