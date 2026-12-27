"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercent } from "@/lib/ui/numbers";
import {
  DEFAULT_BENEFITS_TIER,
  DEFAULT_SEVERANCE_WEEKS,
  DEFAULT_WORKWEEK_HOURS,
  type BenefitsTier,
  type NonWageBargainingLevers,
} from "@/lib/unions/rules/bargainingPackage";
import { BargainingPackageBadges, BargainingPackageControls } from "./BargainingPackageControls";

export interface UnionBargainingEmployer {
  corporationId: string;
  corporationName: string;
  localCount: number;
  averageWageLevel: number;
  averageUnionization: number;
  openCampaignId: string | null;
  agreementExpiresAtTurn: number | null;
  agreementWageLevel: number | null;
  agreementNoStrikeUntilTurn: number | null;
  /** Why Open campaign would refuse this employer; null when it can be opened. */
  openBlockedReason: string | null;
}

export interface UnionBargainingOffer {
  revision: number;
  proposedBy: "union" | "employer";
  wageLevel: number;
  agreementDurationTurns: number;
  noStrikeTurns: number;
  /** A8: share of the covered wage bill. Absent on offers made before it existed. */
  pensionContributionRate?: number;
  benefitsTier?: BenefitsTier;
  workweekHours?: number;
  severanceWeeks?: number;
  proposedAtTurn: number;
}

export interface UnionBargainingCampaign {
  campaignId: string;
  employerCorporationId: string;
  employerName: string;
  status: "negotiating" | "dispute" | "settled" | "withdrawn" | "lapsed";
  escalationLevel: "none" | "overtime_ban" | "selective_strike" | "industry_strike";
  /**
   * Upkeep the CURRENT level is costing per turn. Server-computed and scoped to
   * locals that still resolve, exactly as the turn charges it.
   */
  heldUpkeepPerTurn?: number;
  escalationPreview: {
    nextLevel: "overtime_ban" | "selective_strike" | "industry_strike";
    supportRequired: number;
    cashCost: number;
    newStrikeLocalCount: number;
    targetLocals: { sectorId: string; stateId: string }[];
    /** Treasury cost of every turn the level is held, once it has been called. */
    upkeepPerTurn?: number;
    /** Turn the union-wide strike-call cooldown clears, when one is running. */
    strikeCooldownUntilTurn?: number | null;
    /**
     * Why the escalate command would refuse this step right now. The server
     * computes it from the same plan the command runs, so the button is never
     * offered for an action that is already impossible.
     */
    blockedReason?: string | null;
  } | null;
  mediation: {
    wageLevel: number;
    agreementDurationTurns: number;
    noStrikeTurns: number;
    pensionContributionRate?: number;
    benefitsTier?: BenefitsTier;
    workweekHours?: number;
    severanceWeeks?: number;
    unionAccepted: boolean;
    employerAccepted: boolean;
    status: "pending" | "rejected" | "expired";
    expiresAtTurn: number;
  } | null;
  mediationAvailable: boolean;
  mediationUnavailableReason: string | null;
  /**
   * The members' ballot on the offer the president moved to accept. Weights are
   * the snapshot taken when the vote opened, so the numbers here do not move
   * with the per-turn strength decay while the vote is running.
   */
  ratification: UnionRatificationView | null;
  /** Why the president cannot put the current offer to the members right now. */
  ratificationBlockedReason?: string | null;
  currentOffer: UnionBargainingOffer;
  offers: UnionBargainingOffer[];
  /**
   * The whole mandate, not the two headline scores. Every one of these is
   * recomputed from live conditions each turn, so a leader watching support
   * fall has to be able to see whether it was the shop floor, the labour
   * market, a change in the law, or a drained strike fund.
   */
  mandate: BargainingMandateView;
  sectorCount: number;
  deadlineTurn: number;
  lastActionTurn: number;
  mediationAvailableTurn: number;
}

export interface UnionRatificationView {
  status: "open" | "ratified" | "rejected" | "void";
  offerRevision: number;
  openedAtTurn: number;
  closesAtTurn: number;
  closedAtTurn: number | null;
  ratifyStrength: number;
  rejectStrength: number;
  castStrength: number;
  outstandingStrength: number;
  ratifyCount: number;
  rejectCount: number;
  totalStrength: number;
  voterCount: number;
  /** The viewer's own snapshot weight. Zero means they hold no ballot here. */
  viewerWeight: number;
  viewerVote: "ratify" | "reject" | null;
}

export interface BargainingMandateView {
  support: number;
  leverage: number;
  coverage: number;
  grievance: number;
  laborTightness: number;
  lawSupport: number;
  /** Scoped strike calls the treasury can fund, capped at the scoring ceiling. */
  strikeFundRunway: number;
}

function nextEscalationFor(level: UnionBargainingCampaign["escalationLevel"]) {
  if (level === "none") return { level: "overtime_ban" as const, label: "Begin overtime ban" };
  if (level === "overtime_ban") {
    return { level: "selective_strike" as const, label: "Call selective strike" };
  }
  if (level === "selective_strike") {
    return { level: "industry_strike" as const, label: "Call industry strike" };
  }
  return null;
}

