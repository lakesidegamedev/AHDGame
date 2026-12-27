"use client";

import { InlineError } from "@/components/ui/InlineError";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useTranslations, useLocale } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import { ProfileMessageButton } from "./ProfileMessageButton";
import { apiErrorText } from "@/lib/errors/catalog";

// ─── Types ───────────────────────────────────────────────────────────────────

type Tab = "actions" | "funds" | "mail";

interface InfluenceInfo {
  canInfluence: boolean;
  multiplier: number;
  myActions: number;
  myFunds: number;
  myHomeState: string;
  targetHomeState: string;
  targetInfluence: number;
  targetFavorability: number;
  myInfamy: number;
  attackFailureChance: number;
  targetMediaSustainedAtCap: boolean;
  supportFundsCostAnchor: number;
  supportActionCost: number;
  attackFundsCostAnchor: number;
  attackActionCost: number;
  barnstormFundsCostAnchor: number;
  barnstormActionCost: number;
}

interface InteractCardProps {
  targetId: string;
  targetName: string;
  targetInfluence: number;
  myFunds: number; // viewer's campaign funds for the transfer tab
  myCash: number; // viewer's cash on hand for the wire tab
  canInfluence: boolean;
}

// ─── Inline bar ──────────────────────────────────────────────────────────────

function StatBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="grid grid-cols-[100px_1fr_52px] items-center gap-3">
      <span className="text-body-sm text-muted">{label}</span>
      <div className="h-1 w-full overflow-hidden bg-card-border/60">
        <div
          className="h-full bg-foreground/60"
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <span className="text-right text-body-sm font-semibold tabular-nums text-foreground">
        {value.toFixed(1)}%
      </span>
    </div>
  );
}

// ─── Actions tab ─────────────────────────────────────────────────────────────

