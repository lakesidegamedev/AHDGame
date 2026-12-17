"use client";

import { useCallback, useEffect, useReducer, useState, use } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatPercent } from "@/lib/ui/numbers";

interface ContributionRow {
  kind: "character" | "corporation";
  id: string;
  name: string;
  amount: number;
  share: number;
  lastTurn: number;
}

interface CorporationRow {
  corporationId: string;
  name: string;
  liquidCapital: number;
  countryId: string;
  targetForGroup: { mode: "fixed" | "percent"; amount: number; percent: number } | null;
  contributed: number;
  share: number;
}

interface GroupDetail {
  group: {
    id: string;
    name: string;
    kind: string;
    policyArea: string;
    description: string | null;
    countryId: string;
    headCharacterId: string | null;
    headName: string | null;
    treasury: number;
    actionBudget: number;
    disbursementPct: number;
    scrutiny: number;
    restricted: boolean;
    restrictedUntilTurn: number | null;
    unallocatedReceipts: number;
    alignedSectorTypes: string[];
    sponsored: boolean;
  };
  rules: {
    enabled: boolean;
    localPerAnchor: number;
    minContribution: number;
    maxContribution: number;
    perRaceSpendCap: number;
    minSwayOffer: number;
    maxSwayOffer: number;
    maxSwayOffersPerBill: number;
    scrutinyThreshold: number;
    relationshipMinForOffer: number;
    headChangeThreshold: number;
    maxDisbursementPct: number;
  };
  currentTurn: number;
  viewer: {
    characterId: string;
    isMember: boolean;
    isHead: boolean;
    contribution: { amount: number; share: number };
    corporations: CorporationRow[];
  } | null;
  contributions: ContributionRow[];
  members: Array<{ characterId: string; name: string; joinedTurn: number }>;
  ledger: Array<{
    id: string;
    turn: number;
    createdAt: string;
    type: string;
    direction: "credit" | "debit";
    amount: number;
    actorKind: string | null;
    actorName: string | null;
    targetKind: string | null;
    targetName: string | null;
    billId: string | null;
    memo: string | null;
  }>;
  headVotes: {
    currentHeadCharacterId: string | null;
    winnerCharacterId: string | null;
    totalVotingPower: number;
    candidates: Array<{
      candidateCharacterId: string;
      name: string;
      weight: number;
      share: number;
    }>;
  };
}

interface BillOption {
  billId: string;
  title: string;
  status: string;
  category: string | null;
}

interface SwayTarget {
  kind: "character" | "npp";
  id: string;
  name: string;
  party: string | null;
  officeType: string;
  seatsHeld: number;
  hasVoted: boolean;
}

interface AdCandidate {
  candidateId: string;
  candidateName: string;
  electionId: string;
  electionName: string;
  stateId: string;
}

interface AdQuoteTarget {
  dimension: string;
  bucket: string;
  label: string;
  dimLabel: string;
  cost: number;
  maxCount: number;
  available: boolean;
}

interface AdFormState {
  adCandidates: AdCandidate[];
  adCandidateId: string;
  adDirection: "support" | "oppose";
  adCount: string;
  quotingAds: boolean;
  adQuoteTargets: AdQuoteTarget[];
  adTargetKey: string;
}

const emptyAdQuote = { adQuoteTargets: [], adTargetKey: "" };
const initialAdForm: AdFormState = {
  adCandidates: [],
  adCandidateId: "",
  adDirection: "support",
  adCount: "1",
  quotingAds: false,
  ...emptyAdQuote,
};

type AdFormAction =
  | { type: "candidatesLoaded"; candidates: AdCandidate[] }
  | { type: "candidateChanged"; id: string }
  | { type: "directionChanged"; direction: AdFormState["adDirection"] }
  | { type: "countChanged"; count: string }
  | { type: "quoteRequested" }
  | { type: "quoteLoaded"; targets: AdQuoteTarget[] }
  | { type: "quoteFinished" }
  | { type: "targetSelected"; key: string }
  | { type: "purchaseCompleted" };

