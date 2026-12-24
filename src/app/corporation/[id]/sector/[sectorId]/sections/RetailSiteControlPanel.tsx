"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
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
  type RetailSitePreset,
} from "@/lib/stores/rules/stock/sectorConfig";
import { PERISHABLE_AUTO_COVER_CAP, strategyRules } from "@/lib/stores/rules/stock/strategies";
import { STORE_GOODS, type StoreGood } from "@/lib/stores/rules/stock/types";

const GOOD_KEY: Record<StoreGood, "goodFood" | "goodConsumerGoods" | "goodElectronics"> = {
  food: "goodFood",
  consumer_goods: "goodConsumerGoods",
  electronics: "goodElectronics",
};

const PRESET_KEYS: Record<
  RetailSitePreset["id"],
  {
    label:
      | "presetSpecialistGrocerLabel"
      | "presetDiscountChainLabel"
      | "presetOneStopSuperstoreLabel"
      | "presetNationalEcommerceLabel";
    tagline:
      | "presetSpecialistGrocerTagline"
      | "presetDiscountChainTagline"
      | "presetOneStopSuperstoreTagline"
      | "presetNationalEcommerceTagline";
  }
> = {
  specialist_grocer: {
    label: "presetSpecialistGrocerLabel",
    tagline: "presetSpecialistGrocerTagline",
  },
  discount_chain: {
    label: "presetDiscountChainLabel",
    tagline: "presetDiscountChainTagline",
  },
  one_stop_superstore: {
    label: "presetOneStopSuperstoreLabel",
    tagline: "presetOneStopSuperstoreTagline",
  },
  national_ecommerce: {
    label: "presetNationalEcommerceLabel",
    tagline: "presetNationalEcommerceTagline",
  },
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
  const t = useTranslations("corporations.retailSite");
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
          setStatus({ tone: "err", text: t("loadError") });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [corpId, sectorId, isCeo, t]);

  if (!isCeo) return null;

  const rules = strategyRules(draft.strategyId);
  const assort = assortmentProfile(draft.range.length);
  const canLossLeader = draft.range.length >= 2;
  const focusLabel =
    assort.focusStyle === "specialist"
      ? t("focusSpecialist")
      : assort.focusStyle === "focused"
        ? t("focusFocused")
        : t("focusGeneralist");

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
        setStatus({ tone: "err", text: json.error ?? t("saveError") });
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
      setStatus({ tone: "ok", text: notice ?? t("saveSuccess") });
      onSaved?.();
    } catch {
      setStatus({ tone: "err", text: t("saveNetworkError") });
    } finally {
      setSaving(false);
    }
  }

  function applyPreset(presetId: RetailSitePreset["id"]) {
    const preset = RETAIL_SITE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const resolved = resolveRetailSectorConfig(draft.strategyId, preset.config);
    setDraft(resolved);
    void saveConfig(preset.config, t("presetApplied", { preset: t(PRESET_KEYS[preset.id].label) }));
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

  const scopeSignedPct = data?.scope
    ? `${data.scope.runningCostDelta > 0 ? "+" : ""}${Math.round(data.scope.runningCostDelta * 100)}`
    : "";

  return (
    <section
      aria-labelledby="retail-ceo-controls-heading"
      className="mb-6 space-y-4 rounded-xl border border-card-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="retail-ceo-controls-heading" className="text-body-lg font-semibold">
            {t("heading")}
          </h2>
          <p className="mt-0.5 text-body-sm text-muted">{t("consumerOnlyNotice")}</p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-body-sm">
          <span className="rounded-full border border-card-border px-2.5 py-0.5">
            {t("badgeGoodsCount", { focus: focusLabel, count: draft.range.length })}
          </span>
          <span className="rounded-full border border-card-border px-2.5 py-0.5">
            {t("badgeFormatReach", {
              format: rules.name,
              reach: rules.reach === "country" ? t("reachNational") : t("reachState"),
            })}
          </span>
          {data?.scope && data.scope.runningCostDelta !== 0 && (
            <span className="rounded-full border border-card-border px-2.5 py-0.5">
              {t("badgeScope", {
                signedPct: scopeSignedPct,
                count: data.scope.distinctSectorTypes,
              })}
            </span>
          )}
        </div>
      </div>

      {status && (
        <p
          role="status"
          className={`text-body-sm ${status.tone === "err" ? "text-error" : "text-success"}`}
        >
          {status.text}
        </p>
      )}

      {loading ? (
        <p className="text-body-sm text-muted">{t("loading")}</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-body-sm font-medium">{t("playbooksTitle")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {RETAIL_SITE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={saving}
                  onClick={() => applyPreset(preset.id)}
                  className="rounded-lg border border-card-border bg-background p-2.5 text-left transition-colors hover:border-foreground disabled:opacity-60"
                >
                  <div className="text-body-sm font-semibold">
                    {t(PRESET_KEYS[preset.id].label)}
                  </div>
                  <div className="mt-0.5 text-body-sm text-muted">
                    {t(PRESET_KEYS[preset.id].tagline)}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium">{t("stepGoodsTitle")}</span>
              <span className="text-body-sm text-muted">
                {assort.focusStyle === "specialist"
                  ? t("focusSummarySpecialist")
                  : assort.focusStyle === "focused"
                    ? t("focusSummaryFocused")
                    : t("focusSummaryGeneralist")}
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
                        : "border-card-border text-muted"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={saving || (checked && draft.range.length === 1)}
                      onChange={() => toggleGood(good)}
                    />
                    {t(GOOD_KEY[good])}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium">{t("stepPricingTitle")}</span>
              <span className="text-body-sm text-muted">{t("recommendedAuto")}</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  {
                    id: "auto" as const,
                    title: t("pricingAutoTitle"),
                    sub: t("pricingAutoSub"),
                  },
                  {
                    id: "volume_leader" as const,
                    title: t("pricingVolumeTitle"),
                    sub: canLossLeader
                      ? t("pricingVolumeSubEnabled")
                      : t("pricingVolumeSubDisabled"),
                  },
                  {
                    id: "manual" as const,
                    title: t("pricingManualTitle"),
                    sub: t("pricingManualSub"),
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
                      active
                        ? "border-primary bg-background ring-1 ring-primary"
                        : "border-card-border"
                    } ${disabled ? "cursor-not-allowed opacity-50" : "hover:border-foreground"}`}
                  >
                    <div className="text-body-sm font-semibold">{m.title}</div>
                    <div className="mt-0.5 text-body-sm text-muted">{m.sub}</div>
                  </button>
                );
              })}
            </div>

            {draft.pricingMode === "manual" && (
              <div className="space-y-3 rounded-lg border border-card-border bg-background p-3 text-body-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{t("manualControlsTitle")}</span>
                  <div className="flex gap-1">
                    {(["average_cost", "replacement_cost"] as const).map((basis) => (
                      <button
                        key={basis}
                        type="button"
                        onClick={() => setDraft({ ...draft, basis })}
                        className={`rounded border px-2 py-0.5 ${
                          draft.basis === basis
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-card-border"
                        }`}
                      >
                        {basis === "average_cost"
                          ? t("basisAverageCost")
                          : t("basisReplacementCost")}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="block">
                  {t("blanketMarkupLabel")}{" "}
                  <strong>{Math.round(draft.blanketMarkup * 100)}%</strong>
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
                    <span>{t("featuredLossLeaderLabel")}</span>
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
                      className="rounded border border-card-border bg-card px-2 py-1"
                    >
                      <option value="">{t("lossLeaderNone")}</option>
                      {draft.range.map((g) => (
                        <option key={g} value={g}>
                          {t(GOOD_KEY[g])}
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
                    {saving ? t("saving") : t("saveManualPricing")}
                  </button>
                </div>
              </div>
            )}
          </div>

          <details className="rounded-lg border border-card-border bg-background">
            <summary className="cursor-pointer px-3 py-2 text-body-sm font-medium">
              {t("advancedSummary", {
                mode: draft.autoInventory ? t("stockModeAuto") : t("stockModeCustom"),
              })}
            </summary>
            <div className="space-y-2.5 border-t border-card-border p-3 text-body-sm">
              <label className="flex items-center justify-between gap-2">
                <span>{t("autoStockCoverLabel", { turns: PERISHABLE_AUTO_COVER_CAP })}</span>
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
                    {t("targetCoverLabel")}{" "}
                    <strong>
                      {t("targetCoverValue", {
                        turns: draft.targetCoverTurns ?? rules.defaultCoverTurns,
                      })}
                    </strong>{" "}
                    {t("targetCoverMax", { maxTurns: rules.shelfTurns })}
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
                      {t("opportunisticBuyingLabel")}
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
                      className="rounded border border-card-border px-2.5 py-1 font-medium"
                    >
                      {t("saveStockPolicy")}
                    </button>
                  </div>
                </div>
              )}
              {data?.scope && (
                <p className="text-muted">
                  {t("scopeSummary", {
                    count: data.scope.distinctSectorTypes,
                    states: data.chain.stateCount,
                    stateWord: data.chain.stateCount === 1 ? t("stateSingular") : t("statePlural"),
                  })}
                </p>
              )}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
