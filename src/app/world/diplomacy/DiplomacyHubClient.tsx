"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Figure } from "@/components/ui/Figure";
import LongTermCrisesStrip from "@/components/world/LongTermCrisesStrip";
import type { DiplomacyHubSnapshot } from "@/lib/diplomacy/queries/loadDiplomacyHub";
import type { DiplomacyPreviewResult } from "@/lib/diplomacy/rules/diplomacyPreview";

type HubTab = "situation" | "threads" | "relations" | "wars" | "sanctions" | "orgs";

const TABS: ReadonlyArray<{ id: HubTab; label: string }> = [
  { id: "situation", label: "Situation Room" },
  { id: "threads", label: "Inbox & Threads" },
  { id: "relations", label: "Relations & Treaties" },
  { id: "wars", label: "Active Wars" },
  { id: "sanctions", label: "Sanctions & Embargoes" },
  { id: "orgs", label: "Orgs & Wire" },
];

const THREAD_INTENT_OPTIONS = [
  "note",
  "assurance",
  "protest",
  "ultimatum",
  "ceasefire_proposal",
  "non_aggression_pact",
  "bilateral_defense_pact",
  "sanctions_relief_offer",
  "mediation_offer",
] as const;

const ULTIMATUM_CONSEQUENCE_OPTIONS = [
  "embargo_all",
  "embargo_commodity",
  "raise_tariff",
  "condemn_on_wire",
  "war_escalation_warning",
] as const;

const STATUS_BADGE_COLOR = {
  war: "error",
  sanctioned: "warning",
  tariff: "info",
  allied: "success",
  neutral: "default",
} as const;

const ORG_ACTION_OPTIONS = [
  "peacekeeping_mission",
  "arms_embargo",
  "financial_sanctions",
  "ceasefire_demand",
  "joint_exercise",
  "suspend_member",
  "expel_member",
] as const;

const SANCTION_KIND_LABELS: Record<string, string> = {
  bilateral_embargo: "Bilateral embargo",
  org_embargo: "Org embargo",
  crisis_embargo: "Crisis embargo",
  investment_lockout: "2027 lockout",
};