function adFormReducer(state: AdFormState, action: AdFormAction): AdFormState {
  switch (action.type) {
    case "candidatesLoaded":
      return { ...state, adCandidates: action.candidates };
    case "candidateChanged":
      return { ...state, adCandidateId: action.id, ...emptyAdQuote };
    case "directionChanged":
      return { ...state, adDirection: action.direction, ...emptyAdQuote };
    case "countChanged":
      return { ...state, adCount: action.count, ...emptyAdQuote };
    case "quoteRequested":
      return { ...state, ...emptyAdQuote, quotingAds: true };
    case "quoteLoaded": {
      const first = action.targets.find((target) => target.available);
      return {
        ...state,
        adQuoteTargets: action.targets,
        adTargetKey: first ? `${first.dimension}:${first.bucket}` : "",
      };
    }
    case "quoteFinished":
      return { ...state, quotingAds: false };
    case "targetSelected":
      return { ...state, adTargetKey: action.key };
    case "purchaseCompleted":
      return { ...state, ...emptyAdQuote };
  }
}

function CorpControls({
  groupId,
  corp,
  rules,
  onDone,
}: {
  groupId: string;
  corp: CorporationRow;
  rules: GroupDetail["rules"];
  onDone: () => Promise<void>;
}) {
  const [amount, setAmount] = useState(String(Math.max(rules.minContribution, 100)));
  const [mode, setMode] = useState<"fixed" | "percent">(corp.targetForGroup?.mode ?? "fixed");
  const [targetValue, setTargetValue] = useState(
    String(corp.targetForGroup?.amount || corp.targetForGroup?.percent || 1)
  );
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function contribute() {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/contribute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contributor: "corporation",
          corporationId: corp.corporationId,
          amount: Number(amount),
        }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not contribute."));
        return;
      }
      setStatus("Corporate contribution recorded.");
      await onDone();
    } catch {
      setStatus("Network error.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTarget() {
    setBusy(true);
    setStatus(null);
    try {
      const body =
        mode === "fixed"
          ? {
              corporationId: corp.corporationId,
              mode,
              amount: Number(targetValue),
            }
          : {
              corporationId: corp.corporationId,
              mode,
              percent: Number(targetValue) / 100,
            };
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not set the target."));
        return;
      }
      setStatus("Lobby target saved.");
      await onDone();
    } catch {
      setStatus("Network error.");
    } finally {
      setBusy(false);
    }
  }

  async function clearTarget() {
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`/api/pacs/${groupId}/corp-target`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ corporationId: corp.corporationId }),
      });
      const json = await response.json();
      if (!response.ok) {
        setStatus(apiErrorText(json, "Could not clear the target."));
        return;
      }
      setStatus("Lobby target cleared.");
      await onDone();
    } catch {
      setStatus("Network error.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-card-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-foreground">{corp.name}</h3>
        <span className="text-body-sm text-muted tabular-nums">
          Cash {formatCount(corp.liquidCapital)} · Contributed {formatCount(corp.contributed)} (
          {formatPercent(corp.share * 100, 1)})
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="text-body-sm text-muted">
          One-time gift
          <input
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            inputMode="numeric"
            className="ml-2 w-28 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
          />
        </label>
        <Button type="button" disabled={busy} onClick={() => void contribute()} variant="secondary">
          Contribute
        </Button>
        <label className="text-body-sm text-muted">
          Target
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as "fixed" | "percent")}
            className="ml-2 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
          >
            <option value="fixed">Fixed per turn</option>
            <option value="percent">Percent of cash</option>
          </select>
          <input
            value={targetValue}
            onChange={(event) => setTargetValue(event.target.value)}
            inputMode="decimal"
            className="ml-2 w-24 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
          />
        </label>
        <Button type="button" disabled={busy} onClick={() => void saveTarget()} variant="secondary">
          Save target
        </Button>
        {corp.targetForGroup && (
          <Button
            type="button"
            disabled={busy}
            onClick={() => void clearTarget()}
            variant="secondary"
          >
            Clear target
          </Button>
        )}
      </div>
      {status && <p className="mt-2 text-body-sm text-muted">{status}</p>}
    </div>
  );
}

