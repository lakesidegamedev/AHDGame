"use client";

import { useCallback, useEffect, useReducer, useState, use } from "react";
import Link from "next/link";
import { Button, Input, Label } from "@/components/ui";
import { PoliticalGroupLogo, type GroupLogoSponsor } from "@/components/pacs/PoliticalGroupLogo";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  billStatusLabel,
  contributionKindLabel,
  corpTargetModeLabel,
  countryLabel,
  entityHref,
  ledgerActorKindLabel,
  ledgerTypeLabel,
  officeTypeLabel,
  policyAreaLabel,
  politicalGroupKindDescription,
  politicalGroupKindLabel,
  swayDirectionLabel,
  swayModeLabel,
} from "@/lib/pacs/labels";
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
    headHref: string | null;
    sponsor: GroupLogoSponsor | null;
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
    actorId: string | null;
    actorName: string | null;
    targetKind: string | null;
    targetId: string | null;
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

const FIELD_CLASS =
  "min-h-11 w-full rounded-lg border border-card-border bg-card px-3 py-2 text-base text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary sm:text-body";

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
    corp.targetForGroup
      ? String(
          corp.targetForGroup.mode === "percent"
            ? Math.round(corp.targetForGroup.percent * 10000) / 100
            : corp.targetForGroup.amount
        )
      : "1"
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
      setStatus("One-time gift recorded.");
      await onDone();
    } catch {
      setStatus("Network error. The gift was not recorded.");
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
        setStatus(apiErrorText(json, "Could not set the recurring target."));
        return;
      }
      setStatus("Recurring target saved. This company will give to the group every turn.");
      await onDone();
    } catch {
      setStatus("Network error. The recurring target was not saved.");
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
        setStatus(apiErrorText(json, "Could not clear the recurring target."));
        return;
      }
      setStatus("Recurring target cleared.");
      await onDone();
    } catch {
      setStatus("Network error. The recurring target was not cleared.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-card-border bg-background/40 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="text-body font-semibold text-foreground">
          <Link
            href={`/corporation/${corp.corporationId}`}
            className="text-primary-ink hover:underline"
          >
            {corp.name}
          </Link>
        </h4>
        <p className="text-body-sm text-muted tabular-nums">
          Available {formatCount(corp.liquidCapital)} · Given {formatCount(corp.contributed)} (
          {formatPercent(corp.share * 100, 1)} voting power)
        </p>
      </div>

      {corp.targetForGroup && (
        <p className="mt-2 text-body-sm text-muted">
          Current recurring target:{" "}
          <span className="font-medium text-foreground">
            {corp.targetForGroup.mode === "percent"
              ? `${Math.round(corp.targetForGroup.percent * 10000) / 100}% of company cash each turn`
              : `${formatCount(corp.targetForGroup.amount)} each turn`}
          </span>
        </p>
      )}

      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <h5 className="text-body-sm font-semibold text-foreground">One-time gift</h5>
          <p className="text-body-sm text-muted">
            Sent immediately. Allowed range: {formatCount(rules.minContribution)} to{" "}
            {formatCount(rules.maxContribution)}.
          </p>
          <div>
            <Label htmlFor={`corp-gift-${corp.corporationId}`}>Gift amount</Label>
            <Input
              id={`corp-gift-${corp.corporationId}`}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="numeric"
              placeholder="Amount"
              className="text-base sm:text-body"
            />
          </div>
          <Button
            type="button"
            size="lg"
            disabled={busy}
            onClick={() => void contribute()}
            variant="secondary"
          >
            Give one-time gift
          </Button>
        </div>

        <div className="space-y-2 border-t border-card-border pt-4 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
          <h5 className="text-body-sm font-semibold text-foreground">Recurring target</h5>
          <p className="text-body-sm text-muted">
            Sends money to this group every turn until you change or clear it.
          </p>
          <div>
            <Label htmlFor={`corp-target-mode-${corp.corporationId}`}>How much each turn</Label>
            <select
              id={`corp-target-mode-${corp.corporationId}`}
              value={mode}
              onChange={(event) => setMode(event.target.value as "fixed" | "percent")}
              className={FIELD_CLASS}
            >
              <option value="fixed">{corpTargetModeLabel("fixed")}</option>
              <option value="percent">{corpTargetModeLabel("percent")}</option>
            </select>
          </div>
          <div>
            <Label htmlFor={`corp-target-value-${corp.corporationId}`}>
              {mode === "percent" ? "Share of company cash (%)" : "Amount each turn"}
            </Label>
            <Input
              id={`corp-target-value-${corp.corporationId}`}
              value={targetValue}
              onChange={(event) => setTargetValue(event.target.value)}
              inputMode="decimal"
              className="text-base sm:text-body"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="lg"
              disabled={busy}
              onClick={() => void saveTarget()}
              variant="secondary"
            >
              Save recurring target
            </Button>
            {corp.targetForGroup && (
              <Button
                type="button"
                size="lg"
                disabled={busy}
                onClick={() => void clearTarget()}
                variant="ghost"
              >
                Clear target
              </Button>
            )}
          </div>
        </div>
      </div>
      {status && (
        <p role="status" className="mt-3 text-body-sm text-muted">
          {status}
        </p>
      )}
    </div>
  );
}

