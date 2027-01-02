"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import type { BillChamber } from "@/lib/db/types/legislation";
import { mapStateBillToBillDisplay } from "@/lib/legislature/mapStateBillToBillDisplay";
import { useGameClock } from "@/contexts/useGameClock";
import { BillCard } from "@/components/bills/BillCard";
import { BillListItem, BillListStack } from "@/components/bills/BillListItem";
import { BillListControls, type BillVoteFilter } from "@/components/bills/BillListControls";
import { EmptyState } from "@/app/congress/components/CongressShared";
import { regionApiSubUrl, regionStateBillUrl } from "@/lib/urls";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getRegionalBillAssentTitleForState } from "@/lib/constants/countryOfficesClient";
import type { StateBillDisplay } from "@/lib/legislature/dto/stateLegislature";
import { BillEffectsSection } from "./BillEffectsSection";
// The propose flow only exists behind a click, and it brings the guided
// legislation wizard, the metric catalog, the demographic weights and the
// sector strategy tables with it. Kept out of the list's chunk; the placeholder
// is the modal's own dimmed backdrop, so opening it never moves the page.
const ProposeStateBillModal = dynamic(
  () => import("./ProposeStateBillModal").then((m) => ({ default: m.ProposeStateBillModal })),
  {
    loading: () => <div className="fixed inset-0 z-50 bg-black/60" />,
  }
);

