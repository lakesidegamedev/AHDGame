"use client";

import { formatMoney } from "@/lib/ui/numbers";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useState, useEffect, useCallback } from "react";
import { partyApiUrl } from "@/lib/urls";
import { ProposalCard } from "./ProposalCard";
import { CreateProposalForm } from "./CreateProposalForm";
import type { ProposalsResponse } from "@/lib/parties/dto/partyView";

export function CommitteeProposalsSection({
  country,
  countryCode,
  partyId,
  characterId,
  isChair: _isChair,
  isDefaultParty = false,
  onPartyChanged,
}: {
  country: string;
  countryCode: string;
  partyId: string;
  characterId: string | null;
  isChair: boolean;
  isDefaultParty?: boolean;
  onPartyChanged?: () => void;
}) {
  const [data, setData] = useState<ProposalsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [showPast, setShowPast] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const fetchProposals = useCallback(async () => {
    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}/committee/proposals`);
      setLoadError(!res.ok);
      if (res.ok) setData(await res.json());
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [country, partyId]);

  useEffect(() => {
    fetchProposals();
  }, [fetchProposals]);

  if (loading) {
    return (
      <div className="text-body text-muted py-4 text-center animate-pulse">Loading proposals…</div>
    );
  }

  const canPropose = data?.canPropose ?? false;
  const canProposeMerge = data?.canProposeMerge ?? false;
  const canVote = data?.canVote ?? false;

  return (
    <div className="rounded-xl border border-card-border bg-card p-6 space-y-5">
      {loadError ? (
        <div className="rounded-lg border border-error/40 bg-error/10 p-3 text-body text-error">
          Could not load committee proposals. Check your connection and refresh.
        </div>
      ) : null}
      <div className="flex items-center justify-between">
        <h2 className="text-heading font-semibold">Committee proposals</h2>
        {canPropose && (
          <CreateProposalForm
            country={country}
            partyId={partyId}
            countryCode={countryCode}
            characterId={characterId}
            isChair={canProposeMerge}
            isDefaultParty={isDefaultParty}
            currentTransactionApprovalMode={data?.currentTransactionApprovalMode ?? "double"}
            currencyCode={data?.fundsApprovalCurrency}
            removalLocks={data?.removalLocks ?? []}
            interimChairOpportunity={data?.interimChairOpportunity ?? null}
            onCreated={fetchProposals}
          />
        )}
      </div>

      {data?.interimChairSelection && (
        <p className="text-body-sm text-muted">
          Interim chair: {data.interimChairSelection.name}. The appointment ends at the scheduled
          chair election.
        </p>
      )}
      <div className="text-body-sm text-muted">
        {(["request", "send"] as const).map((scope) => {
          const policy = data?.fundsApprovalPolicies?.[scope];
          const currency =
            data?.fundsApprovalCurrency ??
            COUNTRY_CURRENCY_MAP[countryCode.toUpperCase() as CountryId];
          const methods = {
            committee_vote: "formal committee vote",
            leadership: "another leadership member",
            leadership_or_committee: "another leader or committee member",
            leadership_or_vote: "another leader or formal committee vote",
          };
          return (
            <p key={scope}>
              {scope === "request" ? "Member requests" : "Leadership sends"}:{" "}
              {policy
                ? `above ${formatMoney(policy.threshold, { symbol: `${currency} ` })} requires ${methods[policy.method]}`
                : "no additional limit"}
              .
            </p>
          );
        })}
      </div>
      {/* Open proposals from this party */}
      {data && data.openProposals.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-body-lg font-semibold text-muted">Open proposals</h3>
          {data.openProposals.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              country={country}
              countryCode={countryCode}
              currencyCode={data?.fundsApprovalCurrency}
              partyId={partyId}
              canVote={
                canVote && !(p.type === "fundsTransactionVote" && p.proposedBy === characterId)
              }
              votingSide={
                canVote && !(p.type === "fundsTransactionVote" && p.proposedBy === characterId)
                  ? "proposing"
                  : null
              }
              onVoted={() => {
                fetchProposals();
                onPartyChanged?.();
              }}
            />
          ))}
        </div>
      )}

      {/* Incoming merge proposals targeting this party */}
      {data && data.incomingMergeProposals.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-body-lg font-semibold text-muted">Incoming merge proposals</h3>
          <p className="text-body-sm text-muted">
            Another party has proposed to merge into yours. Your committee can vote to accept or
            decline.
          </p>
          {data.incomingMergeProposals.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              country={country}
              countryCode={countryCode}
              currencyCode={data?.fundsApprovalCurrency}
              partyId={partyId}
              canVote={canVote}
              votingSide={canVote ? "target" : null}
              onVoted={() => {
                fetchProposals();
                onPartyChanged?.();
              }}
            />
          ))}
        </div>
      )}

      {/* Empty state */}
      {data && data.openProposals.length === 0 && data.incomingMergeProposals.length === 0 && (
        <p className="text-body text-muted">No open proposals.</p>
      )}

      {/* Past proposals */}
      {data && data.pastProposals.length > 0 && (
        <div className="space-y-3">
          <button
            onClick={() => setShowPast((v) => !v)}
            className="text-body-sm text-muted hover:text-foreground transition-colors"
          >
            {showPast ? "Hide" : "Show"} past proposals ({data.pastProposals.length})
          </button>
          {showPast &&
            data.pastProposals.map((p) => (
              <ProposalCard
                key={p.id}
                proposal={p}
                country={country}
                countryCode={countryCode}
                currencyCode={data?.fundsApprovalCurrency}
                partyId={partyId}
                canVote={false}
                votingSide={null}
                onVoted={() => {}}
              />
            ))}
        </div>
      )}
    </div>
  );
}