export default function PacDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [contributionAmount, setContributionAmount] = useState("");
  const [disbursementDraft, setDisbursementDraft] = useState(0);

  const [bills, setBills] = useState<BillOption[]>([]);
  const [loadingSwayTargets, setLoadingSwayTargets] = useState(false);
  const [swayBillId, setSwayBillId] = useState("");
  const [swayTargets, setSwayTargets] = useState<SwayTarget[]>([]);
  const [swayTargetKey, setSwayTargetKey] = useState("");
  const [swayDirection, setSwayDirection] = useState<"for" | "against">("for");
  const [swayMode, setSwayMode] = useState<"conditional" | "upfront">("conditional");
  const [swayAmount, setSwayAmount] = useState("");

  const [
    { adCandidates, adCandidateId, adDirection, adCount, quotingAds, adQuoteTargets, adTargetKey },
    dispatchAdForm,
  ] = useReducer(adFormReducer, initialAdForm);

  const [headVoter, setHeadVoter] = useState("character");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/pacs/${id}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) {
        setError(apiErrorText(json, "Could not load this political group."));
        return;
      }
      const next = json as GroupDetail;
      setDetail(next);
      setDisbursementDraft(next.group.disbursementPct);
      setSwayAmount((current) => current || String(next.rules.minSwayOffer));
    } catch {
      setError("Could not load this political group.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadHeadOptions = useCallback(async () => {
    if (!detail?.viewer?.isHead) return;
    try {
      const [billsResponse, candidatesResponse] = await Promise.all([
        fetch(`/api/pacs/${id}/sway/bills`, { cache: "no-store" }),
        fetch(`/api/pacs/${id}/ads/options`, { cache: "no-store" }),
      ]);
      if (billsResponse.ok) {
        const json = (await billsResponse.json()) as { bills: BillOption[] };
        setBills(json.bills ?? []);
      }
      if (candidatesResponse.ok) {
        const json = (await candidatesResponse.json()) as { candidates: AdCandidate[] };
        dispatchAdForm({ type: "candidatesLoaded", candidates: json.candidates ?? [] });
      }
    } catch {
      // Secondary panels can stay empty if their options fail to load.
    }
  }, [detail?.viewer?.isHead, id]);

  useEffect(() => {
    void loadHeadOptions();
  }, [loadHeadOptions]);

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

  async function runAction(label: string, fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setActionMessage(null);
    try {
      await fn();
      setActionMessage(label);
      await load();
      await loadHeadOptions();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function loadSwayTargets(billId: string) {
    setSwayBillId(billId);
    setSwayTargets([]);
    setSwayTargetKey("");
    if (!billId) return;
    setLoadingSwayTargets(true);
    try {
      const response = await fetch(`/api/pacs/${id}/sway/options?billId=${billId}`, {
        cache: "no-store",
      });
      const json = await response.json();
      if (!response.ok) {
        setActionMessage(apiErrorText(json, "Could not load bill targets."));
        return;
      }
      const targets = (json.targets as SwayTarget[]).filter((target) => !target.hasVoted);
      setSwayTargets(targets);
      if (targets[0]) setSwayTargetKey(`${targets[0].kind}:${targets[0].id}`);
    } catch {
      setActionMessage("Could not load bill targets.");
    } finally {
      setLoadingSwayTargets(false);
    }
  }

  async function quoteAds() {
    if (!adCandidateId) return;
    const candidate = adCandidates.find((row) => row.candidateId === adCandidateId);
    if (!candidate) return;
    dispatchAdForm({ type: "quoteRequested" });
    try {
      const params = new URLSearchParams({
        candidateId: adCandidateId,
        stateId: candidate.stateId,
        count: adCount,
        direction: adDirection,
      });
      const response = await fetch(`/api/pacs/${id}/ads/quote?${params}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) {
        setActionMessage(apiErrorText(json, "Could not quote ads."));
        return;
      }
      const targets = (json.targets as AdQuoteTarget[]) ?? [];
      dispatchAdForm({ type: "quoteLoaded", targets });
    } catch {
      setActionMessage("Could not quote ads.");
    } finally {
      dispatchAdForm({ type: "quoteFinished" });
    }
  }

  if (loading && !detail) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 p-4">
        <h1 className="text-heading font-semibold">Political group</h1>
        <p className="text-body text-muted">Loading...</p>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 p-4">
        <Link href="/pacs" className="text-body-sm underline">
          Back to PACs
        </Link>
        <p role="alert" className="text-body text-error">
          {error ?? "Political group not found."}
        </p>
      </main>
    );
  }

  const { group, rules, viewer, headVotes } = detail;
  const canContribute = Boolean(viewer?.isMember && rules.enabled);
  const myCorps = viewer?.corporations ?? [];

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/pacs" className="text-body-sm underline">
          Back to PACs
        </Link>
        <span className="text-body-sm text-muted">{group.countryId}</span>
      </div>

      <section className="rounded-xl border border-card-border bg-card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h1 className="text-heading font-semibold text-foreground">{group.name}</h1>
            <p className="text-body-sm text-muted">
              {group.kind} group · {group.policyArea}
              {group.headName ? ` · Head: ${group.headName}` : " · No head"}
            </p>
          </div>
          <div className="text-right text-body-sm text-muted tabular-nums">
            <div>Treasury {formatCount(group.treasury)}</div>
            <div>Actions {group.actionBudget}</div>
          </div>
        </div>
        {group.description && <p className="mt-2 text-body text-muted">{group.description}</p>}
        <div className="mt-3 flex flex-wrap gap-2 text-body-sm">
          <span className="rounded-full border border-card-border px-2 py-0.5">
            Scrutiny {Math.round(group.scrutiny)} / {rules.scrutinyThreshold}
          </span>
          <span className="rounded-full border border-card-border px-2 py-0.5">
            Disbursement {formatPercent(group.disbursementPct * 100, 0)}
          </span>
          <span className="rounded-full border border-card-border px-2 py-0.5">
            Unallocated receipts {formatCount(group.unallocatedReceipts)}
          </span>
          {group.restricted && (
            <span className="rounded-full border border-error/50 px-2 py-0.5 text-error">
              Restricted through turn {group.restrictedUntilTurn ?? "?"}
            </span>
          )}
          {group.alignedSectorTypes.length > 0 && (
            <span className="rounded-full border border-card-border px-2 py-0.5">
              Aligned sectors: {group.alignedSectorTypes.join(", ")}
            </span>
          )}
        </div>
        {actionMessage && (
          <p role="status" className="mt-3 text-body-sm text-muted">
            {actionMessage}
          </p>
        )}
      </section>

      {viewer && rules.enabled && (
        <section className="rounded-xl border border-card-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-body-lg font-semibold text-foreground">
              Membership and contributions
            </h2>
            <div className="flex gap-2">
              {viewer.isMember ? (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction(
                      "Left the group. Contributions and voting power were forfeited.",
                      () => postJson(`/api/pacs/${id}/membership`, "DELETE", undefined)
                    )
                  }
                  variant="secondary"
                >
                  Leave group
                </Button>
              ) : (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction("Joined the group.", () =>
                      postJson(`/api/pacs/${id}/membership`, "POST", undefined)
                    )
                  }
                  variant="secondary"
                >
                  Join group
                </Button>
              )}
            </div>
          </div>
          {!viewer.isMember && (
            <p className="mt-1 text-body-sm text-muted">
              Join to contribute as a player. Players may belong to one political group at a time.
            </p>
          )}
          {canContribute && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-body-sm text-muted">
                Campaign funds
                <input
                  value={contributionAmount}
                  onChange={(event) => setContributionAmount(event.target.value)}
                  inputMode="numeric"
                  placeholder={`${rules.minContribution} to ${rules.maxContribution}`}
                  className="ml-2 w-36 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                />
              </label>
              <Button
                type="button"
                disabled={busy || !contributionAmount}
                onClick={() =>
                  void runAction("Player contribution recorded.", () =>
                    postJson(`/api/pacs/${id}/contribute`, "POST", {
                      contributor: "character",
                      amount: Number(contributionAmount),
                    })
                  )
                }
              >
                Contribute
              </Button>
              <span className="text-body-sm text-muted tabular-nums">
                Your gifts: {formatCount(viewer.contribution.amount)} (
                {formatPercent(viewer.contribution.share * 100, 1)} voting power)
              </span>
            </div>
          )}
          {myCorps.length > 0 && (
            <div className="mt-4 space-y-2">
              <h3 className="text-body-lg font-semibold text-foreground">Corporations you run</h3>
              {myCorps.map((corp) => (
                <CorpControls
                  key={corp.corporationId}
                  groupId={id}
                  corp={corp}
                  rules={rules}
                  onDone={load}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {viewer?.isHead && rules.enabled && (
        <section className="space-y-4 rounded-xl border border-card-border bg-card p-4">
          <h2 className="text-body-lg font-semibold text-foreground">Lobby head powers</h2>

          <div className="space-y-2">
            <h3 className="text-body-lg font-semibold text-foreground">
              Campaign fund disbursement
            </h3>
            <p className="text-body-sm text-muted">
              Share of each turn&apos;s incoming contributions paid pro-rata to player donors.
              Corporations never receive payouts.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="range"
                min={0}
                max={Math.round(rules.maxDisbursementPct * 100)}
                value={Math.round(disbursementDraft * 100)}
                onChange={(event) => setDisbursementDraft(Number(event.target.value) / 100)}
              />
              <span className="text-body-sm tabular-nums">
                {formatPercent(disbursementDraft * 100, 0)}
              </span>
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  void runAction("Disbursement slider updated.", () =>
                    postJson(`/api/pacs/${id}/disbursement`, "PATCH", {
                      disbursementPct: disbursementDraft,
                    })
                  )
                }
                variant="secondary"
              >
                Save slider
              </Button>
            </div>
          </div>

          <div className="space-y-2 border-t border-card-border pt-4">
            <h3 className="text-body-lg font-semibold text-foreground">
              Offer campaign funds to sway a bill
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                value={swayBillId}
                aria-label="Bill"
                disabled={busy || loadingSwayTargets}
                onChange={(event) => void loadSwayTargets(event.target.value)}
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                <option value="">Select a bill</option>
                {bills.map((bill) => (
                  <option key={bill.billId} value={bill.billId}>
                    {bill.title} ({bill.status})
                  </option>
                ))}
              </select>
              <select
                value={swayTargetKey}
                aria-label="Legislator"
                onChange={(event) => setSwayTargetKey(event.target.value)}
                disabled={swayTargets.length === 0}
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                {swayTargets.length === 0 && <option value="">Select a bill first</option>}
                {swayTargets.map((target) => (
                  <option key={`${target.kind}:${target.id}`} value={`${target.kind}:${target.id}`}>
                    {target.name} {target.party ? `(${target.party})` : ""} · {target.officeType}
                  </option>
                ))}
              </select>
              <select
                value={swayDirection}
                onChange={(event) => setSwayDirection(event.target.value as "for" | "against")}
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                <option value="for">Offer to vote for</option>
                <option value="against">Offer to vote against</option>
              </select>
              <select
                value={swayMode}
                onChange={(event) => setSwayMode(event.target.value as "conditional" | "upfront")}
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                <option value="conditional">Conditional escrow (paid on the vote)</option>
                <option value="upfront">Upfront payment (break damages relationship)</option>
              </select>
              <label className="text-body-sm text-muted">
                Amount
                <input
                  value={swayAmount}
                  onChange={(event) => setSwayAmount(event.target.value)}
                  inputMode="numeric"
                  className="ml-2 w-36 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                />
              </label>
              <Button
                type="button"
                disabled={busy || !swayBillId || !swayTargetKey || !swayAmount}
                onClick={() => {
                  const [targetKind, targetId] = swayTargetKey.split(":");
                  void runAction("Sway offer placed.", () =>
                    postJson(`/api/pacs/${id}/sway`, "POST", {
                      billId: swayBillId,
                      targetKind,
                      targetId,
                      direction: swayDirection,
                      mode: swayMode,
                      amount: Number(swayAmount),
                    })
                  );
                }}
              >
                Offer funds
              </Button>
            </div>
            <p className="text-body-sm text-muted">
              Offers {formatCount(rules.minSwayOffer)} to {formatCount(rules.maxSwayOffer)}. Up to{" "}
              {rules.maxSwayOffersPerBill} active offers per bill. NPP legislators decide
              automatically; player legislators accept on the bill page.
            </p>
          </div>

          <div className="space-y-2 border-t border-card-border pt-4">
            <h3 className="text-body-lg font-semibold text-foreground">
              Buy disclosed campaign ads
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                value={adCandidateId}
                aria-label="Candidate"
                disabled={busy || quotingAds}
                onChange={(event) =>
                  dispatchAdForm({ type: "candidateChanged", id: event.target.value })
                }
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                <option value="">Select a candidate</option>
                {adCandidates.map((candidate) => (
                  <option key={candidate.candidateId} value={candidate.candidateId}>
                    {candidate.candidateName} · {candidate.electionName}
                  </option>
                ))}
              </select>
              <select
                value={adDirection}
                aria-label="Ad direction"
                disabled={busy || quotingAds}
                onChange={(event) =>
                  dispatchAdForm({
                    type: "directionChanged",
                    direction: event.target.value as AdFormState["adDirection"],
                  })
                }
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              >
                <option value="support">Support</option>
                <option value="oppose">Oppose</option>
              </select>
              <label className="text-body-sm text-muted">
                Actions
                <input
                  value={adCount}
                  disabled={busy || quotingAds}
                  onChange={(event) =>
                    dispatchAdForm({ type: "countChanged", count: event.target.value })
                  }
                  inputMode="numeric"
                  className="ml-2 w-24 rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                />
              </label>
              <Button
                type="button"
                disabled={
                  busy ||
                  quotingAds ||
                  !adCandidateId ||
                  !/^[1-9]\d?$/.test(adCount) ||
                  Number(adCount) > 50
                }
                onClick={() => void quoteAds()}
                variant="secondary"
              >
                Quote targets
              </Button>
              <select
                value={adTargetKey}
                aria-label="Ad audience"
                onChange={(event) =>
                  dispatchAdForm({ type: "targetSelected", key: event.target.value })
                }
                disabled={adQuoteTargets.length === 0}
                className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground sm:col-span-2"
              >
                {adQuoteTargets.length === 0 && <option value="">Quote a candidate first</option>}
                {adQuoteTargets.map((target) => (
                  <option
                    key={`${target.dimension}:${target.bucket}`}
                    value={`${target.dimension}:${target.bucket}`}
                    disabled={!target.available}
                  >
                    {target.dimLabel}: {target.label} · {formatCount(target.cost)} each · max{" "}
                    {target.maxCount}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                disabled={busy || !adCandidateId || !adTargetKey}
                onClick={() => {
                  const candidate = adCandidates.find((row) => row.candidateId === adCandidateId);
                  if (!candidate) return;
                  const [dimension, bucket] = adTargetKey.split(":");
                  void runAction("Campaign ad purchased.", async () => {
                    await postJson(`/api/pacs/${id}/ads`, "POST", {
                      candidateId: adCandidateId,
                      stateId: candidate.stateId,
                      dimension,
                      bucket,
                      count: Number(adCount),
                      direction: adDirection,
                    });
                    dispatchAdForm({ type: "purchaseCompleted" });
                  });
                }}
              >
                Buy ad
              </Button>
            </div>
            <p className="text-body-sm text-muted">
              Race spending cap {formatCount(rules.perRaceSpendCap)} per election. Ads use the
              campaign targeting price and decay like campaign ads.
            </p>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="text-body-lg font-semibold text-foreground">Lobby leadership</h2>
        {group.sponsored ? (
          <p className="mt-1 text-body-sm text-muted">
            This PAC is sponsored by its party or union. Its head follows the current sponsor
            leadership and is not set by a member vote.
          </p>
        ) : (
          <>
            <p className="mt-1 text-body-sm text-muted">
              Rolling dollar-weighted member vote. Any candidate with more than{" "}
              {formatPercent(rules.headChangeThreshold * 100, 0)} of voting power becomes head.
            </p>
            {headVotes.candidates.length > 0 && (
              <ul className="mt-2 space-y-1 text-body-sm">
                {headVotes.candidates.map((candidate) => (
                  <li key={candidate.candidateCharacterId} className="flex justify-between gap-2">
                    <span>
                      {candidate.name}
                      {candidate.candidateCharacterId === headVotes.currentHeadCharacterId
                        ? " (head)"
                        : ""}
                    </span>
                    <span className="text-muted tabular-nums">
                      {formatPercent(candidate.share * 100, 1)} ({formatCount(candidate.weight)})
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {viewer && (
              <div className="mt-3 space-y-2">
                {myCorps.some((corp) => corp.contributed > 0) && (
                  <select
                    value={headVoter}
                    onChange={(event) => setHeadVoter(event.target.value)}
                    className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
                  >
                    <option value="character">Vote as myself</option>
                    {myCorps
                      .filter((corp) => corp.contributed > 0)
                      .map((corp) => (
                        <option key={corp.corporationId} value={`corp:${corp.corporationId}`}>
                          Vote for {corp.name}
                        </option>
                      ))}
                  </select>
                )}
                <div className="flex flex-wrap gap-2">
                  {detail.members.map((member) => (
                    <Button
                      key={member.characterId}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const corpId = headVoter.startsWith("corp:")
                          ? headVoter.slice(5)
                          : undefined;
                        void runAction(`Voted for ${member.name} as lobby head.`, () =>
                          postJson(`/api/pacs/${id}/head-vote`, "POST", {
                            voter: corpId ? "corporation" : "character",
                            corporationId: corpId,
                            candidateCharacterId: member.characterId,
                          })
                        );
                      }}
                      variant="secondary"
                    >
                      Vote {member.name}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-card-border bg-card p-4">
          <h2 className="text-body-lg font-semibold text-foreground">Donors and voting power</h2>
          {detail.contributions.length === 0 ? (
            <p className="mt-2 text-body-sm text-muted">No contributions yet.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-body-sm">
              {detail.contributions.map((entry) => (
                <li key={`${entry.kind}:${entry.id}`} className="flex justify-between gap-2">
                  <span>
                    {entry.name} ({entry.kind})
                  </span>
                  <span className="text-muted tabular-nums">
                    {formatCount(entry.amount)} · {formatPercent(entry.share * 100, 1)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-xl border border-card-border bg-card p-4">
          <h2 className="text-body-lg font-semibold text-foreground">Members</h2>
          {detail.members.length === 0 ? (
            <p className="mt-2 text-body-sm text-muted">No player members yet.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-body-sm">
              {detail.members.map((member) => (
                <li key={member.characterId} className="flex justify-between gap-2">
                  <span>{member.name}</span>
                  <span className="text-muted">Joined turn {member.joinedTurn}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="text-body-lg font-semibold text-foreground">Public ledger</h2>
        {detail.ledger.length === 0 ? (
          <p className="mt-2 text-body-sm text-muted">No ledger entries yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-body-sm">
              <thead>
                <tr className="text-left text-muted">
                  <th className="pr-3">Turn</th>
                  <th className="pr-3">Type</th>
                  <th className="pr-3">Amount</th>
                  <th className="pr-3">Actor</th>
                  <th className="pr-3">Target</th>
                  <th>Memo</th>
                </tr>
              </thead>
              <tbody>
                {detail.ledger.map((entry) => (
                  <tr key={entry.id} className="border-t border-card-border">
                    <td className="pr-3 tabular-nums">{entry.turn}</td>
                    <td className="pr-3">{entry.type}</td>
                    <td className="pr-3 tabular-nums">
                      {entry.direction === "debit" ? "-" : "+"}
                      {formatCount(entry.amount)}
                    </td>
                    <td className="pr-3">{entry.actorName ?? ""}</td>
                    <td className="pr-3">{entry.targetName ?? ""}</td>
                    <td>{entry.memo ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
