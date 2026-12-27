"use client";

import { useState, useEffect, useCallback } from "react";
import type { BillDisplay, BillsResponse } from "@/lib/legislature/dto/billDisplay";
import type { SupplyExpirationSummary } from "@/lib/appropriations/rules/amendments";
import { SupplyExpirationBanner } from "@/components/budget/SupplyExpirationBanner";
import { EmptyState } from "./CongressShared";
import { STATUS_LABELS } from "./CongressConstants";
import { PresidentialBillRequests, type PresidentialRequest } from "./PresidentialBillRequests";
import { ProposeBillModal } from "./ProposeBillModal";
import { PresidentialAmendmentPanel } from "./PresidentialAmendmentPanel";
import type { ChamberTab } from "./CongressConstants";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import type { BillProposalAutoFailWarning } from "@/lib/legislature/billAutoFailWarning";
import { BillCard } from "@/components/bills/BillCard";
import { BillListItem, BillListStack } from "@/components/bills/BillListItem";
import { ListRowSkeleton } from "@/components/ui/loading-skeletons";
import { BillListControls, type BillVoteFilter } from "@/components/bills/BillListControls";
import { LegislatureSeal } from "@/components/legislature/LegislatureSeal";
import { NominationCard, type NominationDisplay } from "./NominationCard";
import {
  getCurrentCongressBillVote,
  matchesCongressBillStatusFilter,
} from "@/lib/congress/congressBillFilters";