function LedgerAmount({ direction, amount }: { direction: "credit" | "debit"; amount: number }) {
  return (
    <span
      className={`shrink-0 text-body font-semibold tabular-nums ${
        direction === "credit" ? "text-success" : "text-foreground"
      }`}
    >
      {direction === "debit" ? "−" : "+"}
      {formatCount(amount)}
    </span>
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
  const [headCandidateId, setHeadCandidateId] = useState("");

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
      setHeadCandidateId((current) =>
        next.members.some((member) => member.characterId === current) ? current : ""
      );
      setHeadVoter((current) =>
        current === "character" ||
        next.viewer?.corporations.some((corp) => `corp:${corp.corporationId}` === current)
          ? current
          : "character"
      );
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
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-6">
        <h1 className="text-heading font-semibold">Political group</h1>
        <p className="text-body text-muted">Loading political group...</p>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-6">
        <Link href="/pacs" className="text-body-sm font-medium text-primary-ink hover:underline">
          Back to all groups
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
  const headHref =
    group.headHref ?? (group.headCharacterId ? `/character/${group.headCharacterId}` : null);
  const kindLabel = politicalGroupKindLabel(group.kind);
  const focusLabel = policyAreaLabel(group.policyArea);
  const contributionCount = detail.contributions.length;
  const memberCount = detail.members.length;

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/pacs"
          className="inline-flex min-h-9 items-center text-body-sm font-medium text-primary-ink hover:underline"
        >
          Back to all groups
        </Link>
        <span className="text-body-sm text-muted">{countryLabel(group.countryId)}</span>
      </div>

      <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <PoliticalGroupLogo
            name={group.name}
            kind={group.kind}
            policyArea={group.policyArea}
            sponsor={group.sponsor}
            countryId={group.countryId}
            size="lg"
          />
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-heading font-semibold text-foreground">{group.name}</h1>
            <p className="mt-1 text-body-sm text-muted">
              {kindLabel} · {focusLabel}
            </p>
            {group.description && (
              <p className="mt-2 break-words text-body text-foreground/90">{group.description}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted">
              {group.sponsor && (
                <span>
                  Sponsored by{" "}
                  <Link
                    href={group.sponsor.href}
                    className="font-medium text-primary-ink hover:underline"
                  >
                    {group.sponsor.name}
                  </Link>
                </span>
              )}
              {headHref ? (
                <span>
                  Led by{" "}
                  <Link href={headHref} className="font-medium text-primary-ink hover:underline">
                    {group.headName ?? "Player"}
                  </Link>
                </span>
              ) : (
                <span>No head yet</span>
              )}
            </div>
            <p className="mt-2 text-body-sm text-muted">
              {politicalGroupKindDescription(group.kind)}
            </p>
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-card-border pt-4 sm:grid-cols-4">
          <div>
            <dt className="text-body-sm text-muted">Treasury</dt>
            <dd className="mt-0.5 text-body font-semibold tabular-nums">
              {formatCount(group.treasury)}
            </dd>
          </div>
          <div>
            <dt className="text-body-sm text-muted">Action points</dt>
            <dd className="mt-0.5 text-body font-semibold tabular-nums">{group.actionBudget}</dd>
          </div>
          <div>
            <dt className="text-body-sm text-muted">Members</dt>
            <dd className="mt-0.5 text-body font-semibold tabular-nums">{memberCount}</dd>
          </div>
          <div>
            <dt className="text-body-sm text-muted">Donors</dt>
            <dd className="mt-0.5 text-body font-semibold tabular-nums">{contributionCount}</dd>
          </div>
        </dl>

        <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-body-sm text-muted">
          <span>
            Member payout share:{" "}
            <span className="font-medium text-foreground">
              {formatPercent(group.disbursementPct * 100, 0)}
            </span>
          </span>
          <span>
            Public scrutiny:{" "}
            <span className="font-medium text-foreground">
              {Math.round(group.scrutiny)} of {rules.scrutinyThreshold}
            </span>
          </span>
          <span>
            Receipts waiting for payout:{" "}
            <span className="font-medium text-foreground tabular-nums">
              {formatCount(group.unallocatedReceipts)}
            </span>
          </span>
          {group.alignedSectorTypes.length > 0 && (
            <span>
              Aligned industries:{" "}
              <span className="font-medium text-foreground">
                {group.alignedSectorTypes.map((sector) => policyAreaLabel(sector)).join(", ")}
              </span>
            </span>
          )}
        </div>

        {group.restricted && (
          <p className="mt-3 rounded-lg border border-error/50 p-2.5 text-body-sm text-error">
            This group is under scrutiny and cannot lobby or run ads through turn{" "}
            {group.restrictedUntilTurn ?? "?"}.
          </p>
        )}
        {actionMessage && (
          <p role="status" className="mt-3 text-body-sm text-muted">
            {actionMessage}
          </p>
        )}
      </section>

      {!rules.enabled && (
        <p className="rounded-xl border border-card-border bg-card p-4 text-body text-muted">
          Political groups are not enabled in this country.
        </p>
      )}

      {rules.enabled && !viewer && (
        <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <h2 className="text-body-lg font-semibold text-foreground">Get involved</h2>
          <p className="mt-1 text-body-sm text-muted">
            Sign in with a character to join this group, give campaign funds, run a company, or vote
            for its head.
          </p>
          <Link
            href="/login"
            className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-foreground hover:border-muted/40 hover:bg-card/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            Sign in
          </Link>
        </section>
      )}

      {viewer && rules.enabled && (
        <section className="space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-body-lg font-semibold text-foreground">Your membership</h2>
              <p className="mt-1 text-body-sm text-muted">
                {viewer.isMember
                  ? "You are a member. You can give campaign funds, vote for the head, and receive member payouts."
                  : "You are not a member yet. Join to give campaign funds as a player and vote for the head."}
              </p>
            </div>
            {viewer.isMember ? (
              <Button
                type="button"
                size="lg"
                disabled={busy}
                onClick={() =>
                  void runAction(
                    "You left the group. Your contributions and voting power were forfeited.",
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
                size="lg"
                disabled={busy}
                onClick={() =>
                  void runAction("You joined the group.", () =>
                    postJson(`/api/pacs/${id}/membership`, "POST", undefined)
                  )
                }
              >
                Join group
              </Button>
            )}
          </div>

          {!viewer.isMember && (
            <p className="text-body-sm text-muted">
              A player can belong to only one group at a time. You can still give through a company
              you run without joining.
            </p>
          )}

          {canContribute && (
            <div className="rounded-lg border border-card-border bg-background/40 p-3 sm:p-4">
              <h3 className="text-body font-semibold text-foreground">Player contribution</h3>
              <p className="mt-1 text-body-sm text-muted">
                Gifts come from your campaign funds and add to your voting power in this group.
              </p>
              <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1">
                  <Label htmlFor="pac-contribution-amount">Campaign funds to give</Label>
                  <Input
                    id="pac-contribution-amount"
                    value={contributionAmount}
                    onChange={(event) => setContributionAmount(event.target.value)}
                    inputMode="numeric"
                    placeholder={`${rules.minContribution} to ${rules.maxContribution}`}
                    className="text-base sm:text-body"
                  />
                </div>
                <Button
                  type="button"
                  size="lg"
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
                  Give campaign funds
                </Button>
              </div>
              <p className="mt-2 text-body-sm text-muted tabular-nums">
                Your total gifts: {formatCount(viewer.contribution.amount)} (
                {formatPercent(viewer.contribution.share * 100, 1)} voting power)
              </p>
            </div>
          )}

          {myCorps.length > 0 && (
            <div className="space-y-3">
              <div>
                <h3 className="text-body font-semibold text-foreground">Companies you run</h3>
                <p className="mt-1 text-body-sm text-muted">
                  Companies can give once or set a recurring target. Companies do not receive member
                  payouts.
                </p>
              </div>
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
        <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <h2 className="text-body-lg font-semibold text-foreground">Lobby leader tools</h2>
          <p className="mt-1 text-body-sm text-muted">
            These controls are only available to the group head.
          </p>

          <div className="mt-4 space-y-3">
            <details className="rounded-lg border border-card-border bg-background/30 p-3 sm:p-4">
              <summary className="cursor-pointer text-body font-semibold text-foreground">
                Set member payout share
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-body-sm text-muted">
                  Each turn, this share of new contributions is paid pro rata to player donors.
                  Companies never receive a payout. The maximum is{" "}
                  {formatPercent(rules.maxDisbursementPct * 100, 0)}.
                </p>
                <div>
                  <Label htmlFor="pac-disbursement-slider">Payout share</Label>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <input
                      id="pac-disbursement-slider"
                      type="range"
                      min={0}
                      max={Math.round(rules.maxDisbursementPct * 100)}
                      value={Math.round(disbursementDraft * 100)}
                      onChange={(event) => setDisbursementDraft(Number(event.target.value) / 100)}
                      className="w-full accent-primary"
                    />
                    <span className="min-w-12 text-body font-semibold tabular-nums">
                      {formatPercent(disbursementDraft * 100, 0)}
                    </span>
                  </div>
                </div>
                <Button
                  type="button"
                  size="lg"
                  disabled={busy}
                  onClick={() =>
                    void runAction("Member payout share updated.", () =>
                      postJson(`/api/pacs/${id}/disbursement`, "PATCH", {
                        disbursementPct: disbursementDraft,
                      })
                    )
                  }
                  variant="secondary"
                >
                  Save payout share
                </Button>
              </div>
            </details>

            <details className="rounded-lg border border-card-border bg-background/30 p-3 sm:p-4">
              <summary className="cursor-pointer text-body font-semibold text-foreground">
                Sway a bill with campaign funds
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-body-sm text-muted">
                  Offer a legislator campaign funds to vote for or against a bill. A{" "}
                  {swayModeLabel("conditional").toLowerCase()} offer is held in escrow until the
                  ballot closes and pays only if the final vote matches. A{" "}
                  {swayModeLabel("upfront").toLowerCase()} offer pays immediately and damages the
                  relationship if the pledge is broken.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="sway-bill">Bill</Label>
                    <select
                      id="sway-bill"
                      value={swayBillId}
                      disabled={busy || loadingSwayTargets}
                      onChange={(event) => void loadSwayTargets(event.target.value)}
                      className={FIELD_CLASS}
                    >
                      <option value="">Select a bill</option>
                      {bills.map((bill) => (
                        <option key={bill.billId} value={bill.billId}>
                          {bill.title} · {billStatusLabel(bill.status)}
                        </option>
                      ))}
                    </select>
                    {swayBillId && (
                      <Link
                        href={`/congress/bills/${swayBillId}`}
                        className="mt-1 inline-block text-body-sm font-medium text-primary-ink hover:underline"
                      >
                        Open this bill
                      </Link>
                    )}
                  </div>
                  <div>
                    <Label htmlFor="sway-target">Legislator</Label>
                    <select
                      id="sway-target"
                      value={swayTargetKey}
                      onChange={(event) => setSwayTargetKey(event.target.value)}
                      disabled={swayTargets.length === 0}
                      className={FIELD_CLASS}
                    >
                      {swayTargets.length === 0 && (
                        <option value="">
                          {loadingSwayTargets ? "Loading legislators..." : "Select a bill first"}
                        </option>
                      )}
                      {swayTargets.map((target) => (
                        <option
                          key={`${target.kind}:${target.id}`}
                          value={`${target.kind}:${target.id}`}
                        >
                          {target.name}
                          {target.party ? ` (${target.party})` : ""} ·{" "}
                          {officeTypeLabel(target.officeType)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="sway-direction">Pledged vote</Label>
                    <select
                      id="sway-direction"
                      value={swayDirection}
                      onChange={(event) =>
                        setSwayDirection(event.target.value as "for" | "against")
                      }
                      className={FIELD_CLASS}
                    >
                      <option value="for">{swayDirectionLabel("for")}</option>
                      <option value="against">{swayDirectionLabel("against")}</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="sway-mode">Payment</Label>
                    <select
                      id="sway-mode"
                      value={swayMode}
                      onChange={(event) =>
                        setSwayMode(event.target.value as "conditional" | "upfront")
                      }
                      className={FIELD_CLASS}
                    >
                      <option value="conditional">
                        {swayModeLabel("conditional")}: paid only if the vote is delivered
                      </option>
                      <option value="upfront">
                        {swayModeLabel("upfront")}: paid now; breaking it damages the relationship
                      </option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="sway-amount">Offer amount</Label>
                    <Input
                      id="sway-amount"
                      value={swayAmount}
                      onChange={(event) => setSwayAmount(event.target.value)}
                      inputMode="numeric"
                      className="text-base sm:text-body"
                    />
                  </div>
                </div>
                <Button
                  type="button"
                  size="lg"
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
                  Make sway offer
                </Button>
                <p className="text-body-sm text-muted">
                  Offers must be between {formatCount(rules.minSwayOffer)} and{" "}
                  {formatCount(rules.maxSwayOffer)}. Up to {rules.maxSwayOffersPerBill} active
                  offers per bill. NPP legislators decide automatically. Player legislators accept
                  or reject on the bill page.
                </p>
              </div>
            </details>

            <details className="rounded-lg border border-card-border bg-background/30 p-3 sm:p-4">
              <summary className="cursor-pointer text-body font-semibold text-foreground">
                Buy disclosed campaign ads
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-body-sm text-muted">
                  Ads show who paid for them and use the same targeting prices and decay as player
                  campaign ads.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <Label htmlFor="ad-candidate">Candidate</Label>
                    <select
                      id="ad-candidate"
                      value={adCandidateId}
                      disabled={busy || quotingAds}
                      onChange={(event) =>
                        dispatchAdForm({ type: "candidateChanged", id: event.target.value })
                      }
                      className={FIELD_CLASS}
                    >
                      <option value="">Select a candidate</option>
                      {adCandidates.map((candidate) => (
                        <option key={candidate.candidateId} value={candidate.candidateId}>
                          {candidate.candidateName} · {candidate.electionName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="ad-direction">Ad goal</Label>
                    <select
                      id="ad-direction"
                      value={adDirection}
                      disabled={busy || quotingAds}
                      onChange={(event) =>
                        dispatchAdForm({
                          type: "directionChanged",
                          direction: event.target.value as AdFormState["adDirection"],
                        })
                      }
                      className={FIELD_CLASS}
                    >
                      <option value="support">Support the candidate</option>
                      <option value="oppose">Oppose the candidate</option>
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="ad-count">Number of ads</Label>
                    <Input
                      id="ad-count"
                      value={adCount}
                      disabled={busy || quotingAds}
                      onChange={(event) =>
                        dispatchAdForm({ type: "countChanged", count: event.target.value })
                      }
                      inputMode="numeric"
                      className="text-base sm:text-body"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <Button
                      type="button"
                      size="lg"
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
                      {quotingAds ? "Getting prices..." : "Get ad prices"}
                    </Button>
                  </div>
                  <div className="sm:col-span-2">
                    <Label htmlFor="ad-target">Audience</Label>
                    <select
                      id="ad-target"
                      value={adTargetKey}
                      onChange={(event) =>
                        dispatchAdForm({ type: "targetSelected", key: event.target.value })
                      }
                      disabled={adQuoteTargets.length === 0}
                      className={FIELD_CLASS}
                    >
                      {adQuoteTargets.length === 0 && <option value="">Get prices first</option>}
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
                  </div>
                </div>
                <Button
                  type="button"
                  size="lg"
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
                  Buy ads
                </Button>
                <p className="text-body-sm text-muted">
                  Election spending cap: {formatCount(rules.perRaceSpendCap)} per race. Highest
                  scrutiny can restrict this group from running ads.
                </p>
              </div>
            </details>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
        <h2 className="text-body-lg font-semibold text-foreground">Group leadership</h2>
        {group.sponsored ? (
          <p className="mt-1 text-body-sm text-muted">
            This group is sponsored by {group.sponsor ? group.sponsor.name : "a party or union"}.
            Its head follows the current sponsor leadership and is not chosen by a member vote.
          </p>
        ) : (
          <>
            <p className="mt-1 text-body-sm text-muted">
              Members cast a rolling dollar-weighted vote. A candidate becomes head when they hold
              more than {formatPercent(rules.headChangeThreshold * 100, 0)} of voting power.
            </p>
            {headVotes.candidates.length > 0 && (
              <ul className="mt-3 divide-y divide-card-border border-y border-card-border">
                {headVotes.candidates.map((candidate) => (
                  <li
                    key={candidate.candidateCharacterId}
                    className="flex flex-col gap-1 py-2 text-body-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                  >
                    <span className="min-w-0 break-words">
                      <Link
                        href={`/character/${candidate.candidateCharacterId}`}
                        className="font-medium text-primary-ink hover:underline"
                      >
                        {candidate.name}
                      </Link>
                      {candidate.candidateCharacterId === headVotes.currentHeadCharacterId && (
                        <span className="ml-1.5 text-muted">Current head</span>
                      )}
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">
                      {formatPercent(candidate.share * 100, 1)} of voting power ·{" "}
                      {formatCount(candidate.weight)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {viewer ? (
              <div className="mt-4 space-y-3">
                <h3 className="text-body font-semibold text-foreground">Vote for the head</h3>
                {myCorps.some((corp) => corp.contributed > 0) && (
                  <div>
                    <Label htmlFor="head-voter">Voting as</Label>
                    <select
                      id="head-voter"
                      value={headVoter}
                      onChange={(event) => setHeadVoter(event.target.value)}
                      className={FIELD_CLASS}
                    >
                      <option value="character">Myself</option>
                      {myCorps
                        .filter((corp) => corp.contributed > 0)
                        .map((corp) => (
                          <option key={corp.corporationId} value={`corp:${corp.corporationId}`}>
                            {corp.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
                {detail.members.length > 0 ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="min-w-0 flex-1">
                      <Label htmlFor="head-candidate">Candidate</Label>
                      <select
                        id="head-candidate"
                        value={headCandidateId}
                        onChange={(event) => setHeadCandidateId(event.target.value)}
                        className={FIELD_CLASS}
                      >
                        <option value="">Choose a member</option>
                        {detail.members.map((member) => (
                          <option key={member.characterId} value={member.characterId}>
                            {member.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <Button
                      type="button"
                      size="lg"
                      disabled={busy || !headCandidateId}
                      onClick={() => {
                        const corpId = headVoter.startsWith("corp:")
                          ? headVoter.slice(5)
                          : undefined;
                        const candidate = detail.members.find(
                          (member) => member.characterId === headCandidateId
                        );
                        if (!candidate) return;
                        void runAction(`Voted for ${candidate.name} as group head.`, () =>
                          postJson(`/api/pacs/${id}/head-vote`, "POST", {
                            voter: corpId ? "corporation" : "character",
                            corporationId: corpId,
                            candidateCharacterId: candidate.characterId,
                          })
                        );
                      }}
                    >
                      Cast leadership vote
                    </Button>
                  </div>
                ) : (
                  <p className="text-body-sm text-muted">
                    No player members can be candidates yet.
                  </p>
                )}
                <p className="text-body-sm text-muted">
                  Voting power comes from your total contributions. Only player members can be
                  candidates.
                </p>
              </div>
            ) : (
              <p className="mt-3 text-body-sm text-muted">
                <Link href="/login" className="font-medium text-primary-ink hover:underline">
                  Sign in
                </Link>{" "}
                to vote for a member.
              </p>
            )}
          </>
        )}
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <h2 className="text-body-lg font-semibold text-foreground">Donors and voting power</h2>
          <p className="mt-1 text-body-sm text-muted">
            Contributions set voting power and the share of future payouts.
          </p>
          {detail.contributions.length === 0 ? (
            <p className="mt-3 text-body-sm text-muted">No contributions yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-card-border border-y border-card-border">
              {detail.contributions.map((entry) => {
                const href = entityHref(entry.kind, entry.id);
                return (
                  <li
                    key={`${entry.kind}:${entry.id}`}
                    className="flex flex-col gap-1 py-2 text-body-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                  >
                    <span className="min-w-0 break-words">
                      {href ? (
                        <Link href={href} className="font-medium text-primary-ink hover:underline">
                          {entry.name}
                        </Link>
                      ) : (
                        <span className="font-medium text-foreground">{entry.name}</span>
                      )}{" "}
                      <span className="text-muted">({contributionKindLabel(entry.kind)})</span>
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">
                      {formatCount(entry.amount)} · {formatPercent(entry.share * 100, 1)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
          <h2 className="text-body-lg font-semibold text-foreground">Members</h2>
          <p className="mt-1 text-body-sm text-muted">
            Player members can give campaign funds and vote for the head.
          </p>
          {detail.members.length === 0 ? (
            <p className="mt-3 text-body-sm text-muted">No player members yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-card-border border-y border-card-border">
              {detail.members.map((member) => (
                <li
                  key={member.characterId}
                  className="flex flex-col gap-1 py-2 text-body-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
                >
                  <Link
                    href={`/character/${member.characterId}`}
                    className="min-w-0 break-words font-medium text-primary-ink hover:underline"
                  >
                    {member.name}
                  </Link>
                  <span className="shrink-0 text-muted">Joined turn {member.joinedTurn}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
        <h2 className="text-body-lg font-semibold text-foreground">Public ledger</h2>
        <p className="mt-1 text-body-sm text-muted">
          Every contribution, ad, payout, and lobby payment, newest first.
        </p>
        {detail.ledger.length === 0 ? (
          <p className="mt-3 text-body-sm text-muted">No ledger entries yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-card-border border-y border-card-border">
            {detail.ledger.map((entry) => {
              const actorHref = entityHref(entry.actorKind, entry.actorId);
              const targetHref =
                (entry.billId ? `/congress/bills/${entry.billId}` : null) ??
                entityHref(entry.targetKind, entry.targetId);
              const actorKindLabel = ledgerActorKindLabel(entry.actorKind);
              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="text-body-sm text-foreground">
                      <span className="font-medium">{ledgerTypeLabel(entry.type)}</span>
                      <span className="text-muted"> · Turn {entry.turn}</span>
                    </p>
                    {(entry.actorName || entry.targetName) && (
                      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-body-sm text-muted">
                        {entry.actorName && (
                          <span>
                            {actorHref ? (
                              <Link
                                href={actorHref}
                                className="font-medium text-primary-ink hover:underline"
                              >
                                {entry.actorName}
                              </Link>
                            ) : (
                              <span className="font-medium text-foreground">{entry.actorName}</span>
                            )}
                            {actorKindLabel ? ` (${actorKindLabel})` : ""}
                          </span>
                        )}
                        {entry.actorName && (entry.targetName || targetHref) && (
                          <span aria-hidden>→</span>
                        )}
                        {entry.targetName && (
                          <span>
                            {targetHref ? (
                              <Link
                                href={targetHref}
                                className="font-medium text-primary-ink hover:underline"
                              >
                                {entry.targetName}
                              </Link>
                            ) : (
                              <span className="font-medium text-foreground">
                                {entry.targetName}
                              </span>
                            )}
                          </span>
                        )}
                        {!entry.targetName && targetHref && (
                          <Link
                            href={targetHref}
                            className="font-medium text-primary-ink hover:underline"
                          >
                            View bill
                          </Link>
                        )}
                      </p>
                    )}
                    {entry.memo && (
                      <p className="break-words text-body-sm text-muted">{entry.memo}</p>
                    )}
                  </div>
                  <LedgerAmount direction={entry.direction} amount={entry.amount} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </main>
  );
}