export function UnionBargainingPanel({
  unionId,
  unionTreasury,
  currentTurn,
  isLeader,
  employers,
  campaigns,
  onReload,
}: {
  unionId: string;
  unionTreasury: number;
  currentTurn: number;
  isLeader: boolean;
  employers: UnionBargainingEmployer[];
  campaigns: UnionBargainingCampaign[];
  onReload: () => Promise<void>;
}) {
  // The union treasury is held in the anchor currency; show every figure with
  // its symbol, as money is shown elsewhere.
  const { formatAmount } = useCurrency();
  const money = (value: number) => formatAmount(value);
  const [employerId, setEmployerId] = useState("");
  const [employerSearch, setEmployerSearch] = useState("");
  const [wage, setWage] = useState("1.10");
  const [duration, setDuration] = useState("48");
  const [noStrike, setNoStrike] = useState("24");
  // A8: percent in the field, fraction on the wire. Nobody bargains in decimals.
  const [pension, setPension] = useState("0");
  const [packageLevers, setPackageLevers] = useState<NonWageBargainingLevers>({
    benefitsTier: DEFAULT_BENEFITS_TIER,
    workweekHours: DEFAULT_WORKWEEK_HOURS,
    severanceWeeks: DEFAULT_SEVERANCE_WEEKS,
  });
  const [counterDrafts, setCounterDrafts] = useState<Record<string, UnionBargainingOffer>>({});
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [selectedCampaigns, setSelectedCampaigns] = useState<string[]>([]);
  const [bulkCounterDraft, setBulkCounterDraft] = useState<UnionBargainingOffer | null>(null);

  useEffect(() => {
    const currentEmployer = employers.find((employer) => employer.corporationId === employerId);
    const isOpenable = (employer: UnionBargainingEmployer) =>
      !employer.openCampaignId && !employer.agreementExpiresAtTurn && !employer.openBlockedReason;
    if (!currentEmployer || !isOpenable(currentEmployer)) {
      setEmployerId(employers.find(isOpenable)?.corporationId ?? "");
    }
  }, [employerId, employers]);

  useEffect(() => {
    setCounterDrafts((current) => {
      const next = { ...current };
      for (const campaign of campaigns) next[campaign.campaignId] ??= campaign.currentOffer;
      return next;
    });
  }, [campaigns]);

  // The bulk counteroffer starts from the first selected campaign's offer and
  // is then edited once for the whole selection.
  useEffect(() => {
    if (selectedCampaigns.length === 0) {
      setBulkCounterDraft(null);
      return;
    }
    setBulkCounterDraft((current) => {
      if (current) return current;
      const first = campaigns.find((campaign) => campaign.campaignId === selectedCampaigns[0]);
      return first ? { ...first.currentOffer } : null;
    });
  }, [selectedCampaigns, campaigns]);

  async function request(path: string, method: "POST" | "PATCH", body: unknown, success: string) {
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/unions/${unionId}/${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      setMessage({
        ok: response.ok,
        text: response.ok ? success : apiErrorText(data, "Action failed."),
      });
      if (response.ok) await onReload();
    } catch {
      setMessage({ ok: false, text: "Network error. No bargaining action was recorded." });
    } finally {
      setPending(false);
    }
  }

  const propose = () =>
    request(
      "bargaining",
      "POST",
      {
        employerCorporationId: employerId,
        wageLevel: Number(wage),
        agreementDurationTurns: Number(duration),
        noStrikeTurns: Number(noStrike),
        pensionContributionRate: Number(pension) / 100,
        benefitsTier: packageLevers.benefitsTier,
        workweekHours: packageLevers.workweekHours,
        severanceWeeks: packageLevers.severanceWeeks,
      },
      "Bargaining campaign opened."
    );

  const query = employerSearch.trim().toLocaleLowerCase();
  const matchesSearch = (employer: UnionBargainingEmployer) =>
    employer.corporationName.toLocaleLowerCase().includes(query);
  const matchingEmployers = employers.filter(matchesSearch);
  const visibleEmployers = employers.filter(
    (employer) => employer.corporationId === employerId || matchesSearch(employer)
  );
  const selectedOutsideFilter =
    !!query &&
    !!employerId &&
    !matchingEmployers.some((employer) => employer.corporationId === employerId);

  const activeAgreementEmployers = employers.filter(
    (employer) => employer.agreementExpiresAtTurn != null
  );

  const act = (
    campaignId: string,
    action:
      | "accept"
      | "counter"
      | "withdraw"
      | "escalate"
      | "request_mediation"
      | "accept_mediation"
      | "reject_mediation"
  ) => {
    const draft = counterDrafts[campaignId];
    return request(
      `bargaining/${campaignId}`,
      "PATCH",
      action === "counter"
        ? {
            action,
            wageLevel: Number(draft?.wageLevel),
            agreementDurationTurns: Number(draft?.agreementDurationTurns),
            noStrikeTurns: Number(draft?.noStrikeTurns),
            pensionContributionRate: draft?.pensionContributionRate,
            benefitsTier: draft?.benefitsTier,
            workweekHours: draft?.workweekHours,
            severanceWeeks: draft?.severanceWeeks,
          }
        : { action },
      "Bargaining action recorded."
    );
  };

  const castBallot = (campaignId: string, vote: "ratify" | "reject") =>
    request(
      `bargaining/${campaignId}/ratify`,
      "POST",
      { vote },
      vote === "ratify" ? "Ballot cast to ratify." : "Ballot cast to reject."
    );

  const confirmEscalation = (campaign: UnionBargainingCampaign) => {
    const preview = campaign.escalationPreview;
    if (!preview) return;
    const targetList = preview.targetLocals.map((local) => local.stateId).join(", ") || "none";
    const upkeep = preview.upkeepPerTurn ?? 0;
    const confirmed = window.confirm(
      `${nextEscalationFor(campaign.escalationLevel)?.label ?? "Escalate dispute"}?\n\n` +
        `Treasury cost: ${money(preview.cashCost)}\n` +
        (upkeep > 0
          ? `Upkeep while held: ${money(upkeep)} per turn (the action ends by itself if the treasury cannot pay)\n`
          : "") +
        `Affected locals: ${targetList}\n` +
        `New strike calls: ${preview.newStrikeLocalCount}`
    );
    if (confirmed) void act(campaign.campaignId, "escalate");
  };

  const selectedSet = new Set(selectedCampaigns);
  const selectedData = campaigns.filter((campaign) => selectedSet.has(campaign.campaignId));
  const openSelected = selectedData.filter(
    (campaign) => campaign.status === "negotiating" || campaign.status === "dispute"
  );
  const canBulkAccept =
    selectedData.length > 0 &&
    openSelected.length === selectedData.length &&
    selectedData.every(
      (campaign) =>
        campaign.currentOffer.proposedBy === "employer" && !campaign.ratificationBlockedReason
    );
  const canBulkCounter = canBulkAccept;
  const cooldownSelected = selectedData.filter(
    (campaign) =>
      campaign.escalationPreview?.strikeCooldownUntilTurn != null &&
      campaign.escalationPreview.strikeCooldownUntilTurn > currentTurn
  );
  const escalateReady = selectedData.filter(
    (campaign) => campaign.status === "dispute" && campaign.escalationPreview
  );
  const bulkCash = escalateReady.reduce(
    (total, campaign) => total + (campaign.escalationPreview?.cashCost ?? 0),
    0
  );
  const bulkUpkeep = escalateReady.reduce(
    (total, campaign) => total + (campaign.escalationPreview?.upkeepPerTurn ?? 0),
    0
  );
  const bulkEscalationBlocked =
    selectedData.length === 0 ||
    openSelected.length !== selectedData.length ||
    escalateReady.length !== selectedData.length ||
    cooldownSelected.length > 0 ||
    selectedData.some(
      (campaign) =>
        !!campaign.escalationPreview?.blockedReason ||
        (campaign.escalationPreview?.targetLocals.length ?? 0) === 0
    ) ||
    unionTreasury < bulkCash;

  const bulkAct = (action: "accept" | "counter" | "escalate") => {
    const body: Record<string, unknown> = { campaignIds: selectedCampaigns, action };
    if (action === "counter" && bulkCounterDraft) {
      body.terms = {
        wageLevel: Number(bulkCounterDraft.wageLevel),
        agreementDurationTurns: Number(bulkCounterDraft.agreementDurationTurns),
        noStrikeTurns: Number(bulkCounterDraft.noStrikeTurns),
        pensionContributionRate: bulkCounterDraft.pensionContributionRate,
      };
    }
    setSelectedCampaigns([]);
    void request(
      "bargaining/batch",
      "PATCH",
      body,
      action === "escalate"
        ? `Escalations recorded. Treasury cost ${money(bulkCash)}, then ${money(bulkUpkeep)} per turn to hold.`
        : "Bargaining action recorded for the selected campaigns."
    );
  };

  return (
    <div className="space-y-5">
      {message && (
        <p
          role={message.ok ? "status" : "alert"}
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-body font-medium ${
            message.ok
              ? "border-success/30 bg-success/10 text-success"
              : "border-error/30 bg-error/10 text-error"
          }`}
        >
          <span aria-hidden>{message.ok ? "✓" : "⚠"}</span>
          <span>{message.text}</span>
        </p>
      )}

      {isLeader && (
        <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
          <div>
            <h3 className="text-body-lg font-semibold text-foreground">
              Open a bargaining campaign
            </h3>
            <p className="mt-1 text-body text-muted">
              Choose one employer. The campaign covers every local it operates in this union&apos;s
              country and industry.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2 lg:col-span-1">
              <label className="block text-body-sm text-muted">
                Search employers
                <input
                  type="search"
                  value={employerSearch}
                  onChange={(event) => setEmployerSearch(event.target.value)}
                  placeholder="Company name"
                  className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
                />
              </label>
              <label className="mt-2 block text-body-sm text-muted">
                Employer
                <select
                  value={employerId}
                  onChange={(event) => setEmployerId(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
                >
                  {!employerId && (
                    <option value="" disabled>
                      Select an available employer
                    </option>
                  )}
                  {visibleEmployers.map((employer) => (
                    <option
                      key={employer.corporationId}
                      value={employer.corporationId}
                      disabled={
                        !!employer.openCampaignId ||
                        !!employer.agreementExpiresAtTurn ||
                        !!employer.openBlockedReason
                      }
                    >
                      {employer.corporationName} ({employer.localCount} locals,{" "}
                      {employer.averageUnionization.toFixed(0)}% organized
                      {employer.agreementExpiresAtTurn
                        ? `, agreement to turn ${employer.agreementExpiresAtTurn}`
                        : ""}
                      {employer.openBlockedReason ? `; ${employer.openBlockedReason}` : ""})
                    </option>
                  ))}
                </select>
              </label>
              {query && (matchingEmployers.length === 0 || selectedOutsideFilter) && (
                <p className="mt-1 text-body-sm text-muted" role="status">
                  {matchingEmployers.length === 0
                    ? "No employers match your search."
                    : "Your selected employer remains in the list."}
                </p>
              )}
            </div>
            <NumberField
              label="Wage floor"
              value={wage}
              step="0.01"
              min="0.8"
              max="1.5"
              onChange={setWage}
            />
            <NumberField
              label="Agreement turns"
              value={duration}
              step="1"
              min="24"
              max="192"
              onChange={setDuration}
            />
            <NumberField
              label="No-strike turns"
              value={noStrike}
              step="1"
              min="0"
              max={duration}
              onChange={setNoStrike}
            />
            <NumberField
              label="Pension %"
              value={pension}
              step="0.5"
              min="0"
              max="15"
              onChange={setPension}
            />
          </div>
          <BargainingPackageControls
            wageLevel={Number(wage) || 1}
            pensionContributionRate={(Number(pension) || 0) / 100}
            value={packageLevers}
            onChange={setPackageLevers}
          />
          <div className="flex flex-col gap-1">
            <Button
              className="w-fit"
              disabled={pending || !employerId}
              onClick={() => void propose()}
            >
              Open campaign
            </Button>
            {!employerId && (
              <span className="text-body-sm text-muted">
                {employers.length === 0
                  ? "No employer operates a local of this industry in this country yet."
                  : "No employer can open a campaign right now. Each company in the list shows why."}
              </span>
            )}
          </div>
        </div>
      )}

      {activeAgreementEmployers.length > 0 && (
        <div className="rounded-xl border border-card-border bg-card p-5">
          <h3 className="text-body-lg font-semibold text-foreground">
            Active collective agreements
          </h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {activeAgreementEmployers.map((employer) => (
              <div
                key={employer.corporationId}
                className="rounded-lg bg-card-elevated px-3 py-3 text-body"
              >
                <Link
                  href={`/corporation/${employer.corporationId}`}
                  className="font-medium text-primary hover:underline"
                >
                  {employer.corporationName}
                </Link>
                <p className="mt-1 text-body-sm text-muted">
                  {(employer.agreementWageLevel ?? employer.averageWageLevel).toFixed(2)}× wage
                  floor · Expires turn {employer.agreementExpiresAtTurn} · Labour peace through turn{" "}
                  {employer.agreementNoStrikeUntilTurn ?? "complete"}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {campaigns.length === 0 ? (
        <div className="rounded-xl border border-card-border bg-card p-6">
          <EmptyState
            title="No bargaining history"
            description="No collective-bargaining campaign has been opened with an employer yet."
          />
        </div>
      ) : (
        <>
          {/* The tab counts open campaigns; the list also keeps settled and lapsed
            ones, so say how the list splits. */}
          <p className="text-body-sm text-muted">
            {(() => {
              const open = campaigns.filter(
                (c) => c.status === "negotiating" || c.status === "dispute"
              ).length;
              return `${open} open, ${campaigns.length - open} settled or lapsed.`;
            })()}
          </p>
          {isLeader && selectedData.length > 0 && (
            <div className="space-y-3 rounded-xl border border-primary/30 bg-card-elevated p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-body font-semibold text-foreground">
                  {selectedData.length} selected
                </p>
                <button
                  type="button"
                  className="text-body-sm text-muted hover:text-foreground"
                  onClick={() => setSelectedCampaigns([])}
                >
                  Clear selection
                </button>
              </div>
              <p className="text-body-sm text-muted">
                Accepting or countering costs no treasury. Accepting opens a member ballot on each
                offer where organizers hold banked strength.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  className="bg-success hover:bg-success-muted"
                  disabled={pending || !canBulkAccept}
                  onClick={() => bulkAct("accept")}
                >
                  Accept selected and put to members
                </Button>
              </div>
              {bulkCounterDraft && (
                <div className="space-y-2">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <NumberField
                      label="Counter wage"
                      value={String(Math.round(bulkCounterDraft.wageLevel * 100) / 100)}
                      step="0.01"
                      min="0.8"
                      max="1.5"
                      onChange={(value) =>
                        setBulkCounterDraft((current) =>
                          current ? { ...current, wageLevel: Number(value) } : current
                        )
                      }
                    />
                    <NumberField
                      label="Agreement turns"
                      value={String(bulkCounterDraft.agreementDurationTurns)}
                      step="1"
                      min="24"
                      max="192"
                      onChange={(value) =>
                        setBulkCounterDraft((current) =>
                          current ? { ...current, agreementDurationTurns: Number(value) } : current
                        )
                      }
                    />
                    <NumberField
                      label="No-strike turns"
                      value={String(bulkCounterDraft.noStrikeTurns)}
                      step="1"
                      min="0"
                      max={String(bulkCounterDraft.agreementDurationTurns)}
                      onChange={(value) =>
                        setBulkCounterDraft((current) =>
                          current ? { ...current, noStrikeTurns: Number(value) } : current
                        )
                      }
                    />
                    <NumberField
                      label="Pension %"
                      value={String(
                        ((bulkCounterDraft.pensionContributionRate ?? 0) * 100).toFixed(1)
                      )}
                      step="0.5"
                      min="0"
                      max="15"
                      onChange={(value) =>
                        setBulkCounterDraft((current) =>
                          current
                            ? { ...current, pensionContributionRate: Number(value) / 100 }
                            : current
                        )
                      }
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={pending || !canBulkCounter}
                    onClick={() => bulkAct("counter")}
                  >
                    Send counteroffer to selected
                  </Button>
                </div>
              )}
              <div className="space-y-1">
                <p className="text-body-sm text-muted">
                  Escalating all selected: {money(bulkCash)} strike cash now
                  {bulkUpkeep > 0 ? `, then ${money(bulkUpkeep)} per turn to hold` : ""}.
                </p>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={pending || bulkEscalationBlocked}
                  onClick={() => bulkAct("escalate")}
                >
                  Escalate selected
                </Button>
                {cooldownSelected.length > 0 && (
                  <p className="text-body-sm font-medium text-error">
                    {cooldownSelected.length === 1
                      ? "One campaign is"
                      : `${cooldownSelected.length} campaigns are`}{" "}
                    in strike call cooldown through turn{" "}
                    {Math.max(
                      ...cooldownSelected.map(
                        (campaign) => campaign.escalationPreview?.strikeCooldownUntilTurn ?? 0
                      )
                    )}
                    ; they cannot escalate yet.
                  </p>
                )}
              </div>
            </div>
          )}
          {campaigns.map((campaign) => {
            const offer = campaign.currentOffer;
            const counter = counterDrafts[campaign.campaignId] ?? offer;
            const canAccept =
              isLeader &&
              (campaign.status === "negotiating" || campaign.status === "dispute") &&
              offer.proposedBy === "employer";
            const canCounter = canAccept;
            const nextEscalation = nextEscalationFor(campaign.escalationLevel);
            const escalationPreview = campaign.escalationPreview;
            const escalationSupport = escalationPreview?.supportRequired ?? null;
            const canEscalate =
              isLeader &&
              campaign.status === "dispute" &&
              nextEscalation != null &&
              escalationSupport != null &&
              campaign.mandate.support >= escalationSupport &&
              campaign.lastActionTurn < currentTurn &&
              unionTreasury >= (escalationPreview?.cashCost ?? 0) &&
              !escalationPreview?.blockedReason &&
              (escalationPreview?.targetLocals.length ?? 0) > 0;
            const mediation = campaign.mediation;
            // Both figures come from the server, which scopes them to the locals
            // that still resolve, exactly as the turn charges them. The panel used
            // to recompute these from `sectorCount` against a mirrored constant,
            // which overstated the cost for a campaign whose locals had since been
            // sold or destroyed.
            const heldUpkeep = campaign.heldUpkeepPerTurn ?? 0;
            const nextUpkeep = campaign.escalationPreview?.upkeepPerTurn ?? 0;
            const turnsFunded = heldUpkeep > 0 ? Math.floor(unionTreasury / heldUpkeep) : null;
            // First reason the escalate command would refuse, in the order a
            // leader can act on it. Printed as visible text, not a tooltip.
            const escalateBlocker =
              escalationSupport != null && campaign.mandate.support < escalationSupport
                ? `Requires ${escalationSupport} member support. This campaign has ${campaign.mandate.support.toFixed(0)}.`
                : campaign.lastActionTurn >= currentTurn
                  ? "This campaign has already acted this turn."
                  : unionTreasury < (escalationPreview?.cashCost ?? 0)
                    ? `Needs ${money(escalationPreview?.cashCost ?? 0)} in the treasury.`
                    : (escalationPreview?.blockedReason ??
                      ((escalationPreview?.targetLocals.length ?? 0) === 0
                        ? "No local is available to escalate against right now."
                        : null));
            // A long member state list wraps into a wall of codes on mobile, so
            // it is capped and counted instead.
            const targetStateIds = (escalationPreview?.targetLocals ?? []).map(
              (local) => local.stateId
            );
            const targetStates =
              targetStateIds.length > 6
                ? `${targetStateIds.slice(0, 6).join(", ")} and ${targetStateIds.length - 6} more`
                : targetStateIds.join(", ");
            return (
              <article
                key={campaign.campaignId}
                className="rounded-xl border border-card-border bg-card p-5 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2">
                    {isLeader &&
                      (campaign.status === "negotiating" || campaign.status === "dispute") && (
                        <input
                          type="checkbox"
                          aria-label={`Select campaign against ${campaign.employerName}`}
                          className="mt-1"
                          checked={selectedSet.has(campaign.campaignId)}
                          onChange={(event) =>
                            setSelectedCampaigns((current) =>
                              event.target.checked
                                ? [...current, campaign.campaignId]
                                : current.filter((campaignId) => campaignId !== campaign.campaignId)
                            )
                          }
                        />
                      )}
                    <div>
                      <Link
                        href={`/corporation/${campaign.employerCorporationId}`}
                        className="font-semibold text-primary hover:underline"
                      >
                        {campaign.employerName}
                      </Link>
                      <p className="text-body-sm text-muted">
                        {campaign.sectorCount} {campaign.sectorCount === 1 ? "local" : "locals"} ·
                        Deadline turn {campaign.deadlineTurn} · {campaign.offers.length}{" "}
                        {campaign.offers.length === 1 ? "offer" : "offers"}
                      </p>
                    </div>
                  </div>
                  <CampaignStatus campaign={campaign} />
                </div>

                {/* Six metrics: three across at sm so the row never leaves one
                  orphan, six across once there is width for it. */}
                <div className="grid grid-cols-2 gap-3 text-body sm:grid-cols-3 lg:grid-cols-6">
                  <Metric label="Wage floor" value={`${offer.wageLevel.toFixed(2)}×`} />
                  <Metric label="Agreement" value={`${offer.agreementDurationTurns} turns`} />
                  <Metric label="Labour peace" value={`${offer.noStrikeTurns} turns`} />
                  <Metric label="Pension" value={describePension(offer.pensionContributionRate)} />
                  <Metric label="Support" value={campaign.mandate.support.toFixed(0)} />
                  <Metric label="Leverage" value={campaign.mandate.leverage.toFixed(0)} />
                </div>

                <MandateBreakdown mandate={campaign.mandate} />

                {campaign.offers.length > 1 && <OfferHistory offers={campaign.offers} />}

                {campaign.status === "dispute" && (
                  <div className="rounded-lg border border-warning/30 bg-warning/5 p-3 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-body font-semibold text-foreground">Industrial action</p>
                        <p className="text-body-sm text-muted">
                          Current level: {campaign.escalationLevel.replaceAll("_", " ")}
                        </p>
                        {escalationPreview?.strikeCooldownUntilTurn != null &&
                          escalationPreview.strikeCooldownUntilTurn > currentTurn && (
                            <p className="text-body-sm text-muted">
                              Strike call cooldown through turn{" "}
                              {escalationPreview.strikeCooldownUntilTurn}.
                            </p>
                          )}
                        {heldUpkeep > 0 && (
                          <p className="text-body-sm text-warning">
                            Upkeep {money(heldUpkeep)} per turn · treasury funds {turnsFunded} more{" "}
                            {turnsFunded === 1 ? "turn" : "turns"}. The ban ends by itself when it
                            cannot be paid.
                          </p>
                        )}
                      </div>
                      {isLeader && nextEscalation && (
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={pending || !canEscalate}
                          onClick={() => confirmEscalation(campaign)}
                        >
                          {nextEscalation.label}
                        </Button>
                      )}
                    </div>

                    {/* A `title` never fires on a disabled button and never fires
                      on touch at all, so every reason the escalation is refused
                      is printed here instead. */}
                    {isLeader && nextEscalation && !canEscalate && escalateBlocker && (
                      <p className="flex items-start gap-2 text-body-sm font-medium text-error">
                        <span aria-hidden>⚠</span>
                        <span>{escalateBlocker}</span>
                      </p>
                    )}

                    {nextEscalation && escalationPreview && (
                      <p className="text-body-sm text-muted">
                        Cost {money(escalationPreview.cashCost)} · Affects{" "}
                        {escalationPreview.targetLocals.length}{" "}
                        {escalationPreview.targetLocals.length === 1 ? "local" : "locals"}
                        {targetStates ? `: ${targetStates}` : ""}
                        {escalationPreview.newStrikeLocalCount > 0
                          ? ` · ${escalationPreview.newStrikeLocalCount} new strike ${escalationPreview.newStrikeLocalCount === 1 ? "call" : "calls"}`
                          : ""}
                        {nextUpkeep > 0 ? ` · then ${money(nextUpkeep)} per turn to hold it` : ""}
                      </p>
                    )}

                    {mediation ? (
                      <div className="rounded-lg bg-card p-3 text-body">
                        <p className="font-medium text-foreground">
                          Mediation package: {mediation.wageLevel.toFixed(2)}× wage,{" "}
                          {mediation.agreementDurationTurns} turns, {mediation.noStrikeTurns}{" "}
                          no-strike · Pension {describePension(mediation.pensionContributionRate)}
                        </p>
                        <BargainingPackageBadges
                          benefitsTier={mediation.benefitsTier}
                          workweekHours={mediation.workweekHours}
                          severanceWeeks={mediation.severanceWeeks}
                        />
                        <p className="mt-1 text-body-sm text-muted">
                          {mediation.status === "pending"
                            ? `Open through turn ${mediation.expiresAtTurn}. Union ${mediation.unionAccepted ? "accepted" : "pending"}; employer ${mediation.employerAccepted ? "accepted" : "pending"}.`
                            : `Mediation ${mediation.status}.`}
                        </p>
                        {isLeader && mediation.status === "pending" && !mediation.unionAccepted && (
                          <div className="mt-3 flex gap-2">
                            <Button
                              size="sm"
                              className="bg-success hover:bg-success-muted"
                              disabled={pending}
                              onClick={() => void act(campaign.campaignId, "accept_mediation")}
                            >
                              Accept mediation
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              className="border-error/40 text-error hover:border-error/60 hover:text-error"
                              disabled={pending}
                              onClick={() => void act(campaign.campaignId, "reject_mediation")}
                            >
                              Reject mediation
                            </Button>
                          </div>
                        )}
                      </div>
                    ) : isLeader && campaign.mediationAvailable ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="border-primary/40 text-primary hover:border-primary/60 hover:text-primary"
                        disabled={pending}
                        onClick={() => void act(campaign.campaignId, "request_mediation")}
                      >
                        Request mediation
                      </Button>
                    ) : campaign.mediationUnavailableReason ? (
                      <p className="text-body-sm text-muted">
                        {campaign.mediationUnavailableReason}
                      </p>
                    ) : null}
                  </div>
                )}

                {campaign.ratification && (
                  <RatificationCard
                    ratification={campaign.ratification}
                    currentTurn={currentTurn}
                    pending={pending}
                    onVote={(vote) => void castBallot(campaign.campaignId, vote)}
                  />
                )}

                {canAccept && (
                  <div className="space-y-3 border-t border-card-border pt-4">
                    {canCounter && (
                      <div className="space-y-3">
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          <NumberField
                            label="Counter wage"
                            value={String(Math.round(counter.wageLevel * 100) / 100)}
                            step="0.01"
                            min="0.8"
                            max="1.5"
                            onChange={(value) =>
                              setCounterDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: { ...counter, wageLevel: Number(value) },
                              }))
                            }
                          />
                          <NumberField
                            label="Agreement turns"
                            value={String(counter.agreementDurationTurns)}
                            step="1"
                            min="24"
                            max="192"
                            onChange={(value) =>
                              setCounterDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: {
                                  ...counter,
                                  agreementDurationTurns: Number(value),
                                },
                              }))
                            }
                          />
                          <NumberField
                            label="No-strike turns"
                            value={String(counter.noStrikeTurns)}
                            step="1"
                            min="0"
                            max={String(counter.agreementDurationTurns)}
                            onChange={(value) =>
                              setCounterDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: {
                                  ...counter,
                                  noStrikeTurns: Number(value),
                                },
                              }))
                            }
                          />
                          <NumberField
                            label="Pension %"
                            value={String(
                              ((counter.pensionContributionRate ?? 0) * 100).toFixed(1)
                            )}
                            step="0.5"
                            min="0"
                            max="15"
                            onChange={(value) =>
                              setCounterDrafts((all) => ({
                                ...all,
                                [campaign.campaignId]: {
                                  ...counter,
                                  pensionContributionRate: Number(value) / 100,
                                },
                              }))
                            }
                          />
                        </div>
                        <BargainingPackageControls
                          compact
                          wageLevel={Number(counter.wageLevel) || 1}
                          pensionContributionRate={counter.pensionContributionRate ?? 0}
                          value={{
                            benefitsTier: counter.benefitsTier,
                            workweekHours: counter.workweekHours,
                            severanceWeeks: counter.severanceWeeks,
                          }}
                          onChange={(next) =>
                            setCounterDrafts((all) => ({
                              ...all,
                              [campaign.campaignId]: {
                                ...counter,
                                benefitsTier: next.benefitsTier,
                                workweekHours: next.workweekHours,
                                severanceWeeks: next.severanceWeeks,
                              },
                            }))
                          }
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        className="bg-success hover:bg-success-muted"
                        disabled={pending || !!campaign.ratificationBlockedReason}
                        title={campaign.ratificationBlockedReason ?? undefined}
                        onClick={() => void act(campaign.campaignId, "accept")}
                      >
                        Accept and put to members
                      </Button>
                      {canCounter && (
                        <Button
                          size="sm"
                          disabled={pending}
                          onClick={() => void act(campaign.campaignId, "counter")}
                        >
                          Send counteroffer
                        </Button>
                      )}
                    </div>
                    <p className="text-body-sm text-muted">
                      Accepting does not settle on its own. The offer goes to the organizers, who
                      ratify or reject it by banked strength.
                    </p>
                    {campaign.ratificationBlockedReason && (
                      <p className="text-body-sm font-medium text-error">
                        {campaign.ratificationBlockedReason}
                      </p>
                    )}
                  </div>
                )}

                {isLeader &&
                  (campaign.status === "negotiating" || campaign.status === "dispute") && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() => void act(campaign.campaignId, "withdraw")}
                      className="hover:text-error"
                    >
                      Withdraw campaign
                    </Button>
                  )}
              </article>
            );
          })}
        </>
      )}
    </div>
  );
}

/**
 * The member ballot on a settlement. Every organizer sees the offer, the
 * running weighted tally and how much strength has not answered; an organizer
 * who holds a ballot also sees their own weight and can cast it. The president
 * reads the same card, because the state of the vote is the only thing they can
 * act on while it runs.
 */
function RatificationCard({
  ratification,
  currentTurn,
  pending,
  onVote,
}: {
  ratification: UnionRatificationView;
  currentTurn: number;
  pending: boolean;
  onVote: (vote: "ratify" | "reject") => void;
}) {
  const open = ratification.status === "open" && currentTurn < ratification.closesAtTurn;
  const share = (value: number) =>
    ratification.totalStrength > 0
      ? `${((value / ratification.totalStrength) * 100).toFixed(0)}%`
      : "0%";
  return (
    <div className="rounded-lg border border-info/30 bg-info/5 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-body font-semibold text-foreground">
            Member ratification of offer {ratification.offerRevision}
          </p>
          <p className="text-body-sm text-muted">
            {open
              ? `Open through turn ${ratification.closesAtTurn}. ${ratification.voterCount} ${ratification.voterCount === 1 ? "organizer holds" : "organizers hold"} a ballot.`
              : ratification.status === "ratified"
                ? `Ratified on turn ${ratification.closedAtTurn ?? ratification.closesAtTurn}.`
                : ratification.status === "rejected"
                  ? `Rejected on turn ${ratification.closedAtTurn ?? ratification.closesAtTurn}. The offer is still on the table; move the package or the campaign runs its course.`
                  : "Void: the campaign ended before the members answered."}
          </p>
        </div>
        <span className="rounded-full bg-card-elevated px-2.5 py-1 text-body-sm font-semibold text-muted">
          {ratification.status}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric
          label="Ratify"
          value={`${ratification.ratifyStrength.toFixed(0)} (${share(ratification.ratifyStrength)})`}
        />
        <Metric
          label="Reject"
          value={`${ratification.rejectStrength.toFixed(0)} (${share(ratification.rejectStrength)})`}
        />
        <Metric label="Not voted" value={ratification.outstandingStrength.toFixed(0)} />
        <Metric label="Your weight" value={ratification.viewerWeight.toFixed(0)} />
      </div>

      {ratification.viewerWeight > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className="bg-success hover:bg-success-muted"
            disabled={pending || !open}
            onClick={() => onVote("ratify")}
          >
            Ratify
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="border-error/40 text-error hover:border-error/60 hover:text-error"
            disabled={pending || !open}
            onClick={() => onVote("reject")}
          >
            Reject
          </Button>
          <span className="text-body-sm text-muted">
            {ratification.viewerVote
              ? `You voted to ${ratification.viewerVote}.`
              : "You have not voted."}
          </span>
        </div>
      )}
      {ratification.viewerWeight === 0 && open && (
        <p className="text-body-sm text-muted">
          Only organizers holding strength when the vote opened can answer it.
        </p>
      )}
    </div>
  );
}

function CampaignStatus({ campaign }: { campaign: UnionBargainingCampaign }) {
  const offer = campaign.currentOffer;
  const style =
    campaign.status === "settled"
      ? "bg-success/15 text-success"
      : campaign.status === "dispute"
        ? "bg-error/15 text-error"
        : campaign.status === "withdrawn" || campaign.status === "lapsed"
          ? "bg-card-elevated text-muted"
          : "bg-warning/15 text-warning";
  return (
    <span className={`rounded-full px-2.5 py-1 text-body-sm font-semibold ${style}`}>
      {campaign.status === "negotiating"
        ? `Offer ${offer.revision} from ${offer.proposedBy}`
        : campaign.status === "lapsed"
          ? "lapsed (unresolved)"
          : campaign.status}
    </span>
  );
}

function describePension(rate: number | undefined): string {
  return rate ? `${formatPercent(rate * 100, 2)} of pay` : "none";
}

function OfferHistory({ offers }: { offers: UnionBargainingOffer[] }) {
  return (
    <details className="rounded-lg bg-card-elevated px-3 py-2 text-body">
      <summary className="cursor-pointer font-medium text-foreground">
        Offer history ({offers.length})
      </summary>
      <ol className="mt-2 space-y-1 text-body-sm text-muted">
        {offers.map((offer) => (
          <li key={offer.revision}>
            #{offer.revision} {offer.proposedBy}: {offer.wageLevel.toFixed(2)}× wage,{" "}
            {offer.agreementDurationTurns} turns, {offer.noStrikeTurns} no-strike · Pension{" "}
            {describePension(offer.pensionContributionRate)}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * The inputs behind support and leverage. The union sees all of them, strike
 * fund included: it is the leader's own treasury, and without it a mandate
 * that falls because the fund drained is indistinguishable from one that fell
 * because the law changed.
 */
function MandateBreakdown({ mandate }: { mandate: BargainingMandateView }) {
  return (
    <details className="rounded-lg bg-card-elevated px-3 py-2 text-body">
      <summary className="cursor-pointer font-medium text-foreground">
        What support and leverage are built from
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="Coverage" value={mandate.coverage.toFixed(0)} />
        <Metric label="Grievance" value={mandate.grievance.toFixed(0)} />
        <Metric label="Labour market" value={mandate.laborTightness.toFixed(0)} />
        <Metric label="Labour law" value={mandate.lawSupport.toFixed(0)} />
        <Metric label="Strike fund" value={`${mandate.strikeFundRunway.toFixed(1)} calls`} />
      </div>
      <p className="mt-2 text-body-sm text-muted">
        Recomputed every turn. Coverage is how organized the locals in scope are, grievance is the
        gap between pay and what members expect, labour market is national scarcity of workers,
        labour law is what collective bargaining is worth here, and the strike fund is how many
        strike calls the treasury can pay for.
      </p>
    </details>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-body-sm text-muted">{label}</div>
      <div className="font-mono font-semibold text-foreground">{value}</div>
    </div>
  );
}

function NumberField({
  label,
  value,
  step,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  step: string;
  min: string;
  max: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="text-body-sm text-muted">
      {label}
      <input
        type="number"
        value={value}
        step={step}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
      />
    </label>
  );
}