export default function DiplomacyHubClient({ initialData }: { initialData: DiplomacyHubSnapshot }) {
  const [data, setData] = useState<DiplomacyHubSnapshot>(initialData);
  const [tab, setTab] = useState<HubTab>("situation");
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [previewAction, setPreviewAction] = useState<"declare_war" | "impose_embargo">(
    "declare_war"
  );
  const [previewActor, setPreviewActor] = useState(initialData.countryIds[0] ?? "US");
  const defaultTarget =
    initialData.countryIds.find((c) => c !== initialData.countryIds[0]) ??
    initialData.countryIds[1] ??
    "RU";
  const [previewTarget, setPreviewTarget] = useState(defaultTarget);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<DiplomacyPreviewResult | null>(null);
  const [threadTo, setThreadTo] = useState(defaultTarget);
  const [threadIntent, setThreadIntent] = useState<(typeof THREAD_INTENT_OPTIONS)[number]>("note");
  const [threadSubject, setThreadSubject] = useState("");
  const [threadBody, setThreadBody] = useState("");
  const [ultimatumTurns, setUltimatumTurns] = useState(24);
  const [ultimatumConsequence, setUltimatumConsequence] =
    useState<(typeof ULTIMATUM_CONSEQUENCE_OPTIONS)[number]>("embargo_all");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const [speechOrg, setSpeechOrg] = useState("UN");
  const [speechBallot, setSpeechBallot] = useState("");
  const [speechStance, setSpeechStance] = useState<"yes" | "no" | "abstain" | "veto">("yes");
  const [speechText, setSpeechText] = useState("");
  const [orgActionId, setOrgActionId] = useState("UN");
  const [orgActionKind, setOrgActionKind] =
    useState<(typeof ORG_ACTION_OPTIONS)[number]>("peacekeeping_mission");
  const [orgActionTitle, setOrgActionTitle] = useState("");
  const [orgActionRationale, setOrgActionRationale] = useState("");
  const [orgActionTarget, setOrgActionTarget] = useState("");

  const filteredRelations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data.relations;
    return data.relations.filter(
      (r) =>
        r.countryA.toLowerCase().includes(q) ||
        r.countryB.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        r.sharedOrgs.some((o) => o.toLowerCase().includes(q))
    );
  }, [data.relations, search]);

  const filteredSanctions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return data.sanctions;
    return data.sanctions.filter(
      (s) =>
        s.sourceCountry.toLowerCase().includes(q) ||
        s.targetCountry.toLowerCase().includes(q) ||
        s.commodity.toLowerCase().includes(q) ||
        s.origin.toLowerCase().includes(q)
    );
  }, [data.sanctions, search]);

  async function refreshHub() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/world/diplomacy/hub", { cache: "no-store" });
      if (res.ok) {
        setData((await res.json()) as DiplomacyHubSnapshot);
      }
    } finally {
      setRefreshing(false);
    }
  }

  async function runPreview() {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await fetch("/api/world/diplomacy/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: previewAction,
          actorCountryId: previewActor,
          targetCountryId: previewTarget,
          ...(previewAction === "impose_embargo" ? { commodity: "all" } : {}),
        }),
      });
      const body = (await res.json()) as DiplomacyPreviewResult & { error?: string };
      if (!res.ok) {
        setPreviewError(body.error ?? "Could not calculate preview.");
        setPreviewResult(null);
      } else {
        setPreviewResult(body);
      }
    } catch {
      setPreviewError("Network error while loading preview.");
      setPreviewResult(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function submitThread() {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const res = await fetch("/api/world/diplomacy/threads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toCountry: threadTo,
          intent: threadIntent,
          subject: threadSubject,
          body: threadBody,
          ...(threadIntent === "ultimatum"
            ? {
                deadlineTurns: ultimatumTurns,
                ultimatumConsequence: { kind: ultimatumConsequence, durationTurns: 24 },
              }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setActionFeedback({ tone: "error", text: body?.error ?? "Failed to send dispatch." });
        return;
      }
      setThreadSubject("");
      setThreadBody("");
      setActionFeedback({ tone: "success", text: "Diplomatic dispatch sent." });
      await refreshHub();
    } finally {
      setActionBusy(false);
    }
  }

  async function handleThreadResponse(
    threadId: string,
    action: "accept" | "reject" | "reply" | "withdraw"
  ) {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const res = await fetch(`/api/world/diplomacy/threads/${threadId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          body:
            action === "accept"
              ? "Accepted via diplomatic channel."
              : action === "reject"
                ? "Rejected via diplomatic channel."
                : action === "withdraw"
                  ? "Withdrawn by sender."
                  : "Acknowledged.",
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string; note?: string } | null;
      if (!res.ok) {
        setActionFeedback({ tone: "error", text: body?.error ?? "Could not respond to thread." });
        return;
      }
      setActionFeedback({ tone: "success", text: body?.note ?? "Response recorded." });
      await refreshHub();
    } finally {
      setActionBusy(false);
    }
  }

  async function triggerSecondarySanction(intermediaryCountry: string, commodity: string) {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const res = await fetch("/api/world/diplomacy/sanctions/secondary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetCountry: intermediaryCountry, commodity, durationTurns: 24 }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setActionFeedback({
          tone: "error",
          text: body?.error ?? "Failed to impose secondary sanctions.",
        });
        return;
      }
      setActionFeedback({
        tone: "success",
        text: `Secondary sanctions imposed on ${intermediaryCountry} (${commodity}).`,
      });
      await refreshHub();
    } finally {
      setActionBusy(false);
    }
  }

  async function submitVoteSpeech() {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const res = await fetch("/api/world/diplomacy/orgs/speeches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: speechOrg,
          ballotId: speechBallot || "general-debate",
          stance: speechStance,
          speech: speechText,
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setActionFeedback({ tone: "error", text: body?.error ?? "Failed to record speech." });
        return;
      }
      setSpeechText("");
      setActionFeedback({
        tone: "success",
        text:
          speechStance === "veto"
            ? "Floor veto statement recorded and published."
            : "Explanation of Vote recorded.",
      });
      await refreshHub();
    } finally {
      setActionBusy(false);
    }
  }

  async function submitOrgAction() {
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const res = await fetch("/api/world/diplomacy/orgs/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: orgActionId,
          kind: orgActionKind,
          title: orgActionTitle,
          rationale: orgActionRationale,
          ...(orgActionTarget.trim()
            ? { targetCountryId: orgActionTarget.trim().toUpperCase() }
            : {}),
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setActionFeedback({ tone: "error", text: body?.error ?? "Failed to enact org action." });
        return;
      }
      setOrgActionTitle("");
      setOrgActionRationale("");
      setActionFeedback({
        tone: "success",
        text: `${orgActionId} enacted ${orgActionKind.replace(/_/g, " ")}.`,
      });
      await refreshHub();
    } finally {
      setActionBusy(false);
    }
  }

  const livePeaceOffers = data.wars.reduce((sum, w) => sum + w.livePeaceOfferCount, 0);

  return (
    <div className="min-h-screen bg-background pb-20">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <div className="text-body-sm font-medium text-muted">
              <Link href="/world" className="hover:text-foreground">
                World
              </Link>{" "}
              / Diplomacy &amp; War
            </div>
            <h1 className="mt-1 text-display font-bold tracking-tight text-foreground">
              Diplomacy &amp; War
            </h1>
            <p className="mt-1 max-w-2xl text-body text-muted">
              Active conflicts, sanctions, bilateral standing, open org ballots, and live impact
              previews in one desk.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/world/international-organizations">
              <Button variant="secondary" size="sm">
                Organizations
              </Button>
            </Link>
            <Link href="/world/crises?view=conflicts">
              <Button variant="secondary" size="sm">
                Conflicts board
              </Button>
            </Link>
            <Button variant="secondary" size="sm" onClick={refreshHub} isLoading={refreshing}>
              Refresh
            </Button>
          </div>
        </header>

        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:grid-cols-5">
          <KpiCell label="Turn" value={`${data.currentTurn} (${data.currentYear})`} />
          <KpiCell
            label="World tension"
            value={data.worldTension !== null ? String(Math.round(data.worldTension)) : "N/A"}
            tone={
              data.worldTension !== null && data.worldTension >= 65
                ? "error"
                : data.worldTension !== null && data.worldTension >= 40
                  ? "warning"
                  : "default"
            }
          />
          <KpiCell
            label="Active wars"
            value={String(data.wars.length)}
            tone={data.wars.length > 0 ? "error" : "success"}
          />
          <KpiCell label="Sanctions / lockouts" value={String(data.sanctions.length)} />
          <KpiCell label="Open org ballots" value={String(data.pendingBallots.length)} />
        </div>

        <nav
          className="flex gap-1 overflow-x-auto border-b border-card-border scrollbar-none"
          aria-label="Diplomacy and War sections"
        >
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-body-sm font-medium transition-colors ${
                  active
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:text-foreground"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {actionFeedback && (
          <div
            className={`rounded-lg border px-3 py-2 text-body-sm ${
              actionFeedback.tone === "success"
                ? "border-success/30 bg-success/10 text-success"
                : "border-error/30 bg-error/10 text-error"
            }`}
          >
            {actionFeedback.text}
          </div>
        )}

        {(tab === "relations" || tab === "sanctions") && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by country code, org, commodity, or status..."
              className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body text-foreground placeholder:text-muted focus:border-primary focus:outline-none sm:max-w-md"
            />
            <span className="text-body-sm text-muted">
              Showing {tab === "relations" ? filteredRelations.length : filteredSanctions.length}{" "}
              entries
            </span>
          </div>
        )}

        {tab === "situation" && (
          <div className="space-y-6">
            <LongTermCrisesStrip />
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="space-y-6 lg:col-span-2">
                <Card
                  title="Hot conflicts & living crises"
                  action={
                    <span className="text-body-sm text-muted">
                      {livePeaceOffers} open peace offer{livePeaceOffers === 1 ? "" : "s"}
                    </span>
                  }
                >
                  {data.wars.length === 0 && data.livingConflicts.length === 0 ? (
                    <EmptyState
                      title="World at relative peace"
                      description="No active wars or escalated living conflicts are running right now."
                    />
                  ) : (
                    <div className="space-y-3">
                      {data.wars.map((war) => (
                        <div
                          key={war.id}
                          className="flex flex-col gap-2 rounded-lg border border-card-border bg-card-muted p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">{war.name}</span>
                              <Badge color="error">{war.status.replace(/_/g, " ")}</Badge>
                              {war.warGoal && <Badge color="default">{war.warGoal}</Badge>}
                            </div>
                            <div className="mt-1 text-body-sm text-muted">
                              {war.sideA.join(", ") || "Generated"} vs{" "}
                              {war.sideB.join(", ") || "Generated"} · Front control{" "}
                              <span className="font-mono tabular-nums">
                                {Math.round(war.control)}%
                              </span>
                            </div>
                          </div>
                          <Link
                            href={`/world/conflicts/${war.conflictNumber ?? war.id}`}
                            className="shrink-0"
                          >
                            <Button variant="secondary" size="sm">
                              Open war room
                            </Button>
                          </Link>
                        </div>
                      ))}
                      {data.livingConflicts.map((lc) => (
                        <div
                          key={lc.defKey}
                          className="flex flex-col gap-2 rounded-lg border border-card-border bg-card-muted p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-foreground">
                                {lc.defKey.replace(/_/g, " ")}
                              </span>
                              <Badge color="warning">Phase {lc.phaseLevel}</Badge>
                              <Badge color="default">{lc.status}</Badge>
                            </div>
                            <div className="mt-1 text-body-sm text-muted">
                              Intensity{" "}
                              <span className="font-mono tabular-nums">
                                {Math.round(lc.intensity)}
                              </span>
                            </div>
                          </div>
                          <Link href="/world/crises?view=conflicts" className="shrink-0">
                            <Button variant="secondary" size="sm">
                              Inspect flashpoint
                            </Button>
                          </Link>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                <Card title="Open organization ballots">
                  {data.pendingBallots.length === 0 ? (
                    <EmptyState
                      title="No pending ballots"
                      description="All organization votes are currently resolved."
                    />
                  ) : (
                    <div className="space-y-2">
                      {data.pendingBallots.slice(0, 8).map((b) => (
                        <Link
                          key={b.id}
                          href={`/world/international-organizations/${b.organizationId}/overview`}
                          className="flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted px-3 py-2.5 transition-colors hover:border-primary/40"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <Badge color="info">{b.organizationId}</Badge>
                              <span className="truncate text-body font-medium text-foreground">
                                {b.title}
                              </span>
                            </div>
                            <div className="mt-0.5 text-body-sm text-muted">
                              {b.kind} · {b.voteCount} vote{b.voteCount === 1 ? "" : "s"} cast
                              {b.closesOnTurn !== null ? ` · closes turn ${b.closesOnTurn}` : ""}
                            </div>
                          </div>
                          <span className="text-muted">→</span>
                        </Link>
                      ))}
                    </div>
                  )}
                </Card>
              </div>

              <div className="space-y-6">
                <Card title="Impact preview (before you act)">
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-body-sm text-muted">
                        Actor
                        <select
                          value={previewActor}
                          onChange={(e) => setPreviewActor(e.target.value as typeof previewActor)}
                          className="mt-1 w-full rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body text-foreground"
                        >
                          {data.countryIds.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-body-sm text-muted">
                        Target
                        <select
                          value={previewTarget}
                          onChange={(e) => setPreviewTarget(e.target.value as typeof previewTarget)}
                          className="mt-1 w-full rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body text-foreground"
                        >
                          {data.countryIds.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPreviewAction("declare_war")}
                        className={`flex-1 rounded-lg border px-2.5 py-1.5 text-body-sm font-medium ${
                          previewAction === "declare_war"
                            ? "border-primary bg-primary/15 text-foreground"
                            : "border-card-border text-muted hover:text-foreground"
                        }`}
                      >
                        Declare war
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewAction("impose_embargo")}
                        className={`flex-1 rounded-lg border px-2.5 py-1.5 text-body-sm font-medium ${
                          previewAction === "impose_embargo"
                            ? "border-primary bg-primary/15 text-foreground"
                            : "border-card-border text-muted hover:text-foreground"
                        }`}
                      >
                        Embargo all
                      </button>
                    </div>
                    <Button
                      className="w-full"
                      size="sm"
                      onClick={runPreview}
                      isLoading={previewLoading}
                      disabled={previewActor === previewTarget}
                    >
                      Preview consequences
                    </Button>
                    {previewError && (
                      <p className="rounded-lg border border-error/30 bg-error/10 p-2.5 text-body-sm text-error">
                        {previewError}
                      </p>
                    )}
                    {previewResult && previewResult.action === "declare_war" && (
                      <div className="space-y-2 rounded-lg border border-card-border bg-card-muted p-3 text-body-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-muted">Collective defence</span>
                          <Badge
                            color={previewResult.triggersCollectiveDefence ? "error" : "success"}
                          >
                            {previewResult.triggersCollectiveDefence
                              ? `${previewResult.triggeredDefenders.length} allies join`
                              : "None triggered"}
                          </Badge>
                        </div>
                        <p className="text-foreground">{previewResult.tensionNote}</p>
                        <p className="text-muted">{previewResult.estimatedApprovalNote}</p>
                        {previewResult.warnings.map((w, idx) => (
                          <p key={idx} className="text-warning">
                            {w}
                          </p>
                        ))}
                      </div>
                    )}
                    {previewResult && previewResult.action === "impose_embargo" && (
                      <div className="space-y-2 rounded-lg border border-card-border bg-card-muted p-3 text-body-sm">
                        <div className="flex items-center justify-between">
                          <span className="text-muted">Investment lockout</span>
                          <Badge
                            color={
                              previewResult.blocksCrossBorderInvestment ? "warning" : "default"
                            }
                          >
                            {previewResult.blocksCrossBorderInvestment ? "Blocked" : "Open"}
                          </Badge>
                        </div>
                        <p className="text-foreground">{previewResult.estimatedImpactNote}</p>
                        {previewResult.warnings.map((w, idx) => (
                          <p key={idx} className="text-warning">
                            {w}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>

                <Card title="Recent diplomatic wire">
                  {data.wire.length === 0 ? (
                    <EmptyState
                      title="Wire is quiet"
                      description="New diplomatic statements, embargoes, and war notices will appear here."
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {data.wire.slice(0, 5).map((item) => (
                        <div
                          key={item.id}
                          className="border-b border-card-border pb-2.5 last:border-b-0 last:pb-0"
                        >
                          <div className="text-body-sm font-medium text-foreground">
                            {item.title}
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-body-sm text-muted">
                            {item.excerpt}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          </div>
        )}

        {tab === "threads" && (
          <div className="grid gap-6 lg:grid-cols-3">
            <Card title="Send dispatch">
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-body-sm text-muted">
                    Recipient
                    <select
                      value={threadTo}
                      onChange={(e) => setThreadTo(e.target.value as typeof threadTo)}
                      className="mt-1 w-full rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body text-foreground"
                    >
                      {data.countryIds.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-body-sm text-muted">
                    Intent
                    <select
                      value={threadIntent}
                      onChange={(e) =>
                        setThreadIntent(e.target.value as (typeof THREAD_INTENT_OPTIONS)[number])
                      }
                      className="mt-1 w-full rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body text-foreground"
                    >
                      {THREAD_INTENT_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {threadIntent === "ultimatum" && (
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-warning/30 bg-warning/10 p-2.5">
                    <label className="text-body-sm text-foreground">
                      Deadline (turns)
                      <input
                        type="number"
                        min={6}
                        max={96}
                        value={ultimatumTurns}
                        onChange={(e) => setUltimatumTurns(Number(e.target.value) || 24)}
                        className="mt-1 w-full rounded border border-card-border bg-card px-2 py-1 text-body-sm"
                      />
                    </label>
                    <label className="text-body-sm text-foreground">
                      Auto-fire consequence
                      <select
                        value={ultimatumConsequence}
                        onChange={(e) =>
                          setUltimatumConsequence(
                            e.target.value as (typeof ULTIMATUM_CONSEQUENCE_OPTIONS)[number]
                          )
                        }
                        className="mt-1 w-full rounded border border-card-border bg-card px-2 py-1 text-body-sm"
                      >
                        {ULTIMATUM_CONSEQUENCE_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c.replace(/_/g, " ")}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}
                <input
                  type="text"
                  value={threadSubject}
                  onChange={(e) => setThreadSubject(e.target.value)}
                  placeholder="Subject (e.g. Border demilitarization demand)"
                  maxLength={140}
                  className="w-full rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body text-foreground placeholder:text-muted"
                />
                <textarea
                  value={threadBody}
                  onChange={(e) => setThreadBody(e.target.value)}
                  placeholder="Short diplomatic message (RP text sanitized automatically)..."
                  rows={4}
                  maxLength={1200}
                  className="w-full rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body text-foreground placeholder:text-muted"
                />
                <Button
                  className="w-full"
                  size="sm"
                  onClick={submitThread}
                  isLoading={actionBusy}
                  disabled={!threadSubject.trim() || !threadBody.trim()}
                >
                  {threadIntent === "ultimatum" ? "Issue auto-firing ultimatum" : "Send dispatch"}
                </Button>
              </div>
            </Card>

            <div className="lg:col-span-2">
              <Card title={`Diplomatic threads (${data.threads.length})`}>
                {data.threads.length === 0 ? (
                  <EmptyState
                    title="No diplomatic threads yet"
                    description="Open notes, pacts, protests, or auto-firing ultimatums with any country."
                  />
                ) : (
                  <div className="space-y-3">
                    {data.threads.map((t) => (
                      <div
                        key={t.id}
                        className="rounded-lg border border-card-border bg-card-muted p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-foreground">
                              {t.fromCountry} → {t.toCountry}
                            </span>
                            <Badge color={t.intent === "ultimatum" ? "error" : "info"}>
                              {t.intent.replace(/_/g, " ")}
                            </Badge>
                            <Badge
                              color={
                                t.status === "accepted"
                                  ? "success"
                                  : t.status === "expired_fired" || t.status === "rejected"
                                    ? "error"
                                    : "default"
                              }
                            >
                              {t.status.replace(/_/g, " ")}
                            </Badge>
                          </div>
                          <span className="text-body-sm text-muted">
                            Turn {t.createdTurn}
                            {t.deadlineTurn !== null ? ` · due ${t.deadlineTurn}` : ""}
                          </span>
                        </div>
                        <div className="mt-1 font-medium text-foreground">{t.subject}</div>
                        <p className="mt-0.5 text-body-sm text-muted">{t.body}</p>
                        {t.ultimatumConsequence && (
                          <div className="mt-1 text-body-sm text-warning">
                            Auto-fire consequence: {t.ultimatumConsequence.replace(/_/g, " ")}
                          </div>
                        )}
                        {t.resolutionNote && (
                          <div className="mt-1 text-body-sm text-foreground">
                            {t.resolutionNote}
                          </div>
                        )}
                        {t.status === "open" && (
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={actionBusy}
                              onClick={() => handleThreadResponse(t.id, "accept")}
                            >
                              Accept
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={actionBusy}
                              onClick={() => handleThreadResponse(t.id, "reject")}
                            >
                              Reject
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={actionBusy}
                              onClick={() => handleThreadResponse(t.id, "reply")}
                            >
                              Acknowledge
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === "relations" && (
          <div className="space-y-6">
            {data.pacts.length > 0 && (
              <Card title="Active bilateral pacts">
                <div className="flex flex-wrap gap-2">
                  {data.pacts.map((p) => (
                    <Badge key={p.id} color="success">
                      {p.countryA} ↔ {p.countryB}: {p.kind.replace(/_/g, " ")} (until turn{" "}
                      {p.expiresTurn})
                    </Badge>
                  ))}
                </div>
              </Card>
            )}
            <Card title="Bilateral relations & treaties" padding="none">
              {filteredRelations.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No matching bilateral relations"
                    description="Try clearing the filter or inspecting an individual country page."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-body-sm">
                    <thead className="border-b border-card-border bg-card-muted text-muted">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Pair</th>
                        <th className="px-4 py-2.5 font-medium">Standing</th>
                        <th className="px-4 py-2.5 font-medium">Score</th>
                        <th className="px-4 py-2.5 font-medium">Shared orgs</th>
                        <th className="px-4 py-2.5 font-medium">Tariff lines</th>
                        <th className="px-4 py-2.5 font-medium">Quick links</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-card-border">
                      {filteredRelations.map((row) => (
                        <tr key={row.key} className="hover:bg-card-elevated/40">
                          <td className="px-4 py-2.5 font-mono font-semibold text-foreground">
                            {row.countryA} ↔ {row.countryB}
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge color={STATUS_BADGE_COLOR[row.status]}>{row.status}</Badge>
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-foreground">
                            {data.standingByPair[row.key] ?? 0}
                          </td>
                          <td className="px-4 py-2.5 text-muted">
                            {row.sharedOrgs.length > 0 ? row.sharedOrgs.join(", ") : "—"}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-foreground">
                            {row.tariffCount}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex gap-2">
                              <Link
                                href={`/country/${row.countryA.toLowerCase()}`}
                                className="text-primary hover:underline"
                              >
                                {row.countryA}
                              </Link>
                              <Link
                                href={`/country/${row.countryB.toLowerCase()}`}
                                className="text-primary hover:underline"
                              >
                                {row.countryB}
                              </Link>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === "wars" && (
          <div className="space-y-6">
            <Card title="Active wars & treaty entries">
              {data.wars.length === 0 ? (
                <EmptyState
                  title="No active wars"
                  description="Declared wars, coalition entries, and live peace offers will appear here."
                />
              ) : (
                <div className="space-y-4">
                  {data.wars.map((war) => (
                    <div
                      key={war.id}
                      className="rounded-lg border border-card-border bg-card-muted p-4"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-body-lg font-semibold text-foreground">
                              {war.name}
                            </h3>
                            <Badge color="error">{war.status.replace(/_/g, " ")}</Badge>
                            <Badge color="default">{war.type.replace(/_/g, " ")}</Badge>
                            {war.warGoal && <Badge color="info">Goal: {war.warGoal}</Badge>}
                            {war.livePeaceOfferCount > 0 && (
                              <Badge color="warning">
                                {war.livePeaceOfferCount} peace offer
                                {war.livePeaceOfferCount === 1 ? "" : "s"}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-1 text-body-sm text-muted">
                            Side A:{" "}
                            <span className="font-mono text-foreground">
                              {war.sideA.join(", ") || "Generated"}
                            </span>{" "}
                            · Side B:{" "}
                            <span className="font-mono text-foreground">
                              {war.sideB.join(", ") || "Generated"}
                            </span>
                          </p>
                        </div>
                        <Link href={`/world/conflicts/${war.conflictNumber ?? war.id}`}>
                          <Button size="sm" variant="secondary">
                            War room
                          </Button>
                        </Link>
                      </div>
                      {war.treatyEntries.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2 border-t border-card-border pt-3">
                          {war.treatyEntries.map((entry) => (
                            <Badge key={`${war.id}:${entry.countryId}`} color="info">
                              {entry.countryId} joined via {entry.organizationName} (defending{" "}
                              {entry.defending}
                              {entry.basis ? `, ${entry.basis}` : ""})
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Card>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card title="Pending mediation summits">
                {data.mediations.length === 0 ? (
                  <EmptyState
                    title="No active mediation summits"
                    description="Neutral third parties can broker multi-clause peace deals on live wars."
                  />
                ) : (
                  <div className="space-y-2">
                    {data.mediations.map((m) => (
                      <div
                        key={m.id}
                        className="rounded-lg border border-card-border bg-card-muted p-3 text-body-sm"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-foreground">
                            {m.mediatorCountry} mediating {m.sideACountry} vs {m.sideBCountry}
                          </span>
                          <Badge color="info">{m.clauseCount} clauses</Badge>
                        </div>
                        <p className="mt-1 text-muted">{m.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
              <Card title="Recent Lend-Lease transfers">
                {data.lendLease.length === 0 ? (
                  <EmptyState
                    title="No Lend-Lease transfers"
                    description="Treasury-backed defense financing grants appear here once executed."
                  />
                ) : (
                  <div className="space-y-2">
                    {data.lendLease.map((l) => (
                      <div
                        key={l.id}
                        className="flex items-center justify-between rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm"
                      >
                        <span className="font-mono font-semibold text-foreground">
                          {l.fromCountry} → {l.toCountry}
                        </span>
                        <span className="text-muted">{l.purpose.replace(/_/g, " ")}</span>
                        <Figure
                          kind="money"
                          value={l.amountAnchor}
                          compact
                          className="text-success"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === "sanctions" && (
          <div className="space-y-6">
            <Card title="Active sanctions, embargoes & investment lockouts" padding="none">
              {filteredSanctions.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No active sanctions"
                    description="No trade embargoes or investment lockouts match your filter."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[760px] text-left text-body-sm">
                    <thead className="border-b border-card-border bg-card-muted text-muted">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">From → Target</th>
                        <th className="px-4 py-2.5 font-medium">Type</th>
                        <th className="px-4 py-2.5 font-medium">Scope</th>
                        <th className="px-4 py-2.5 font-medium">Investment</th>
                        <th className="px-4 py-2.5 font-medium">Expires</th>
                        <th className="px-4 py-2.5 font-medium">Lift authority</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-card-border">
                      {filteredSanctions.map((s) => (
                        <tr key={s.id} className="hover:bg-card-elevated/40">
                          <td className="px-4 py-2.5 font-mono font-semibold text-foreground">
                            {s.sourceCountry} → {s.targetCountry}
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge
                              color={
                                s.kind === "investment_lockout"
                                  ? "warning"
                                  : s.kind === "org_embargo"
                                    ? "info"
                                    : "error"
                              }
                            >
                              {SANCTION_KIND_LABELS[s.kind] ?? s.kind}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 text-muted">
                            {s.commodity.replace(/_/g, " ")} ({s.direction})
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge color={s.blocksInvestment ? "warning" : "default"}>
                              {s.blocksInvestment ? "Blocked" : "Open"}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-muted">
                            {s.expiresTurn !== null ? `Turn ${s.expiresTurn}` : "Until lifted"}
                          </td>
                          <td className="px-4 py-2.5 text-muted">{s.liftAuthority}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card title="Detected sanctions-evasion corridors (transshipment)" padding="none">
              {data.evasionChannels.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title="No active evasion corridors"
                    description="Neutral rerouting channels appear here when active commodity embargoes exist."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px] text-left text-body-sm">
                    <thead className="border-b border-card-border bg-card-muted text-muted">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Corridor</th>
                        <th className="px-4 py-2.5 font-medium">Commodity</th>
                        <th className="px-4 py-2.5 font-medium">Est. reroute</th>
                        <th className="px-4 py-2.5 font-medium">Suspicion</th>
                        <th className="px-4 py-2.5 font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-card-border">
                      {data.evasionChannels.slice(0, 15).map((ch) => (
                        <tr key={ch.id} className="hover:bg-card-elevated/40">
                          <td className="px-4 py-2.5 font-mono text-foreground">
                            {ch.enforcerCountry} →{" "}
                            <span className="text-warning">{ch.intermediaryCountry}</span> →{" "}
                            {ch.sanctionedCountry}
                          </td>
                          <td className="px-4 py-2.5 text-muted">
                            {ch.commodity.replace(/_/g, " ")}
                          </td>
                          <td className="px-4 py-2.5 font-mono tabular-nums text-foreground">
                            {Math.round(ch.rerouteShare * 100)}%
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge color={ch.secondarySanctionEligible ? "warning" : "default"}>
                              {ch.suspicionScore}/100
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5">
                            {ch.secondarySanctionEligible && (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={actionBusy}
                                onClick={() =>
                                  triggerSecondarySanction(ch.intermediaryCountry, ch.commodity)
                                }
                              >
                                Secondary sanction
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === "orgs" && (
          <div className="space-y-6">
            <div className="grid gap-6 lg:grid-cols-2">
              <Card title="Floor speech / Explanation of Vote">
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={speechOrg}
                      onChange={(e) => setSpeechOrg(e.target.value.toUpperCase())}
                      placeholder="Org (UN, NATO...)"
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    />
                    <input
                      type="text"
                      value={speechBallot}
                      onChange={(e) => setSpeechBallot(e.target.value)}
                      placeholder="Ballot ID (optional)"
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    />
                    <select
                      value={speechStance}
                      onChange={(e) =>
                        setSpeechStance(e.target.value as "yes" | "no" | "abstain" | "veto")
                      }
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    >
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                      <option value="abstain">Abstain</option>
                      <option value="veto">Hard Veto (P5)</option>
                    </select>
                  </div>
                  <textarea
                    value={speechText}
                    onChange={(e) => setSpeechText(e.target.value)}
                    placeholder="Record your floor statement or veto rationale (sanitized automatically)..."
                    rows={3}
                    maxLength={600}
                    className="w-full rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body text-foreground placeholder:text-muted"
                  />
                  <Button
                    size="sm"
                    onClick={submitVoteSpeech}
                    isLoading={actionBusy}
                    disabled={!speechText.trim()}
                  >
                    Record floor speech
                  </Button>
                </div>
              </Card>

              <Card title="Org enforcement & peacekeeping">
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={orgActionId}
                      onChange={(e) => setOrgActionId(e.target.value.toUpperCase())}
                      placeholder="Org (UN, NATO...)"
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    />
                    <select
                      value={orgActionKind}
                      onChange={(e) =>
                        setOrgActionKind(e.target.value as (typeof ORG_ACTION_OPTIONS)[number])
                      }
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    >
                      {ORG_ACTION_OPTIONS.map((k) => (
                        <option key={k} value={k}>
                          {k.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={orgActionTarget}
                      onChange={(e) => setOrgActionTarget(e.target.value)}
                      placeholder="Target (e.g. RU)"
                      className="rounded-lg border border-card-border bg-card-muted px-2.5 py-2 text-body-sm text-foreground"
                    />
                  </div>
                  <input
                    type="text"
                    value={orgActionTitle}
                    onChange={(e) => setOrgActionTitle(e.target.value)}
                    placeholder="Resolution title"
                    className="w-full rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm text-foreground"
                  />
                  <textarea
                    value={orgActionRationale}
                    onChange={(e) => setOrgActionRationale(e.target.value)}
                    placeholder="Mandate / rationale..."
                    rows={2}
                    className="w-full rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm text-foreground"
                  />
                  <Button
                    size="sm"
                    onClick={submitOrgAction}
                    isLoading={actionBusy}
                    disabled={!orgActionTitle.trim() || !orgActionRationale.trim()}
                  >
                    Enact org action
                  </Button>
                </div>
              </Card>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Card title={`Active enforcement & peacekeeping (${data.orgActions.length})`}>
                {data.orgActions.length === 0 ? (
                  <EmptyState
                    title="No active mandates"
                    description="Peacekeeping missions, arms embargoes, ceasefire demands, and suspensions appear here."
                  />
                ) : (
                  <div className="space-y-2">
                    {data.orgActions.map((a) => (
                      <div
                        key={a.id}
                        className="rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{a.title}</span>
                          <Badge color="warning">{a.kind.replace(/_/g, " ")}</Badge>
                        </div>
                        <div className="mt-0.5 text-muted">
                          {a.organizationId} · by {a.proposedByCountry}
                          {a.targetCountryId ? ` → ${a.targetCountryId}` : ""}
                          {a.expiresTurn !== null ? ` · expires turn ${a.expiresTurn}` : ""}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card title={`Compliance alerts (${data.orgCompliance.length})`}>
                {data.orgCompliance.length === 0 ? (
                  <EmptyState
                    title="All members compliant"
                    description="Dues arrears, pledge shortfalls, suspensions, and expulsion eligibility appear here."
                  />
                ) : (
                  <div className="space-y-2">
                    {data.orgCompliance.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-lg border border-card-border bg-card-muted px-3 py-2 text-body-sm"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-foreground">
                            {c.organizationId} · {c.countryId}
                          </span>
                          <Badge color="error">{c.stage.replace(/_/g, " ")}</Badge>
                        </div>
                        <div className="mt-0.5 text-muted">
                          Strikes: {c.strikes} · {c.reasons.join(" ")}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Card title={`Floor speeches & hard vetoes (${data.orgSpeeches.length})`}>
                {data.orgSpeeches.length === 0 ? (
                  <EmptyState
                    title="No floor speeches recorded"
                    description="Vote statements and binding P5 vetoes appear here."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {data.orgSpeeches.slice(0, 12).map((s) => (
                      <div
                        key={s.id}
                        className="border-b border-card-border pb-2.5 last:border-b-0 last:pb-0 text-body-sm"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge color={s.isHardVeto ? "error" : "info"}>
                            {s.isHardVeto ? "HARD VETO" : s.stance}
                          </Badge>
                          <span className="font-mono font-semibold text-foreground">
                            {s.organizationId} · {s.countryId}
                          </span>
                          <span className="text-muted">turn {s.turn}</span>
                        </div>
                        <p className="mt-1 text-foreground">&ldquo;{s.speech}&rdquo;</p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card title={`Summits & communiqués (${data.orgSummits.length})`}>
                {data.orgSummits.length === 0 ? (
                  <EmptyState
                    title="No summit communiqués"
                    description="Hosted security, trade, climate/AI, and crisis summits appear here."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {data.orgSummits.map((s) => (
                      <div
                        key={s.id}
                        className="rounded-lg border border-card-border bg-card-muted p-3 text-body-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{s.title}</span>
                          <Badge color="info">{s.theme.replace(/_/g, " ")}</Badge>
                        </div>
                        <div className="text-muted">
                          {s.organizationId} · hosted by {s.hostCountry} (turn {s.turn})
                        </div>
                        <p className="mt-1 text-foreground">{s.communique}</p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Card
                title="Pending organization ballots"
                action={
                  <Link
                    href="/world/international-organizations"
                    className="text-body-sm text-primary hover:underline"
                  >
                    All orgs →
                  </Link>
                }
              >
                {data.pendingBallots.length === 0 ? (
                  <EmptyState
                    title="No pending ballots"
                    description="International organizations currently have no open votes."
                  />
                ) : (
                  <div className="space-y-2">
                    {data.pendingBallots.map((b) => (
                      <Link
                        key={b.id}
                        href={`/world/international-organizations/${b.organizationId}/overview`}
                        className="flex items-center justify-between rounded-lg border border-card-border bg-card-muted px-3 py-2.5 hover:border-primary/40"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Badge color="info">{b.organizationId}</Badge>
                            <span className="truncate font-medium text-foreground">{b.title}</span>
                          </div>
                          <div className="mt-0.5 text-body-sm text-muted">
                            {b.kind} · {b.voteCount} votes
                            {b.closesOnTurn !== null ? ` · closes turn ${b.closesOnTurn}` : ""}
                          </div>
                        </div>
                        <span className="text-muted">→</span>
                      </Link>
                    ))}
                  </div>
                )}
              </Card>
              <Card title="Diplomatic wire">
                {data.wire.length === 0 ? (
                  <EmptyState
                    title="No diplomatic bulletins"
                    description="Official statements, embargoes, and conflict updates will appear here."
                  />
                ) : (
                  <div className="space-y-3">
                    {data.wire.map((item) => (
                      <div
                        key={item.id}
                        className="border-b border-card-border pb-3 last:border-b-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{item.title}</span>
                          <Badge color="default">{item.category}</Badge>
                        </div>
                        <p className="mt-1 text-body-sm text-muted">{item.excerpt}</p>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCell({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "success" | "warning" | "error";
}) {
  const toneClass =
    tone === "error"
      ? "text-error"
      : tone === "warning"
        ? "text-warning"
        : tone === "success"
          ? "text-success"
          : "text-foreground";
  return (
    <div className="bg-card px-4 py-2.5">
      <div className="text-body-sm font-medium text-muted">{label}</div>
      <div className={`font-mono text-body-lg font-bold tabular-nums ${toneClass}`}>{value}</div>
    </div>
  );
}
