"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { stanceMessageKey } from "@/components/uk/DevolutionDesireReadout";
import type { DevolutionPolicy } from "@/lib/db/types/governorOfficeState";
import {
  DEVOLUTION_POLICY_CHANGE_AP_COST,
  westminsterStanceCooldownRemaining,
} from "@/lib/governorOffice/devolution/rules";
import {
  CONCESSION_PRESETS,
  type SovereigntyConcession,
  type SovereigntyConcessionKind,
} from "@/lib/governorOffice/devolution/concessions";
import { getSovereigntyGovernmentNames } from "@/lib/referendum/rules/sovereigntyRegions";
import { toneText } from "@/lib/ui/tone";

interface SovereigntyBid {
  regionId: string;
  label: string;
  memberRegionIds: string[];
  desire: number;
}

interface Stance {
  policy: DevolutionPolicy;
  changedAtTurn?: number;
}

interface Dashboard {
  countryId: string;
  entries: SovereigntyBid[];
  currentTurn: number;
  canManage: boolean;
  actions: number;
  stances: Record<string, Stance>;
  concessions?: SovereigntyConcession[];
  consecutiveDeclines?: Record<string, number>;
  sovereigntyUnrest?: Record<string, number>;
}

const POLICIES: DevolutionPolicy[] = ["anti", "pro", "independence"];

function formatDesire(value: number): string {
  return value.toFixed(1);
}

/**
 * The head of government's public stance on each independence bid their
 * country hosts. The stance feeds the desire drift the governor's Sovereignty
 * tab shows, and costs national office AP to change.
 */
