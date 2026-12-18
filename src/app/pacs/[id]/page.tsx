"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Tooltip } from "@/components/ui";
import { PoliticalGroupLogo } from "@/components/pacs/PoliticalGroupLogo";
import { PacLeaderDeskTab } from "@/components/pacs/PacLeaderDeskTab";
import { PacLeadershipTab } from "@/components/pacs/PacLeadershipTab";
import { PacLedgerTab } from "@/components/pacs/PacLedgerTab";
import { PacOverviewTab } from "@/components/pacs/PacOverviewTab";
import {
  PAC_BTN_DANGER,
  PAC_BTN_PRIMARY,
  PAC_BTN_SECONDARY,
  PacSegmentedControl,
} from "@/components/pacs/PacUi";
import type {
  PacAdCandidateOption,
  PacAdStateOption,
  PacBillOption,
  PacGroupDetail,
} from "@/components/pacs/types";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  countryLabel,
  policyAreaLabel,
  politicalGroupKindDescription,
  politicalGroupKindLabel,
} from "@/lib/pacs/labels";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";

type DetailTab = "overview" | "leader" | "leadership" | "ledger";

export default function PacDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [detail, setDetail] = useState<PacGroupDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>("overview");
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);

  const [bills, setBills] = useState<PacBillOption[]>([]);
  const [adCandidates, setAdCandidates] = useState<PacAdCandidateOption[]>([]);
  const [adStates, setAdStates] = useState<PacAdStateOption[]>([]);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/pacs/${id}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) {
        setError(apiErrorText(json, "Could not load this political group."));
        return;
      }
      setError(null);
      setDetail(json as PacGroupDetail);
    } catch {
      setError("Could not load this political group.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/api/pacs/${id}`, { cache: "no-store" });
        const json = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          setError(apiErrorText(json, "Could not load this political group."));
          return;
        }
        setError(null);
        setDetail(json as PacGroupDetail);
      } catch {
        if (!cancelled) setError("Could not load this political group.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const isHead = Boolean(detail?.viewer?.isHead && detail?.rules.enabled);
  const effectiveTab: DetailTab = activeTab === "leader" && !isHead ? "overview" : activeTab;

  const loadHeadOptions = useCallback(async () => {
    if (!isHead) return;
    try {
      const [billsResponse, candidatesResponse] = await Promise.all([
        fetch(`/api/pacs/${id}/sway/bills`, { cache: "no-store" }),
        fetch(`/api/pacs/${id}/ads/options`, { cache: "no-store" }),
      ]);
      if (billsResponse.ok) {
        const json = (await billsResponse.json()) as { bills?: PacBillOption[] };
        setBills(json.bills ?? []);
      }
      if (candidatesResponse.ok) {
        const json = (await candidatesResponse.json()) as {
          candidates?: PacAdCandidateOption[];
          states?: PacAdStateOption[];
        };
        setAdCandidates(json.candidates ?? []);
        setAdStates(json.states ?? []);
      }
    } catch {
      // Secondary options remain empty on transient read failure.
    }
  }, [isHead, id]);

  useEffect(() => {
    if (!isHead) return;
    let cancelled = false;
    void (async () => {
      try {
        const [billsResponse, candidatesResponse] = await Promise.all([
          fetch(`/api/pacs/${id}/sway/bills`, { cache: "no-store" }),
          fetch(`/api/pacs/${id}/ads/options`, { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (billsResponse.ok) {
          const json = (await billsResponse.json()) as { bills?: PacBillOption[] };
          if (!cancelled) setBills(json.bills ?? []);
        }
        if (candidatesResponse.ok) {
          const json = (await candidatesResponse.json()) as {
            candidates?: PacAdCandidateOption[];
            states?: PacAdStateOption[];
          };
          if (!cancelled) {
            setAdCandidates(json.candidates ?? []);
            setAdStates(json.states ?? []);
          }
        }
      } catch {
        // Secondary options remain empty on transient read failure.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isHead, id]);

  async function postJson(path: string, method: string, body: unknown) {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json();
    if (!response.ok) throw new Error(apiErrorText(json, "Request failed."));
    return json;
  }

  async function runAction(successMessage: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      setNotice({ text: successMessage, tone: "ok" });
      await load();
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : "Request failed.",
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  }

  if (loading && !detail) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-6">
        <h1 className="text-heading font-semibold text-foreground">Political group</h1>
        <p className="text-body-sm text-muted">Loading political group...</p>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-6">
        <Link href="/pacs" className="text-body-sm font-medium text-primary-ink hover:underline">
          &larr; All political groups
        </Link>
        <p role="alert" className="text-body-sm text-error">
          {error ?? "Political group not found."}
        </p>
      </main>
    );
  }

  const { group, rules, viewer } = detail;
  const countryId = group.countryId;
  const headHref =
    group.headHref ?? (group.headCharacterId ? `/character/${group.headCharacterId}` : null);
  const kindLabel = politicalGroupKindLabel(group.kind);
  const kindDesc = politicalGroupKindDescription(group.kind);
  const focusLabel = policyAreaLabel(group.policyArea);

  const scrutinyTone =
    group.restricted || group.scrutiny >= rules.scrutinyThreshold
      ? "text-error"
      : group.scrutiny >= rules.scrutinyThreshold * 0.7
        ? "text-warning"
        : "text-foreground";

  const tabOptions: Array<{ value: DetailTab; label: string; count?: number }> = [
    { value: "overview", label: "Overview & funding" },
    ...(isHead ? [{ value: "leader" as const, label: "Leader desk" }] : []),
    { value: "leadership", label: "Leadership & members", count: detail.members.length },
    { value: "ledger", label: "Public ledger", count: detail.ledger.length },
  ];

  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
        <Link href="/pacs" className="font-medium text-primary-ink hover:underline">
          &larr; All political groups
        </Link>
        <span className="tabular-nums text-muted">
          {countryLabel(countryId)} · Turn {detail.currentTurn}
        </span>
      </div>

      <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <PoliticalGroupLogo
              name={group.name}
              kind={group.kind}
              policyArea={group.policyArea}
              sponsor={group.sponsor}
              countryId={countryId}
              size="md"
            />
            <div className="min-w-0">
              <h1 className="break-words text-heading font-semibold text-foreground">
                {group.name}
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-muted">
                <span className="inline-flex items-center">
                  <span>{kindLabel}</span>
                  <Tooltip content={kindDesc} label={`About ${kindLabel.toLowerCase()}`} />
                </span>
                <span>·</span>
                <span>{focusLabel}</span>
                {group.sponsor && (
                  <>
                    <span>·</span>
                    <span>
                      Sponsored by{" "}
                      <Link
                        href={group.sponsor.href}
                        className="font-medium text-primary-ink hover:underline"
                      >
                        {group.sponsor.name}
                      </Link>
                    </span>
                  </>
                )}
                <span>·</span>
                <span>
                  {headHref ? (
                    <>
                      Led by{" "}
                      <Link
                        href={headHref}
                        className="font-medium text-primary-ink hover:underline"
                      >
                        {group.headName ?? "Player"}
                      </Link>
                    </>
                  ) : (
                    "No head yet"
                  )}
                </span>
              </div>
              {group.description && (
                <p className="mt-2 max-w-2xl break-words text-body-sm text-muted">
                  {group.description}
                </p>
              )}
            </div>
          </div>

          <div className="shrink-0">
            {!viewer ? (
              rules.enabled ? (
                <Link href="/login" className={PAC_BTN_PRIMARY}>
                  Sign in to join
                </Link>
              ) : null
            ) : !rules.enabled ? null : viewer.isMember ? (
              confirmLeave ? (
                <div className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-error/50 bg-background px-2.5 py-1 text-body-sm">
                  <span className="font-medium text-error">
                    Forfeits {formatPacMoney(viewer.contribution.amount, countryId)} (
                    {formatPercent(viewer.contribution.share * 100, 1)})
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmLeave(false);
                      void runAction(
                        "You left the group. Your personal contributions and voting power were forfeited.",
                        () => postJson(`/api/pacs/${id}/membership`, "DELETE", undefined)
                      );
                    }}
                    className={PAC_BTN_DANGER}
                  >
                    Confirm leave
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmLeave(false)}
                    className={PAC_BTN_SECONDARY}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="inline-flex items-center gap-2">
                  <span className="rounded border border-card-border bg-background px-2 py-0.5 text-body-sm text-muted">
                    {viewer.isHead ? "Group head" : "Member"}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmLeave(true)}
                    className={`${PAC_BTN_SECONDARY} hover:text-error`}
                  >
                    Leave group
                  </button>
                </div>
              )
            ) : viewer.memberOfOtherGroup ? (
              <Link
                href={`/pacs/${viewer.memberOfOtherGroup.id}`}
                className={PAC_BTN_SECONDARY}
                title={`Member of ${viewer.memberOfOtherGroup.name}`}
              >
                Member of another group
              </Link>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction("You joined the group.", () =>
                    postJson(`/api/pacs/${id}/membership`, "POST", undefined)
                  )
                }
                className={PAC_BTN_PRIMARY}
              >
                Join group
              </button>
            )}
          </div>
        </div>

        {group.restricted && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/40 bg-background px-3 py-2 text-body-sm"
          >
            <span className="font-medium text-error">
              Restricted by public scrutiny ({group.scrutiny}/{rules.scrutinyThreshold}): bill
              lobbying and campaign ads are blocked through turn T{group.restrictedUntilTurn}.
            </span>
            <span className="font-mono tabular-nums text-muted">
              -{rules.scrutinyDecayPerTurn} scrutiny/turn
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 border-t border-card-border pt-1 md:grid-cols-4 md:divide-x md:divide-card-border/60">
          <div className="py-2.5 pr-4">
            <div className="text-body-sm uppercase tracking-[0.08em] text-muted">Treasury</div>
            <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {formatPacMoney(group.treasury, countryId, { compact: true })}
            </div>
            <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
              {group.unallocatedReceipts > 0
                ? `${formatPacMoney(group.unallocatedReceipts, countryId, { compact: true })} pending payout`
                : "No pending receipts"}
            </div>
          </div>

          <div className="py-2.5 pl-3 md:px-4">
            <div className="text-body-sm uppercase tracking-[0.08em] text-muted">Action budget</div>
            <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {group.actionBudget} / {rules.actionBudgetCap} AP
            </div>
            <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
              +{rules.actionBudgetRegenPerTurn} AP/turn
            </div>
          </div>

          <div className="border-t border-card-border/60 py-2.5 pr-4 md:border-t-0 md:px-4">
            <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
              Public scrutiny
            </div>
            <div
              className={`mt-1 font-mono text-body-lg font-semibold tabular-nums ${scrutinyTone}`}
            >
              {group.scrutiny} / {rules.scrutinyThreshold}
            </div>
            <div
              className={`mt-0.5 text-body-sm ${group.restricted ? "text-error" : "text-muted"}`}
            >
              {group.restricted
                ? `Restricted until T${group.restrictedUntilTurn}`
                : `Clear · -${rules.scrutinyDecayPerTurn}/turn`}
            </div>
          </div>

          <div className="border-t border-card-border/60 py-2.5 pl-3 md:border-t-0 md:pl-4">
            <div className="text-body-sm uppercase tracking-[0.08em] text-muted">
              Payout &amp; roster
            </div>
            <div className="mt-1 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {formatPercent(group.disbursementPct * 100, 0)} to donors
            </div>
            <div className="mt-0.5 text-body-sm tabular-nums text-muted">
              {detail.members.length} member{detail.members.length === 1 ? "" : "s"} ·{" "}
              {detail.contributions.length} donor{detail.contributions.length === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      </section>

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-2 text-body-sm ${
            notice.tone === "error"
              ? "border-error/50 text-error"
              : "border-card-border text-foreground"
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-body-sm text-muted hover:text-foreground"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <PacSegmentedControl
          ariaLabel="Political group sections"
          value={effectiveTab}
          onChange={setActiveTab}
          options={tabOptions}
        />
        <span className="text-body-sm text-muted">
          All spending and offers are publicly disclosed.
        </span>
      </div>

      {effectiveTab === "overview" && (
        <PacOverviewTab
          detail={detail}
          busy={busy}
          onRefresh={load}
          onOpenLedger={() => setActiveTab("ledger")}
          onContribute={(amount) =>
            runAction(`Contributed ${formatPacMoney(amount, countryId)} to ${group.name}.`, () =>
              postJson(`/api/pacs/${id}/contribute`, "POST", {
                contributor: "character",
                amount,
              })
            )
          }
        />
      )}

      {effectiveTab === "leader" && isHead && (
        <PacLeaderDeskTab
          detail={detail}
          busy={busy}
          bills={bills}
          adCandidates={adCandidates}
          adStates={adStates}
          onSaveDisbursement={(pct) =>
            runAction(`Member payout share saved at ${formatPercent(pct * 100, 0)}.`, () =>
              postJson(`/api/pacs/${id}/disbursement`, "PATCH", {
                disbursementPct: pct,
              })
            )
          }
          onPlaceSway={(payload) =>
            runAction("Disclosed sway offer placed.", async () => {
              await postJson(`/api/pacs/${id}/sway`, "POST", payload);
              await loadHeadOptions();
            })
          }
          onPurchaseAds={(payload) =>
            runAction("Disclosed campaign ads purchased.", async () => {
              await postJson(`/api/pacs/${id}/ads`, "POST", payload);
              await loadHeadOptions();
            })
          }
        />
      )}

      {effectiveTab === "leadership" && (
        <PacLeadershipTab
          detail={detail}
          busy={busy}
          onCastHeadVote={(payload) =>
            runAction(`Recorded leadership vote for ${payload.candidateName}.`, () =>
              postJson(`/api/pacs/${id}/head-vote`, "POST", {
                voter: payload.voter,
                corporationId: payload.corporationId,
                candidateCharacterId: payload.candidateCharacterId,
              })
            )
          }
        />
      )}

      {effectiveTab === "ledger" && <PacLedgerTab countryId={countryId} ledger={detail.ledger} />}
    </main>
  );
}