export function CongressBillsTab({
  activeTab,
  canPropose,
  adminOverride,
  myChamber,
  hasActiveBill,
  countryId,
  initialStatusFilter = "all",
}: {
  activeTab: ChamberTab;
  canPropose: boolean;
  adminOverride?: boolean;
  myChamber?: "house" | "senate" | null;
  hasActiveBill?: boolean;
  countryId: CountryId;
  initialStatusFilter?: "all" | "confirmations";
}) {
  const [bills, setBills] = useState<BillDisplay[]>([]);
  const [nominations, setNominations] = useState<NominationDisplay[]>([]);
  const [blockedProvisions, setBlockedProvisions] = useState<
    { legislationTypeId: string; policyOptionId: string }[]
  >([]);
  const [proposalWarnings, setProposalWarnings] = useState<
    Record<string, BillProposalAutoFailWarning | null>
  >({});
  const [loading, setLoading] = useState(true);
  const [selectedStatus, setStatusFilter] = useState<string>(initialStatusFilter);
  const statusFilter =
    activeTab !== "senate" && selectedStatus === "confirmations" ? "all" : selectedStatus;
  const confirmationsOnly = statusFilter === "confirmations";
  const [showPropose, setShowPropose] = useState(false);
  const [presidentialRequest, setPresidentialRequest] = useState<PresidentialRequest | null>(null);
  const [requestRevision, setRequestRevision] = useState(0);
  const [voteFilter, setVoteFilter] = useState<BillVoteFilter>("all");
  const [supplyExpiration, setSupplyExpiration] = useState<SupplyExpirationSummary | null>(null);

  const fetchAll = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ chamber: activeTab });
        const [billsRes, cabinetNomRes, scotusNomRes, fomcNomRes] = await Promise.all([
          fetch(`/api/congress/bills?${params}`, { cache: "no-store", signal }),
          activeTab === "senate"
            ? fetch("/api/congress/cabinet-nominations", { cache: "no-store", signal })
            : null,
          activeTab === "senate"
            ? fetch("/api/congress/scotus-nominations", { cache: "no-store", signal })
            : null,
          activeTab === "senate"
            ? fetch("/api/congress/fomc-nominations", { cache: "no-store", signal })
            : null,
        ]);
        if (billsRes.ok) {
          const data: BillsResponse = await billsRes.json();
          setBills(data.bills);
          setBlockedProvisions(data.blockedProvisions ?? []);
          setProposalWarnings(data.proposalWarnings ?? {});
          setSupplyExpiration(data.supplyExpiration ?? null);
        }
        if (activeTab === "senate") {
          const merged: NominationDisplay[] = [];
          if (cabinetNomRes?.ok) {
            const data = await cabinetNomRes.json();
            for (const n of data.nominations ?? []) {
              merged.push({ ...n, kind: "cabinet" as const });
            }
          }
          if (scotusNomRes?.ok) {
            const data = await scotusNomRes.json();
            for (const n of data.nominations ?? []) {
              merged.push({ ...n, kind: "scotus" as const });
            }
          }
          if (fomcNomRes?.ok) {
            const data = await fomcNomRes.json();
            for (const n of data.nominations ?? []) {
              merged.push({ ...n, kind: "fomc" as const });
            }
          }
          setNominations(merged);
        } else {
          setNominations([]);
        }
      } catch (err) {
        // Mobile Safari surfaces in-flight fetch aborts as "TypeError: Load failed"
        // (and other browsers as "Failed to fetch" / DOMException AbortError).
        // None of these are actionable when the user navigated away mid-load.
        if (signal?.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        throw err;
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [activeTab]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchAll(controller.signal).catch(() => {
      // Already swallowed above for aborts; anything else is logged by Sentry
      // via the global handler but should not crash this effect.
    });
    return () => controller.abort();
  }, [fetchAll]);

  const filteredBills = confirmationsOnly
    ? []
    : bills.filter((b) =>
        matchesCongressBillStatusFilter(
          b.status,
          statusFilter as "all" | "active" | "enrolled" | "signed" | "failed"
        )
      );

  const voteFiltered = (() => {
    if (voteFilter === "voted")
      return filteredBills.filter((b) => getCurrentCongressBillVote(b) != null);
    if (voteFilter === "not_voted")
      return filteredBills.filter((b) => getCurrentCongressBillVote(b) == null);
    return filteredBills;
  })();

  // Confirmations cover every Senate-confirmed executive appointment: cabinet
  // posts and Federal Reserve seats (SCOTUS has its own filter).
  const confirmationNominations = nominations.filter(
    (nomination) => nomination.kind === "cabinet" || nomination.kind === "fomc"
  );
  const filteredNominations = confirmationsOnly
    ? confirmationNominations
    : activeTab === "senate" && (statusFilter === "all" || statusFilter === "active")
      ? nominations
      : [];

  type ListItem =
    | { type: "bill"; id: string; date: string; priority: number }
    | {
        type: "nomination";
        id: string;
        date: string;
        kind: "cabinet" | "scotus" | "fomc";
        priority: number;
      };
  const sortedItems: ListItem[] = [
    ...voteFiltered.map((b) => ({
      type: "bill" as const,
      id: b.id,
      date:
        b.status === "veto_override" ? (b.overrideVotingStartedAt ?? b.proposedAt) : b.proposedAt,
      // A veto is a fresh live phase, so it belongs above the ordinary
      // proposal-date stream in both chamber tabs.
      priority: b.status === "veto_override" ? 1 : 0,
    })),
    ...filteredNominations.map((n) => ({
      type: "nomination" as const,
      id: n.id,
      date: n.proposedAt ?? "",
      kind: n.kind,
      priority: 0,
    })),
  ].sort(
    (a, b) => b.priority - a.priority || new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  const chamberConfig = COUNTRY_CLIENT_CONFIGS[countryId].legislature;
  const chamber = activeTab === "senate" ? chamberConfig.upperChamber : chamberConfig.lowerChamber;
  const STATUS_KEYS = ["all", "active", "enrolled", "signed", "failed"] as const;
  const statusCounts = Object.fromEntries(
    STATUS_KEYS.map((key) => [
      key,
      bills.filter((b) => matchesCongressBillStatusFilter(b.status, key)).length +
        (activeTab === "senate" && (key === "all" || key === "active") ? nominations.length : 0),
    ])
  ) as Record<string, number>;
  const openVotes = statusCounts.active;
  statusCounts.confirmations = confirmationNominations.length;
  const unvotedOpenCount =
    myChamber === activeTab
      ? bills.filter(
          (b) =>
            matchesCongressBillStatusFilter(b.status, "active") &&
            getCurrentCongressBillVote(b) == null
        ).length
      : 0;

  const billMap = new Map(voteFiltered.map((b) => [b.id, b]));
  const nomMap = new Map(filteredNominations.map((n) => [`${n.kind}:${n.id}`, n]));

  return (
    <>
      {showPropose && (
        <ProposeBillModal
          presidentialRequest={presidentialRequest ?? undefined}
          chamber={activeTab}
          adminOverride={adminOverride}
          myChamber={myChamber}
          hasActiveBill={!canPropose && hasActiveBill}
          countryId={countryId}
          blockedProvisions={blockedProvisions}
          proposalWarnings={proposalWarnings}
          onClose={() => {
            setShowPropose(false);
            setPresidentialRequest(null);
          }}
          onSuccess={() => {
            setShowPropose(false);
            setPresidentialRequest(null);
            setRequestRevision((value) => value + 1);
            void fetchAll();
          }}
        />
      )}

      <div className="space-y-4">
        {countryId === COUNTRY_CLIENT_CONFIGS.US.id && !confirmationsOnly && (
          <PresidentialAmendmentPanel
            chamber={activeTab === "senate" ? "senate" : "house"}
            canPropose={canPropose && myChamber === activeTab}
            onProposed={() => void fetchAll()}
          />
        )}
        {supplyExpiration && <SupplyExpirationBanner expiration={supplyExpiration} />}
        {countryId === COUNTRY_CLIENT_CONFIGS.US.id && (
          <PresidentialBillRequests
            revision={requestRevision}
            onSponsor={
              canPropose && myChamber && !hasActiveBill
                ? (request) => {
                    setPresidentialRequest(request);
                    setShowPropose(true);
                  }
                : undefined
            }
          />
        )}

        {!loading && unvotedOpenCount > 0 && !confirmationsOnly && voteFilter !== "not_voted" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3">
            <div className="flex items-center gap-2 text-body-sm">
              <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
              <span className="font-semibold text-foreground">
                {unvotedOpenCount} open {unvotedOpenCount === 1 ? "bill needs" : "bills need"} your
                vote
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setStatusFilter("active");
                setVoteFilter("not_voted");
              }}
              className="rounded-md border border-warning/50 bg-card px-3 py-1 text-body-sm font-semibold text-warning transition-colors hover:bg-warning/15"
            >
              Show unvoted
            </button>
          </div>
        )}

        {/* Chamber Command Header: seal, live vote status, and primary Propose CTA in one bar */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-card-border bg-card px-4 py-3.5 shadow-card">
          <LegislatureSeal
            countryId={countryId}
            chamberKey={chamber?.key}
            chamberName={chamber?.name}
            size={52}
          />
          <div className="min-w-[10rem] flex-1">
            <h2 className="truncate text-heading font-semibold leading-tight text-foreground">
              {chamber?.name ?? (activeTab === "senate" ? "Senate" : "House")} bills
            </h2>
            <p className="mt-0.5 text-body-sm text-muted">
              {chamber?.seats != null && <>{chamber.seats} seats · </>}
              {openVotes === 0
                ? "No open votes"
                : `${openVotes} open vote${openVotes === 1 ? "" : "s"}`}
            </p>
            {!canPropose && hasActiveBill && myChamber && (
              <p className="mt-1 text-body-sm text-muted">
                Bill in progress - wait for it to resolve before proposing another.
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {!adminOverride && (canPropose || (hasActiveBill && myChamber)) && (
              <button
                onClick={() => setShowPropose(true)}
                className="flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
              >
                <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 4v16m8-8H4"
                  />
                </svg>
                Propose
              </button>
            )}
            {canPropose && adminOverride && (
              <button
                onClick={() => setShowPropose(true)}
                title="Admin: opens to a vote in this chamber immediately"
                className="shrink-0 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-body font-medium text-primary transition-colors hover:bg-primary/20"
              >
                Propose bill (admin)
              </button>
            )}
          </div>
        </div>

        {/* Status filter pills + vote filter */}
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2.5">
          <div
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Filter bills by status"
          >
            {[
              { key: "all", label: "All" },
              { key: "active", label: "Voting" },
              { key: "enrolled", label: "President" },
              { key: "signed", label: "Signed" },
              { key: "failed", label: "Failed" },
              ...(activeTab === "senate" ? [{ key: "confirmations", label: "Confirmations" }] : []),
            ].map(({ key, label }) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  onClick={() => setStatusFilter(key)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-card-border bg-card text-muted hover:bg-card-elevated hover:text-foreground"
                  }`}
                >
                  {label}
                  {!loading && statusCounts[key] > 0 && (
                    <span className="font-mono text-body-sm opacity-80">{statusCounts[key]}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <BillListControls
          voteFilter={voteFilter}
          onVoteFilterChange={setVoteFilter}
          showVoteFilter={!!myChamber && !confirmationsOnly}
        />

        {loading ? (
          <div className="min-h-[24rem] border-y border-card-border/60">
            {Array.from({ length: 5 }).map((_, i) => (
              <ListRowSkeleton key={i} lines={3} withBadge />
            ))}
          </div>
        ) : confirmationsOnly && sortedItems.length === 0 ? (
          <EmptyState
            title="No open confirmations"
            body="New nominations appear here while the Senate vote is open."
          />
        ) : sortedItems.length === 0 ? (
          <EmptyState
            title={
              activeTab === "senate" ? "No legislation or nominations yet" : "No legislation yet"
            }
            body={`No ${statusFilter !== "all" ? (STATUS_LABELS[statusFilter] ?? statusFilter).toLowerCase() + " " : ""}${activeTab === "senate" ? "bills or nominations" : "bills"} in the ${activeTab === "senate" ? "Senate" : "House"} yet.${canPropose ? " Be the first to propose legislation." : ""}`}
            cta={
              canPropose ? (
                <button
                  onClick={() => setShowPropose(true)}
                  className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
                >
                  Propose bill
                </button>
              ) : undefined
            }
          />
        ) : (
          <BillListStack>
            {sortedItems.map((item) =>
              item.type === "bill" ? (
                <BillListItem key={`bill-${item.id}`}>
                  <BillCard bill={billMap.get(item.id)!} onVoted={() => fetchAll()} />
                </BillListItem>
              ) : (
                <BillListItem key={`nom-${item.kind}-${item.id}`}>
                  <NominationCard nom={nomMap.get(`${item.kind}:${item.id}`)!} />
                </BillListItem>
              )
            )}
          </BillListStack>
        )}
      </div>
    </>
  );
}