export function BillsTab({
  bills,
  canPropose,
  hasActiveBill = false,
  legislationVersion,
  canProposeViaPartyNpp = false,
  partyNppUnavailable = false,
  partyNppUsesStateStrength = false,
  canVote,
  stateId,
  countryId,
  blockedProvisions,
  onRefresh,
  totalSeats: _totalSeats,
  adminOverride = false,
  billChamber,
}: {
  bills: StateBillDisplay[];
  canPropose: boolean;
  hasActiveBill?: boolean;
  legislationVersion: "v1" | "v2";
  canProposeViaPartyNpp?: boolean;
  partyNppUnavailable?: boolean;
  partyNppUsesStateStrength?: boolean;
  canVote: boolean;
  stateId: string;
  countryId: string;
  blockedProvisions?: { legislationTypeId: string; policyOptionId: string }[];
  onRefresh: () => void;
  totalSeats: number;
  adminOverride?: boolean;
  billChamber: BillChamber;
}) {
  const t = useTranslations("layout.guidedLegislation");
  void _totalSeats;
  const regionalAssentTitle = getRegionalBillAssentTitleForState(countryId as CountryId, stateId);
  const clock = useGameClock();
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [showPropose, setShowPropose] = useState(false);
  const [partyProposal, setPartyProposal] = useState(false);
  const [voteFilter, setVoteFilter] = useState<BillVoteFilter>("all");

  const statusFiltered = useMemo(() => {
    if (statusFilter === "all") return bills;
    if (statusFilter === "active") {
      return bills.filter((b) => b.status === "active" || b.status === "veto_override");
    }
    if (statusFilter === "enrolled") {
      return bills.filter((b) => b.status === "passed");
    }
    if (statusFilter === "signed") {
      return bills.filter((b) => b.status === "signed" || b.status === "enacted");
    }
    if (statusFilter === "failed") {
      return bills.filter(
        (b) => b.status === "failed" || b.status === "override_failed" || b.status === "vetoed"
      );
    }
    return bills;
  }, [bills, statusFilter]);

  const statusCounts = useMemo(
    () => ({
      all: bills.length,
      active: bills.filter((b) => b.status === "active" || b.status === "veto_override").length,
      enrolled: bills.filter((b) => b.status === "passed").length,
      signed: bills.filter((b) => b.status === "signed" || b.status === "enacted").length,
      failed: bills.filter(
        (b) => b.status === "failed" || b.status === "override_failed" || b.status === "vetoed"
      ).length,
    }),
    [bills]
  );

  const filteredBills = useMemo(() => {
    let list = statusFiltered;
    if (voteFilter === "voted") {
      list = list.filter((b) => b.myVote != null);
    } else if (voteFilter === "not_voted") {
      list = list.filter((b) => b.myVote == null);
    }
    return [...list].sort(
      (a, b) => new Date(b.proposedAt).getTime() - new Date(a.proposedAt).getTime()
    );
  }, [statusFiltered, voteFilter]);

  const billDetailHref = (billId: string) => regionStateBillUrl(countryId, stateId, billId);

  const filterHint =
    statusFilter === "active"
      ? "voting "
      : statusFilter === "enrolled"
        ? `awaiting ${regionalAssentTitle.toLowerCase()} `
        : statusFilter === "signed"
          ? "signed "
          : statusFilter === "failed"
            ? "failed "
            : "";

  return (
    <>
      {showPropose && (
        <ProposeStateBillModal
          legislationVersion={legislationVersion}
          proposeViaPartyNpp={partyProposal}
          partyNppUsesStateStrength={partyProposal && partyNppUsesStateStrength}
          stateId={stateId}
          countryId={countryId}
          hasActiveBill={hasActiveBill}
          adminOverride={adminOverride && !canPropose && !partyProposal}
          blockedProvisions={blockedProvisions}
          onClose={() => setShowPropose(false)}
          onSuccess={() => {
            setShowPropose(false);
            onRefresh();
          }}
        />
      )}

      <div className="space-y-4">
        <div className="flex w-full min-w-0 flex-wrap items-center gap-3">
          {(canPropose || adminOverride) && (
            <button
              onClick={() => {
                setPartyProposal(false);
                setShowPropose(true);
              }}
              className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-body font-medium transition-colors ${
                adminOverride && !canPropose
                  ? "bg-error text-white hover:bg-error/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90"
              }`}
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 4v16m8-8H4"
                />
              </svg>
              {adminOverride && !canPropose ? "Propose (Admin override)" : "Propose"}
            </button>
          )}
          {canProposeViaPartyNpp && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                disabled={partyNppUnavailable}
                onClick={() => {
                  setPartyProposal(true);
                  setShowPropose(true);
                }}
                className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                {t("proposeViaPartyNpp")}
              </button>
              {partyNppUnavailable && (
                <p className="text-body text-muted">{t("regionalPartyBillUnavailable")}</p>
              )}
            </div>
          )}
          <div
            role="tablist"
            aria-label="Filter bills by status"
            className="flex min-w-0 max-w-full flex-1 gap-4 overflow-x-auto border-b border-card-border text-body"
          >
            {[
              { key: "all", label: "All", count: statusCounts.all },
              { key: "active", label: "Voting", count: statusCounts.active },
              { key: "enrolled", label: regionalAssentTitle, count: statusCounts.enrolled },
              { key: "signed", label: "Signed", count: statusCounts.signed },
              { key: "failed", label: "Failed", count: statusCounts.failed },
            ].map(({ key, label, count }) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(key)}
                  className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-1 pb-2 pt-1 font-medium transition-colors ${
                    active
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted hover:text-foreground"
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-body-sm tabular-nums text-muted">{count}</span>
                </button>
              );
            })}
          </div>
          <span className="shrink-0 font-mono text-body-sm tabular-nums text-muted sm:ml-auto">
            {filteredBills.length} bill{filteredBills.length !== 1 ? "s" : ""}
          </span>
        </div>

        <BillListControls
          voteFilter={voteFilter}
          onVoteFilterChange={setVoteFilter}
          showVoteFilter={canVote}
        />

        {filteredBills.length === 0 ? (
          <EmptyState
            title="No legislation yet"
            body={`No ${filterHint}bills in this legislature yet.${canPropose || adminOverride ? " Be the first to propose legislation." : ""}`}
            cta={
              canPropose || adminOverride ? (
                <button
                  onClick={() => setShowPropose(true)}
                  className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
                >
                  {adminOverride && !canPropose
                    ? "Propose a Bill (Admin override)"
                    : "Propose a Bill"}
                </button>
              ) : undefined
            }
          />
        ) : (
          <BillListStack>
            {filteredBills.map((raw) => {
              const bill = mapStateBillToBillDisplay(raw, {
                chamber: billChamber,
                canVote,
                currentTurn: clock.currentTurn,
              });
              const stateVoteUrl = `${regionApiSubUrl(countryId, stateId, "legislature/bills")}/${raw.id}/vote`;
              const stateOverrideVoteUrl = `${regionApiSubUrl(countryId, stateId, "legislature/bills")}/${raw.id}/override-vote`;
              return (
                <BillListItem key={raw.id}>
                  {raw.hasVetoMessage && (
                    <span
                      className="absolute right-3 top-4 z-10 text-body-lg sm:top-5"
                      title="Veto message attached — click into the bill to read it"
                      aria-label="Veto message"
                    >
                      💬
                    </span>
                  )}
                  <BillCard
                    bill={bill}
                    detailHref={billDetailHref(raw.id)}
                    timelineVariant="state"
                    stateTimelineStatus={raw.status}
                    stateVoteUrl={stateVoteUrl}
                    stateOverrideVoteUrl={stateOverrideVoteUrl}
                    rawStateBillStatus={raw.status}
                    stateExecutiveLabel={regionalAssentTitle}
                    onVoted={() => onRefresh()}
                  />
                  {raw.provisions && raw.provisions.length > 0 && (
                    <div className="px-4 pb-4 sm:px-5">
                      <BillEffectsSection provisions={raw.provisions} countryId={countryId} />
                    </div>
                  )}
                </BillListItem>
              );
            })}
          </BillListStack>
        )}
      </div>
    </>
  );
}
