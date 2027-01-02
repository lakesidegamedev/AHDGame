"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Tooltip } from "@/components/ui/Tooltip";
import { PoliticalGroupLogo } from "@/components/pacs/PoliticalGroupLogo";
import { PacLeaderDeskTab } from "@/components/pacs/PacLeaderDeskTab";
import { PacLedgerTab } from "@/components/pacs/PacLedgerTab";
import { PacOverviewTab } from "@/components/pacs/PacOverviewTab";
import {
  PAC_BTN_DANGER,
  PAC_BTN_PRIMARY,
  PAC_BTN_SECONDARY,
  PacUnderlineTabs,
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
import { countryUrl } from "@/lib/urls";

type DetailTab = "overview" | "leader" | "ledger";

export default function PacDetailClient(props: {
  params?: Promise<{ id: string }>;
  id?: string;
  initialDetail?: PacGroupDetail | null;
}) {
  if (props.id) {
    return <PacDetailContent id={props.id} initialDetail={props.initialDetail ?? null} />;
  }
  return <PacDetailFromParams params={props.params!} initialDetail={props.initialDetail ?? null} />;
}

function PacDetailFromParams({
  params,
  initialDetail,
}: {
  params: Promise<{ id: string }>;
  initialDetail: PacGroupDetail | null;
}) {
  const { id } = use(params);
  return <PacDetailContent id={id} initialDetail={initialDetail} />;
}

function PacDetailContent({
  id,
  initialDetail,
}: {
  id: string;
  initialDetail: PacGroupDetail | null;
}) {
  const [detail, setDetail] = useState<PacGroupDetail | null>(initialDetail);
  const [loading, setLoading] = useState(initialDetail === null);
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
    if (initialDetail !== null) return;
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
  }, [id, initialDetail]);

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
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        <h1 className="text-heading font-semibold text-foreground">Political group</h1>
        <p className="text-body-sm text-muted">Loading political group...</p>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
        <Link href="/pacs" className="text-body-sm font-medium text-primary hover:underline">
          All political groups
        </Link>
        <p role="alert" className="text-body-sm text-error">
          {error ?? "Political group not found."}
        </p>
      </div>
    );
  }

  const { group, rules, viewer } = detail;
  const countryId = group.countryId;
  const headHref =
    group.headHref ?? (group.headCharacterId ? `/character/${group.headCharacterId}` : null);
  const kindLabel = politicalGroupKindLabel(group.kind);
  const kindDesc = politicalGroupKindDescription(group.kind);
  const focusLabel = policyAreaLabel(group.policyArea);

  const totalDonated = detail.contributions.reduce((sum, entry) => sum + entry.amount, 0);
  const moneySummary = detail.moneySummary ?? {
    totalRaised: totalDonated,
    totalSpent: 0,
    adsSpent: 0,
    lobbyingSpent: 0,
    payoutsPaid: 0,
    pendingOffersTotal: 0,
  };
  const thresholdPct = Math.round(rules.headChangeThreshold * 100);

  const tabOptions: Array<{ value: DetailTab; label: string; count?: number }> = [
    { value: "overview", label: "Overview" },
    ...(isHead ? [{ value: "leader" as const, label: "Leader desk" }] : []),
    { value: "ledger", label: "Public ledger", count: detail.ledger.length },
  ];

  const spentParts: string[] = [];
  if (moneySummary.adsSpent > 0) {
    spentParts.push(`${formatPacMoney(moneySummary.adsSpent, countryId, { compact: true })} ads`);
  }
  if (moneySummary.lobbyingSpent > 0) {
    spentParts.push(
      `${formatPacMoney(moneySummary.lobbyingSpent, countryId, { compact: true })} lobbying`
    );
  }
  if (moneySummary.payoutsPaid > 0) {
    spentParts.push(
      `${formatPacMoney(moneySummary.payoutsPaid, countryId, { compact: true })} payouts`
    );
  }

  const leaderActionReady =
    isHead &&
    !group.restricted &&
    effectiveTab !== "leader" &&
    group.actionBudget >= rules.swayActionCost;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5">
          <Link href="/pacs" className="font-medium text-primary hover:underline">
            All political groups
          </Link>
        </nav>
        <div className="flex items-center gap-2 tabular-nums">
          <Link
            href={countryUrl(countryId)}
            className="inline-flex items-center gap-1.5 font-medium text-muted hover:text-primary hover:underline"
          >
            <CountryFlag country={countryId} size="sm" />
            <span>{countryLabel(countryId)}</span>
          </Link>
          <span>·</span>
          <span>Turn {detail.currentTurn}</span>
        </div>
      </div>

      <Card padding="none" className="shadow-card">
        <div className="space-y-4 p-4 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-3.5">
              <PoliticalGroupLogo
                name={group.name}
                kind={group.kind}
                policyArea={group.policyArea}
                sourceKey={group.sourceKey}
                logoUrl={group.logoUrl}
                sponsor={group.sponsor}
                countryId={countryId}
                size="lg"
              />
              <div className="min-w-0">
                <h1 className="break-words text-heading font-semibold tracking-tight text-foreground sm:text-display">
                  {group.name}
                </h1>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
                  <Badge color="default">{kindLabel}</Badge>
                  <Tooltip content={kindDesc} label={`About ${kindLabel.toLowerCase()}`} />
                  <span>·</span>
                  <span>{focusLabel}</span>
                  {group.sponsor && (
                    <>
                      <span>·</span>
                      <span>
                        Sponsored by{" "}
                        <Link
                          href={group.sponsor.href}
                          className="font-medium text-primary hover:underline"
                        >
                          {group.sponsor.name}
                        </Link>
                      </span>
                    </>
                  )}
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
                    <Badge color={viewer.isHead ? "info" : "default"}>
                      {viewer.isHead ? "Leader" : "Member"}
                    </Badge>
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
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-error/40 border-l-4 border-l-error bg-error/5 px-3.5 py-2.5 text-body-sm"
            >
              <span className="font-medium text-error">
                Spending restricted until Turn {group.restrictedUntilTurn}: public scrutiny hit{" "}
                {group.scrutiny}/{rules.scrutinyThreshold}, blocking new ads and lobbying.
                {viewer?.isHead && countryHasFeature("supremeCourtDocket", countryId) && (
                  <>
                    {" "}
                    <Link
                      href="/country/us/executive/supreme-court"
                      className="underline underline-offset-2"
                    >
                      Appeal to the Supreme Court
                    </Link>
                  </>
                )}
              </span>
              <span className="font-mono tabular-nums text-muted">
                Cools down {rules.scrutinyDecayPerTurn} per turn
              </span>
            </div>
          )}

          {leaderActionReady && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-card-border border-l-4 border-l-primary bg-background/60 px-3.5 py-2.5 text-body-sm">
              <div className="min-w-0">
                <span className="font-medium text-foreground">
                  {group.actionBudget} / {rules.actionBudgetCap} AP ready on your leader desk
                </span>
                <span className="ml-2 text-muted">
                  Scrutiny {group.scrutiny}/{rules.scrutinyThreshold}
                  {moneySummary.pendingOffersTotal > 0
                    ? ` · ${formatPacMoney(moneySummary.pendingOffersTotal, countryId, { compact: true })} in pending offers`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("leader")}
                className={PAC_BTN_SECONDARY}
              >
                Open leader desk
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-px border-t border-card-border bg-card-border lg:grid-cols-4">
          <div className="bg-card p-4">
            <div className="text-body-sm uppercase tracking-[0.06em] text-muted">Controlled by</div>
            <div className="mt-1.5 flex min-w-0 items-center gap-2">
              {headHref ? (
                <>
                  <Avatar
                    url={group.headAvatarUrl}
                    name={group.headName ?? "Player"}
                    size="h-6 w-6"
                    initialClassName="text-body-sm"
                    borderKey={group.headBorderKey}
                    tintColor={group.headTintColor}
                  />
                  <Link
                    href={headHref}
                    className="truncate text-body-lg font-semibold text-primary hover:underline"
                  >
                    {group.headName ?? "Player"}
                  </Link>
                </>
              ) : (
                <span className="text-body-lg font-semibold text-foreground">No leader yet</span>
              )}
            </div>
            <div className="mt-0.5 truncate text-body-sm text-muted">
              {group.sponsored && group.sponsor ? (
                <>
                  Set by{" "}
                  <Link
                    href={group.sponsor.href}
                    className="font-medium text-primary hover:underline"
                  >
                    {group.sponsor.name}
                  </Link>
                </>
              ) : (
                `Donor vote (>${thresholdPct}% needed)`
              )}
            </div>
          </div>

          <div className="bg-card p-4">
            <div className="text-body-sm uppercase tracking-[0.06em] text-muted">Cash on hand</div>
            <div className="mt-1.5 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {formatPacMoney(group.treasury, countryId, { compact: true })}
            </div>
            <div className="mt-0.5 font-mono text-body-sm tabular-nums text-muted">
              {formatPacMoney(moneySummary.totalRaised, countryId, { compact: true })} raised total
            </div>
          </div>

          <div className="bg-card p-4">
            <div className="text-body-sm uppercase tracking-[0.06em] text-muted">Money spent</div>
            <div className="mt-1.5 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {formatPacMoney(moneySummary.totalSpent, countryId, { compact: true })}
            </div>
            <div className="mt-0.5 truncate text-body-sm tabular-nums text-muted">
              {spentParts.length > 0 ? spentParts.join(" · ") : "No money spent yet"}
            </div>
          </div>

          <div className="bg-card p-4">
            <div className="text-body-sm uppercase tracking-[0.06em] text-muted">Member payout</div>
            <div className="mt-1.5 font-mono text-body-lg font-semibold tabular-nums text-foreground">
              {formatPercent(group.disbursementPct * 100, 0)} of new funds
            </div>
            <div className="mt-0.5 text-body-sm tabular-nums text-muted">
              {detail.members.length} member{detail.members.length === 1 ? "" : "s"} ·{" "}
              {detail.contributions.length} donor{detail.contributions.length === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      </Card>

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-2.5 text-body-sm ${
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

      <div className="flex flex-col gap-2 border-b border-card-border sm:flex-row sm:items-end sm:justify-between">
        <PacUnderlineTabs
          ariaLabel="Political group sections"
          value={effectiveTab}
          onChange={setActiveTab}
          options={tabOptions}
          flush={false}
        />
        <span className="pb-2 text-body-sm text-muted">
          All donations, ads, and lobby offers are public.
        </span>
      </div>

      {effectiveTab === "overview" && (
        <PacOverviewTab
          detail={detail}
          busy={busy}
          onRefresh={load}
          onOpenLedger={() => setActiveTab("ledger")}
          onContribute={(amount, fundingSource) =>
            runAction(`Contributed ${formatPacMoney(amount, countryId)} to ${group.name}.`, () =>
              postJson(`/api/pacs/${id}/contribute`, "POST", {
                contributor: "character",
                fundingSource,
                amount,
              })
            )
          }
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

      {effectiveTab === "ledger" && <PacLedgerTab countryId={countryId} ledger={detail.ledger} />}
    </div>
  );
}