function ActionsTab({
  targetId,
  initialInfluence,
}: {
  targetId: string;
  targetName: string;
  initialInfluence: number;
}) {
  const t = useTranslations("profile.interact");
  const { formatAmount } = useCurrency();
  const [info, setInfo] = useState<InfluenceInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [flash, setFlash] = useState<"raise" | "lower" | "barnstorm" | "failed" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [influence, setInfluence] = useState(initialInfluence);
  const [favorability, setFavorability] = useState(50);

  const fetchInfo = useCallback(async () => {
    try {
      const res = await fetch(`/api/characters/${targetId}/influence`);
      if (res.ok) {
        const data = await res.json();
        setInfo(data);
        setInfluence(data.targetInfluence);
        setFavorability(data.targetFavorability);
      }
    } finally {
      setLoading(false);
    }
  }, [targetId]);

  useEffect(() => {
    fetchInfo();
  }, [fetchInfo]);

  const execute = async (action: "raise" | "lower" | "barnstorm") => {
    if (!info || executing) return;
    setExecuting(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/characters/${targetId}/influence`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (res.ok) {
        setInfluence(data.newTargetInfluence);
        setFavorability(data.newTargetFavorability);
        await fetchInfo();
        setFlash(data.attackFailed ? "failed" : action);
        setTimeout(() => setFlash(null), 1500);
      } else {
        setActionError(apiErrorText(data, t("actionFailed")));
      }
    } finally {
      setExecuting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3 animate-pulse">
        <div className="h-3 bg-card-elevated rounded w-2/3" />
        <div className="h-3 bg-card-elevated rounded w-1/2" />
        <div className="h-8 bg-card-elevated rounded" />
      </div>
    );
  }

  if (!info) return <p className="text-body-sm text-muted">{t("loadError")}</p>;

  const canSupport =
    info.myActions >= info.supportActionCost && info.myFunds >= info.supportFundsCostAnchor;
  const canAttack =
    info.myActions >= info.attackActionCost && info.myFunds >= info.attackFundsCostAnchor;
  const favorabilityMaxed = favorability >= 100;
  const favorabilityFloored = favorability <= 0;
  const influenceMaxed = influence >= 100;
  const canBarnstorm =
    info.myActions >= info.barnstormActionCost &&
    info.myFunds >= info.barnstormFundsCostAnchor &&
    !influenceMaxed;
  const minAvailableActionCost = Math.min(
    favorabilityMaxed ? Number.POSITIVE_INFINITY : info.supportActionCost,
    favorabilityFloored ? Number.POSITIVE_INFINITY : info.attackActionCost,
    influenceMaxed ? Number.POSITIVE_INFINITY : info.barnstormActionCost
  );
  const sameState = info.myHomeState === info.targetHomeState;

  const locationLabel =
    info.multiplier === 1.0
      ? t("sameState")
      : info.multiplier === 1.25
        ? t("neighboringState")
        : t("distantState");

  const btnBase =
    "flex flex-col items-center gap-0.5 rounded-md border px-3 py-2.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <div className="space-y-4">
      {/* Target stats */}
      <div className="space-y-2.5">
        <StatBar label={t("influence")} value={influence} />
        <StatBar label={t("favorability")} value={favorability} />
      </div>

      {/* Resources & location */}
      <div className="space-y-1 border-y border-card-border/60 py-2 text-body-sm">
        <div className="flex justify-between text-muted">
          <span>{t("location")}</span>
          <span className="text-foreground">
            {locationLabel} · {t("actionCost", { count: info.supportActionCost })}
          </span>
        </div>
        <div className="flex justify-between text-muted">
          <span>{t("yourResources")}</span>
          <span className="text-foreground tabular-nums">
            {t("actionsCount", { count: info.myActions })} · {formatAmount(info.myFunds)}
          </span>
        </div>
      </div>

      {/* Support / Attack */}
      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => execute("raise")}
          disabled={!canSupport || favorabilityMaxed || executing || flash !== null}
          title={
            favorabilityMaxed && info.targetMediaSustainedAtCap
              ? t("supportTitleMediaCap")
              : favorabilityMaxed
                ? t("supportTitleMaxed")
                : undefined
          }
          className={`${btnBase} ${flash === "raise" ? "border-success" : "border-card-border"}`}
        >
          <span>{flash === "raise" ? t("supported") : t("support")}</span>
          <span
            className={`text-body-sm font-normal ${favorabilityMaxed ? "text-muted" : "text-success"}`}
          >
            {favorabilityMaxed
              ? info.targetMediaSustainedAtCap
                ? t("pinnedByMedia")
                : t("maxed")
              : t("boostCost", {
                  effect: t("plusFav"),
                  actions: info.supportActionCost,
                  amount: formatAmount(info.supportFundsCostAnchor),
                })}
          </span>
        </button>

        <button
          onClick={() => execute("lower")}
          disabled={!canAttack || favorabilityFloored || executing || flash !== null}
          className={`${btnBase} ${
            flash === "failed"
              ? "border-warning"
              : flash === "lower"
                ? "border-error"
                : "border-card-border"
          }`}
        >
          {flash === "failed" ? (
            <>
              <span>{t("blocked")}</span>
              <span className="text-body-sm font-normal text-warning">{t("infamyBlocked")}</span>
            </>
          ) : (
            <>
              <span>{flash === "lower" ? t("attacked") : t("attack")}</span>
              <span
                className={`text-body-sm font-normal ${favorabilityFloored ? "text-muted" : "text-error"}`}
              >
                {favorabilityFloored
                  ? t("atFloor")
                  : t("boostCost", {
                      effect:
                        info.attackFailureChance > 0
                          ? t("attackEffectWithFail", { pct: Math.round(info.attackFailureChance) })
                          : t("attackEffect"),
                      actions: info.attackActionCost,
                      amount: formatAmount(info.attackFundsCostAnchor),
                    })}
              </span>
            </>
          )}
        </button>
      </div>

      {/* Barnstorm */}
      <button
        onClick={() => execute("barnstorm")}
        disabled={!canBarnstorm || executing || flash !== null}
        className={`w-full ${btnBase} ${
          flash === "barnstorm" ? "border-foreground" : "border-card-border"
        }`}
      >
        <span>{flash === "barnstorm" ? t("barnstormed") : t("barnstorm")}</span>
        <span className="text-body-sm font-normal text-muted">
          {influenceMaxed
            ? t("influenceMaxed")
            : t("barnstormEffect", {
                gain: sameState ? "+2%" : "+1%",
                actions: info.barnstormActionCost,
                amount: formatAmount(info.barnstormFundsCostAnchor),
              })}
        </span>
      </button>

      {info.myActions < minAvailableActionCost && (
        <p className="text-center text-body-sm text-error">{t("notEnoughActions")}</p>
      )}
      <InlineError error={actionError} className="text-center text-body-sm text-error" />
    </div>
  );
}

// ─── Funds tab ────────────────────────────────────────────────────────────────

function FundsTab({
  targetId,
  targetName,
  myFunds,
  myCash,
}: {
  targetId: string;
  targetName: string;
  myFunds: number;
  myCash: number;
}) {
  const t = useTranslations("profile.interact");
  const locale = useLocale();
  const { inputSymbol } = useCurrency();
  const [mode, setMode] = useState<"campaign" | "cash">("campaign");
  // Input value is in the sender's LOCAL home currency (matches the input symbol).
  const [displayAmount, setDisplayAmount] = useState(10_000);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Balances and the amount input are all in the sender's LOCAL home currency.
  const availableLocal = mode === "campaign" ? myFunds : myCash;
  const maxDisplayTransfer = useMemo(() => Math.max(0, availableLocal), [availableLocal]);

  const switchMode = (next: "campaign" | "cash") => {
    setMode(next);
    setMessage(null);
    setError(null);
    setDisplayAmount(10_000);
  };

  const submit = async () => {
    setError(null);
    setMessage(null);
    // Both /transfer (campaign funds) and /wire (cash on hand) accept amounts in
    // the sender's LOCAL home currency — pass the typed amount through unchanged.
    const amount = Math.round(displayAmount);
    if (!amount || amount <= 0) {
      setError(t("enterValidAmount"));
      return;
    }
    setSubmitting(true);
    try {
      const endpoint =
        mode === "campaign"
          ? `/api/characters/${targetId}/transfer`
          : `/api/characters/${targetId}/wire`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorText(data, t("transferFailed")));
        return;
      }
      // Both routes echo back the amount they applied, already in local units.
      const successText = t("sent", {
        amount: `${inputSymbol}${Number(data.amount ?? amount).toLocaleString(locale)}`,
        name: targetName,
      });
      setMessage(successText);
    } catch {
      setError(t("transferFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  const modeBtn = (m: "campaign" | "cash", _label: string) =>
    `flex-1 rounded px-2 py-1 text-body-sm font-medium transition-colors ${
      mode === m ? "bg-card-elevated text-foreground" : "text-muted hover:text-foreground"
    }`;

  return (
    <div className="space-y-3">
      {/* Campaign / Cash toggle */}
      <div className="inline-flex w-full rounded-md border border-card-border p-0.5">
        <button
          type="button"
          className={modeBtn("campaign", "Campaign")}
          onClick={() => switchMode("campaign")}
        >
          {t("modeCampaign")}
        </button>
        <button
          type="button"
          className={modeBtn("cash", "Cash")}
          onClick={() => switchMode("cash")}
        >
          {t("modeCash")}
        </button>
      </div>

      <div className="flex justify-between border-y border-card-border/60 py-2 text-body-sm text-muted">
        <span>{mode === "campaign" ? t("yourCampaignFunds") : t("yourCashOnHand")}</span>
        <span className="font-semibold text-foreground tabular-nums">
          {inputSymbol}
          {Math.round(availableLocal).toLocaleString(locale)}
        </span>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="interact-transfer-amount" className="text-body-sm text-muted">
          {t("amountLabel", { symbol: inputSymbol })}
        </label>
        <input
          id="interact-transfer-amount"
          type="number"
          min={0}
          max={maxDisplayTransfer}
          step={1}
          value={displayAmount}
          onChange={(e) => setDisplayAmount(Number(e.target.value))}
          className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-body text-foreground focus:border-foreground/40 focus:outline-none"
        />
      </div>

      <button
        type="button"
        onClick={submit}
        disabled={submitting || displayAmount <= 0 || displayAmount > maxDisplayTransfer}
        className="w-full rounded-md bg-primary px-3 py-2 text-body font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
      >
        {submitting
          ? t("sending")
          : t("send", {
              amount: `${inputSymbol}${Math.round(Math.max(0, displayAmount || 0)).toLocaleString(locale)}`,
            })}
      </button>

      {message && <p className="text-body-sm text-foreground">{message}</p>}
      <InlineError error={error} className="text-body-sm text-error" />
    </div>
  );
}

// ─── Mail tab ─────────────────────────────────────────────────────────────────

function MailTab({
  toCharacterId,
  toCharacterName,
}: {
  toCharacterId: string;
  toCharacterName: string;
}) {
  const t = useTranslations("profile.interact");
  return (
    <ProfileMessageButton
      toCharacterId={toCharacterId}
      toCharacterName={toCharacterName}
      className="w-full rounded-md bg-primary px-3 py-2.5 text-body font-medium text-primary-foreground transition-colors hover:bg-primary/90"
      label={t("composeMail", { name: toCharacterName })}
    />
  );
}

// ─── InteractCard ─────────────────────────────────────────────────────────────

export function InteractCard({
  targetId,
  targetName,
  targetInfluence,
  myFunds,
  myCash,
  canInfluence,
}: InteractCardProps) {
  const t = useTranslations("profile.interact");
  const [tab, setTab] = useState<Tab>("actions");

  const tabClass = (active: boolean) =>
    `shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 text-body-sm font-medium transition-colors ${
      active
        ? "border-primary text-foreground"
        : "border-transparent text-muted hover:border-card-border hover:text-foreground"
    }`;

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-card-border">
        <h2 className="pb-2 text-body-lg font-semibold text-foreground">{t("title")}</h2>
        <div className="flex gap-1" role="tablist" aria-label={t("tablistAria")}>
          {canInfluence && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === "actions"}
              className={tabClass(tab === "actions")}
              onClick={() => setTab("actions")}
            >
              {t("tabActions")}
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={tab === "funds"}
            className={tabClass(tab === "funds")}
            onClick={() => setTab("funds")}
          >
            {t("tabFunds")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "mail"}
            className={tabClass(tab === "mail")}
            onClick={() => setTab("mail")}
          >
            {t("tabMail")}
          </button>
        </div>
      </div>

      {tab === "actions" && canInfluence && (
        <ActionsTab
          targetId={targetId}
          targetName={targetName}
          initialInfluence={targetInfluence}
        />
      )}

      {tab === "funds" && (
        <FundsTab targetId={targetId} targetName={targetName} myFunds={myFunds} myCash={myCash} />
      )}

      {tab === "mail" && <MailTab toCharacterId={targetId} toCharacterName={targetName} />}
    </div>
  );
}