export function WhiteHouseSovereigntyTab({ countryId }: { countryId: string }) {
  const t = useTranslations("nav.devolution");
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, DevolutionPolicy>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  async function postConcession(
    bid: SovereigntyBid,
    payload:
      | { action: "offer_concession"; kind: SovereigntyConcessionKind }
      | { action: "revoke_concession"; concessionId: string }
  ) {
    if (!data || saving) return;
    setSaving(bid.regionId);
    setError(null);
    setSaved(null);
    try {
      const response = await fetch(`/api/country/${countryId.toLowerCase()}/executive/devolution`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateId: bid.regionId, ...payload }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error ?? t("stanceSaveError"));
      setLoading(true);
      setReload((value) => value + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("stanceSaveError"));
    } finally {
      setSaving(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/country/${countryId.toLowerCase()}/executive/devolution`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(t("stanceLoadError"));
        const result: Dashboard = await response.json();
        if (!controller.signal.aborted) {
          setData(result);
          setError(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(t("stanceLoadError"));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [countryId, reload, t]);

  async function save(bid: SovereigntyBid) {
    if (!data) return;
    const current = data.stances[bid.regionId]?.policy ?? "anti";
    const policy = drafts[bid.regionId] ?? current;
    if (policy === current || saving) return;
    const governments = getSovereigntyGovernmentNames(bid.regionId);
    if (
      !window.confirm(
        t("confirmStance", {
          national: governments.national,
          region: bid.label,
          policy: t(stanceMessageKey(bid.regionId, policy)),
          cost: DEVOLUTION_POLICY_CHANGE_AP_COST,
        })
      )
    )
      return;
    setSaving(bid.regionId);
    setError(null);
    setSaved(null);
    try {
      const response = await fetch(`/api/country/${countryId.toLowerCase()}/executive/devolution`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateId: bid.regionId, policy }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? t("stanceSaveError"));
      setSaved(bid.regionId);
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[bid.regionId];
        return next;
      });
      setLoading(true);
      setReload((value) => value + 1);
    } catch (caught) {
      setData(null);
      setError(caught instanceof Error ? caught.message : t("stanceSaveError"));
    } finally {
      setSaving(null);
    }
  }

  if (loading) {
    return (
      <p role="status" className="text-body text-muted">
        {t("loading")}
      </p>
    );
  }

  if (error && !data) {
    return (
      <div role="alert" className="text-body text-error">
        {error}{" "}
        <button
          type="button"
          className="underline"
          onClick={() => {
            setLoading(true);
            setReload((value) => value + 1);
          }}
        >
          {t("retry")}
        </button>
      </div>
    );
  }

  if (!data || data.entries.length === 0) {
    return <p className="text-body text-muted">{t("stanceNone")}</p>;
  }

  return (
    <div className="space-y-6">
      <p className="text-body text-muted">{t("stanceActions", { value: data.actions })}</p>
      {data.entries.map((bid) => {
        const governments = getSovereigntyGovernmentNames(bid.regionId);
        const stance = data.stances[bid.regionId];
        const current = stance?.policy ?? "anti";
        const draft = drafts[bid.regionId] ?? current;
        const remaining = westminsterStanceCooldownRemaining({
          changedAtTurn: stance?.changedAtTurn,
          currentTurn: data.currentTurn,
          government: null,
        });
        const canSave =
          data.canManage &&
          remaining === 0 &&
          data.actions >= DEVOLUTION_POLICY_CHANGE_AP_COST &&
          draft !== current &&
          saving == null;
        return (
          <section
            key={bid.regionId}
            className="space-y-3 rounded-xl border border-card-border bg-card p-6"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-semibold">{bid.label}</h2>
              <span className="text-body tabular-nums text-muted">
                {t("sovereigntyDesire")} {formatDesire(bid.desire)}
              </span>
            </div>
            {bid.memberRegionIds.length > 1 && (
              <p className="text-body-sm text-muted">
                {t("stanceBloc", { count: bid.memberRegionIds.length })}
              </p>
            )}
            <p className="text-body-sm text-muted">
              {t("stanceCurrent", {
                national: governments.national,
                policy: t(stanceMessageKey(bid.regionId, current)),
              })}
            </p>
            {data.canManage ? (
              <>
                <label className="sr-only" htmlFor={`stance-${bid.regionId}`}>
                  {t("sovereigntyNationalStance", governments)}
                </label>
                <select
                  id={`stance-${bid.regionId}`}
                  value={draft}
                  disabled={saving != null}
                  onChange={(event) =>
                    setDrafts((previous) => ({
                      ...previous,
                      [bid.regionId]: event.target.value as DevolutionPolicy,
                    }))
                  }
                  className="w-full rounded-lg border border-card-border bg-background p-2 text-body"
                >
                  {POLICIES.map((policy) => (
                    <option key={policy} value={policy}>
                      {t(stanceMessageKey(bid.regionId, policy))}
                    </option>
                  ))}
                </select>
                {remaining > 0 && (
                  <p className="text-body-sm text-muted">{t("cooldown", { turns: remaining })}</p>
                )}
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={() => save(bid)}
                  className="rounded-lg bg-primary px-4 py-2 text-body text-primary-foreground disabled:bg-card-border disabled:text-muted"
                >
                  {t(saving === bid.regionId ? "saving" : "stanceSave", governments)}
                </button>
                {saved === bid.regionId && (
                  <p role="status" className={`text-body ${toneText("gain")}`}>
                    {t("stanceSaved", governments)}
                  </p>
                )}
                <div className="space-y-2 border-t border-card-border pt-3">
                  <p className="text-body-sm font-medium text-foreground">
                    Government response concessions
                  </p>
                  {((data.consecutiveDeclines?.[bid.regionId] ?? 0) > 0 ||
                    (data.sovereigntyUnrest?.[bid.regionId] ?? 0) > 0) && (
                    <p className="text-body-sm text-muted">
                      Declines: {data.consecutiveDeclines?.[bid.regionId] ?? 0} | Unrest:{" "}
                      {data.sovereigntyUnrest?.[bid.regionId] ?? 0}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {(Object.keys(CONCESSION_PRESETS) as SovereigntyConcessionKind[]).map(
                      (kind) => (
                        <button
                          key={kind}
                          type="button"
                          disabled={
                            saving != null || data.actions < CONCESSION_PRESETS[kind].apCost
                          }
                          onClick={() => postConcession(bid, { action: "offer_concession", kind })}
                          className="rounded border border-card-border bg-background px-2.5 py-1 text-body-sm text-foreground disabled:text-muted"
                        >
                          {CONCESSION_PRESETS[kind].label} ({CONCESSION_PRESETS[kind].apCost} AP)
                        </button>
                      )
                    )}
                  </div>
                  {(data.concessions ?? [])
                    .filter((c) => c.regionId === bid.regionId && c.status === "active")
                    .map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-2 text-body-sm text-muted"
                      >
                        <span>
                          {CONCESSION_PRESETS[c.kind]?.label ?? c.kind} (expires T{c.expiresTurn})
                        </span>
                        <button
                          type="button"
                          disabled={saving != null}
                          onClick={() =>
                            postConcession(bid, {
                              action: "revoke_concession",
                              concessionId: c.id,
                            })
                          }
                          className="underline text-error"
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                </div>
              </>
            ) : (
              <p className="text-body-sm text-muted">
                {t("stanceReadOnly", {
                  national: governments.national,
                  decisionMaker: governments.decisionMaker,
                })}
              </p>
            )}
          </section>
        );
      })}
      {error && (
        <div role="alert" className="text-body text-error">
          {error}
        </div>
      )}
      <p className="text-body-sm text-muted">
        {t("stanceCost", { cost: DEVOLUTION_POLICY_CHANGE_AP_COST })}
      </p>
    </div>
  );
}
