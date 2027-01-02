"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { apiErrorText } from "@/lib/errors/catalog";
import type { CorporationDetail } from "./CorporationPageTypes";

/**
 * Parent-side settings for automatic subsidiary funding (suggestion 525):
 * a fixed amount per turn or a share of the parent's profit, with an
 * optional keep-out-of-debt top-up. The turn processor applies the saved
 * rule once per turn and caps it at the parent's available cash, so it can
 * never push the parent into debt.
 */
export function SubsidiaryAutoFundPanel({
  corporation,
  onChanged,
}: {
  corporation: CorporationDetail;
  onChanged: () => void;
}) {
  const t = useTranslations("corporations.subsidiaryAutoFund");
  const existing = corporation.parentAutoFund;
  const [enabled, setEnabled] = useState(existing?.enabled ?? false);
  const [mode, setMode] = useState<"fixed" | "profitShare">(existing?.mode ?? "fixed");
  const [fixedAmount, setFixedAmount] = useState(
    existing?.fixedAmount != null ? String(existing.fixedAmount) : ""
  );
  const [profitSharePct, setProfitSharePct] = useState(
    existing?.profitSharePct != null ? String(existing.profitSharePct) : ""
  );
  const [keepOutOfDebt, setKeepOutOfDebt] = useState(existing?.keepOutOfDebt ?? false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function save() {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(`/api/corporations/${corporation._id}/subsidiary/auto-fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled,
          mode,
          ...(mode === "fixed"
            ? { fixedAmount: Number(fixedAmount) }
            : { profitSharePct: Number(profitSharePct) }),
          keepOutOfDebt,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(apiErrorText(data, t("saveFailed")));
        return;
      }
      onChanged();
    } catch {
      setErr(t("saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const canSave =
    !busy &&
    (!enabled ||
      (mode === "fixed"
        ? Number.isFinite(Number(fixedAmount)) && Number(fixedAmount) >= 1
        : profitSharePct.trim() !== "" && Number.isFinite(Number(profitSharePct))));

  return (
    <div className="flex flex-col gap-2 border-t border-card-border pt-3">
      <p className="text-body-sm font-medium text-foreground">{t("title")}</p>
      <p className="text-body-sm text-muted">{t("intro")}</p>

      <label className="flex items-center gap-1.5 text-body-sm text-muted">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        {t("enable")}
      </label>

      {enabled && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-body-sm text-muted">{t("modeLabel")}</label>
              <select
                value={mode}
                onChange={(e) =>
                  setMode(e.target.value === "profitShare" ? "profitShare" : "fixed")
                }
                className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
              >
                <option value="fixed">{t("fixedMode")}</option>
                <option value="profitShare">{t("profitShareMode")}</option>
              </select>
            </div>
            {mode === "fixed" ? (
              <div className="flex flex-col gap-1">
                <label className="text-body-sm text-muted">{t("fixedAmountLabel")}</label>
                <input
                  type="number"
                  min={1}
                  value={fixedAmount}
                  onChange={(e) => setFixedAmount(e.target.value)}
                  className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-1">
                <label className="text-body-sm text-muted">{t("profitShareLabel")}</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={profitSharePct}
                  onChange={(e) => setProfitSharePct(e.target.value)}
                  className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-right font-mono text-body-sm text-foreground focus:border-foreground focus:outline-none"
                />
                <span className="text-body-sm text-muted">{t("profitHint")}</span>
              </div>
            )}
          </div>

          <label className="flex items-center gap-1.5 text-body-sm text-muted">
            <input
              type="checkbox"
              checked={keepOutOfDebt}
              onChange={(e) => setKeepOutOfDebt(e.target.checked)}
            />
            {t("keepOutOfDebtLabel")}
          </label>
          <p className="text-body-sm text-muted">{t("keepOutOfDebtHint")}</p>
        </>
      )}

      {existing?.lastApplied ? (
        <p className="text-body-sm text-muted">
          {t("lastApplied", { turn: existing.lastApplied.turn })}
        </p>
      ) : (
        <p className="text-body-sm text-muted">{t("neverApplied")}</p>
      )}

      <button
        type="button"
        disabled={!canSave}
        onClick={save}
        className="inline-flex h-7 w-fit items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? t("saving") : t("save")}
      </button>

      {err && <p className="text-body-sm text-error">{err}</p>}
    </div>
  );
}
